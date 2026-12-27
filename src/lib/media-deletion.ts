import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { getOSSPublicDomain } from "@/lib/ali-oss";
import { deleteUploadedFile } from "@/lib/upload";
import { deleteSupportChatImageObject } from "@/lib/support-chat-media";
import { notifyWithCooldown } from "@/lib/alert-notify";

export function mediaDeletionData(objectKey: string, delayMs = 0) {
  return { objectKey, nextRetryAt: new Date(Date.now() + Math.max(0, delayMs)) };
}

/** 归一化存储路径，用于判断头像引用（兼容 /uploads 相对路径与完整 URL） */
function storagePathOf(objectKey: string): string {
  if (objectKey.startsWith("/")) return objectKey;
  try {
    return new URL(objectKey).pathname || objectKey;
  } catch {
    return objectKey;
  }
}

/** 头像 URL 可能出现的等价形式（本地相对/站点绝对、OSS objectName/公网 URL） */
function avatarReferenceVariants(objectKey: string): string[] {
  const variants = new Set<string>([objectKey]);
  const path = storagePathOf(objectKey);
  variants.add(path);
  if (path.startsWith("/uploads/")) {
    const bases = [
      process.env.NEXT_PUBLIC_APP_URL,
      process.env.NEXT_PUBLIC_BASE_URL,
      process.env.NEXT_PUBLIC_WWW_URL,
    ];
    for (const base of bases) {
      if (!base) continue;
      try {
        variants.add(new URL(path, base).href);
      } catch {
        // 忽略非法配置
      }
    }
  } else if (path.startsWith("/avatars/")) {
    const objectName = path.replace(/^\/+/, "");
    variants.add(objectName);
    variants.add(`${getOSSPublicDomain()}/${objectName}`);
  }
  return [...variants];
}

export async function processMediaDeletionTasks(limit = 50): Promise<number> {
  const tasks = await prisma.mediaDeletionTask.findMany({
    where: { nextRetryAt: { lte: new Date() }, attempts: { lt: 8 } },
    orderBy: { nextRetryAt: "asc" },
    take: limit,
  });
  let completed = 0;
  for (const task of tasks) {
    const claimed = await prisma.mediaDeletionTask.updateMany({
      where: { id: task.id, nextRetryAt: task.nextRetryAt },
      data: { nextRetryAt: new Date(Date.now() + 60_000) },
    });
    if (claimed.count === 0) continue;
    try {
      // 客服会话图片使用私有 key（不在产品/文章引用体系中），直接删除。
      if (
        task.objectKey.startsWith("private-local:") ||
        task.objectKey.startsWith("private-oss:")
      ) {
        const ok = await deleteSupportChatImageObject(task.objectKey);
        if (!ok) throw new Error("private support chat media delete failed");
        await prisma.mediaDeletionTask.delete({ where: { id: task.id } });
        completed += 1;
        continue;
      }

      // 防止误删仍被产品引用的对象：删除队列创建后，其他管理员可能重新
      // 保存了同一 URL（例如陈旧表单/回收站恢复）。仍被引用时放弃删除任务。
      const referenceOr = [
        { url: task.objectKey },
        { derivedUrls: { has: task.objectKey } },
      ] as const;
      const storagePath = storagePathOf(task.objectKey);
      let absoluteCoverUrl: string | null = null;
      if (process.env.NEXT_PUBLIC_APP_URL) {
        try {
          absoluteCoverUrl = new URL(storagePath, process.env.NEXT_PUBLIC_APP_URL).href;
        } catch {
          absoluteCoverUrl = null;
        }
      }
      const coverCandidates = Array.from(
        new Set(
          [task.objectKey, storagePath, absoluteCoverUrl].filter((value): value is string =>
            Boolean(value)
          )
        )
      );
      const [productImage, articleAsset, articleUsage, collectionCover] = await Promise.all([
        prisma.image.findFirst({ where: { OR: [...referenceOr] }, select: { id: true } }),
        prisma.articleMediaAsset.findFirst({
          where: { OR: [...referenceOr] },
          select: { id: true },
        }),
        prisma.articleMediaUsage.findFirst({
          where: { asset: { OR: [...referenceOr] } },
          select: { assetId: true },
        }),
        typeof prisma.articleCollection?.findFirst === "function"
          ? prisma.articleCollection.findFirst({
              where: { coverImage: { in: coverCandidates } },
              select: { id: true },
            })
          : Promise.resolve(null),
      ]);
      // 头像对象：仍有用户头像引用同一路径（相对/绝对、CDN 别名）时放弃删除，
      // 避免账户合并、管理员复用同一 URL 等场景误删仍在展示的头像。
      let avatarReferenced = false;
      if (/(^|\/)avatars\//.test(task.objectKey)) {
        const user = await prisma.user.findFirst({
          where: { avatar: { in: avatarReferenceVariants(task.objectKey) } },
          select: { id: true },
        });
        avatarReferenced = Boolean(user);
      }
      if (productImage || articleAsset || articleUsage || collectionCover || avatarReferenced) {
        await prisma.mediaDeletionTask.delete({ where: { id: task.id } });
        continue;
      }
      const deleted = await deleteUploadedFile(task.objectKey);
      if (!deleted) throw new Error("media delete failed");
      await prisma.mediaDeletionTask.delete({ where: { id: task.id } });
      completed += 1;
    } catch (error) {
      const attempts = task.attempts + 1;
      await prisma.mediaDeletionTask.update({
        where: { id: task.id },
        data: {
          attempts,
          lastError: error instanceof Error ? error.message.slice(0, 1000) : "UNKNOWN",
          nextRetryAt: new Date(Date.now() + Math.min(60_000 * 2 ** attempts, 3600_000)),
        },
      });
      if (attempts >= 8) {
        // 达到重试上限后任务会被 attempts<8 永久排除，必须告警避免静默遗留。
        notifyWithCooldown({
          eventKey: "media.deletion_dead",
          ruleKey: `media-deletion-dead:${task.objectKey}`,
          count: 1,
          cooldownMs: 24 * 60 * 60 * 1000,
          type: "admin",
          title: "媒体删除任务重试耗尽",
          lines: [
            `- 对象：${task.objectKey}`,
            `- 重试：${attempts} 次`,
            `- 错误：${error instanceof Error ? error.message.slice(0, 500) : "UNKNOWN"}`,
          ],
        });
      }
    }
  }
  return completed;
}

export async function enqueueMediaDeletions(
  tx: Prisma.TransactionClient,
  objectKeys: string[],
  options: { delayMs?: number } = {}
): Promise<void> {
  const unique = [...new Set(objectKeys.filter(Boolean))];
  if (unique.length === 0) return;
  const delayMs = options.delayMs ?? 0;
  const rows = unique.map((objectKey) => mediaDeletionData(objectKey, delayMs));
  await tx.mediaDeletionTask.createMany({
    data: rows,
    skipDuplicates: true,
  });
  // 已存在任务时 skipDuplicates 会忽略新请求：复活已耗尽重试的死任务，
  // 并把更晚的延迟任务提前到本次请求的到期时间（如从 365 天提前为立即删除）。
  if (typeof tx.mediaDeletionTask.updateMany === "function" && rows.length > 0) {
    const nextRetryAt = rows[0].nextRetryAt;
    await tx.mediaDeletionTask.updateMany({
      where: {
        objectKey: { in: unique },
        OR: [{ attempts: { gte: 8 } }, { nextRetryAt: { gt: nextRetryAt } }],
      },
      data: { attempts: 0, lastError: null, nextRetryAt },
    });
  }
}
