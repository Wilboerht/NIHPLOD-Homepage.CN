import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { ADVISOR_CHANNEL, SUPPORT_STATUS } from "@/lib/advisor-support";
import { readSupportChatAttachmentRefs } from "@/lib/support-chat-attachments";
import { apiConsole } from "@/lib/logger";

/**
 * 客服会话媒体清理：DB 行先删除，文件通过 MediaDeletionTask 异步删除。
 *
 * 关键点：
 * - 不在 DB 事务内做文件 I/O；
 * - 不用“先删文件再删 DB”，避免清理与用户发送并发时留下断图；
 * - 文件删除失败由现有 media-deletion cron 重试。
 */

export interface SupportChatCleanupResult {
  scanned: number;
  deleted: number;
  queued: number;
  failed: number;
}

export async function enqueueSupportMediaTasks(
  tx: Prisma.TransactionClient,
  objectKeys: string[]
): Promise<number> {
  const unique = [...new Set(objectKeys.filter(Boolean))];
  if (unique.length === 0) return 0;
  await tx.mediaDeletionTask.createMany({
    data: unique.map((objectKey) => ({ objectKey, nextRetryAt: new Date() })),
    skipDuplicates: true,
  });
  return unique.length;
}

/** 上传 DB 创建失败且文件删除失败时，兜底进入媒体删除队列。 */
export async function enqueueSupportMediaDeletionStandalone(objectKeys: string[]): Promise<void> {
  const unique = [...new Set(objectKeys.filter(Boolean))];
  if (unique.length === 0) return;
  await prisma.mediaDeletionTask
    .createMany({
      data: unique.map((objectKey) => ({ objectKey, nextRetryAt: new Date() })),
      skipDuplicates: true,
    })
    .catch((error) => {
      apiConsole.error("[SupportChatCleanup] 媒体删除任务兜底入队失败:", {
        count: unique.length,
        error: String(error),
      });
    });
}

/**
 * 清理超时未发送的 PENDING 附件。
 * 先通过 FOR UPDATE SKIP LOCKED 锁行并删除，再入媒体删除队列。
 */
export async function purgePendingSupportChatAttachments(
  options: {
    now?: Date;
    limit?: number;
    maxBatches?: number;
  } = {}
): Promise<SupportChatCleanupResult> {
  const olderThan = new Date(
    (options.now ?? new Date()).getTime() - 24 * 60 * 60 * 1000
  );
  const limit = Math.max(1, Math.min(2000, options.limit ?? 500));
  const maxBatches = Math.max(1, Math.min(100, options.maxBatches ?? 20));

  let scanned = 0;
  let deleted = 0;
  let queued = 0;

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const result = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ id: string; objectKey: string }>>`
          SELECT id, "objectKey"
          FROM "SupportChatAttachment"
          WHERE status = 'PENDING' AND "createdAt" < ${olderThan}
          ORDER BY "createdAt" ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        `;
        if (rows.length === 0) {
          return { rows: 0, queued: 0 };
        }

        const ids = rows.map((row) => row.id);
        await tx.supportChatAttachment.deleteMany({ where: { id: { in: ids } } });
        const queuedCount = await enqueueSupportMediaTasks(
          tx,
          rows.map((row) => row.objectKey)
        );
        return { rows: rows.length, queued: queuedCount };
      },
      { timeout: 30000, maxWait: 5000 }
    );

    scanned += result.rows;
    deleted += result.rows;
    queued += result.queued;
    if (result.rows < limit) break;
  }

  return { scanned, deleted, queued, failed: 0 };
}

/**
 * 分批清理 90 天过期会话及其附件。
 * 返回的 deleted 是删除的会话数，附件文件进入 media deletion task。
 */
export async function purgeExpiredAdvisorConversations(
  options: { cutoff: Date; limit?: number } = { cutoff: new Date(0) }
): Promise<{ conversations: number; scanned: number; queued: number; failed: number }> {
  const limit = Math.max(1, Math.min(2000, options.limit ?? 200));

  return prisma.$transaction(
    async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM "SupportConversation"
        WHERE channel = ${ADVISOR_CHANNEL}
          AND status NOT IN ('HUMAN_REQUESTED', 'HUMAN_ACTIVE')
          AND "lastMessageAt" < ${options.cutoff}
        ORDER BY "lastMessageAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      `;
      if (rows.length === 0) {
        return { conversations: 0, scanned: 0, queued: 0, failed: 0 };
      }

      const ids = rows.map((row) => row.id);
      const attachments = await tx.supportChatAttachment.findMany({
        where: { message: { is: { conversationId: { in: ids } } } },
        select: { objectKey: true },
      });

      // 再次带条件删除；会话行已被锁住，用户并发发送只能等待后失败/重开。
      const deleted = await tx.supportConversation.deleteMany({
        where: {
          id: { in: ids },
          channel: ADVISOR_CHANNEL,
          status: { notIn: [SUPPORT_STATUS.HUMAN_REQUESTED, SUPPORT_STATUS.HUMAN_ACTIVE] },
          lastMessageAt: { lt: options.cutoff },
        },
      });

      const queued = await enqueueSupportMediaTasks(
        tx,
        attachments.map((row) => row.objectKey)
      );

      return {
        conversations: deleted.count,
        scanned: attachments.length,
        queued,
        failed: 0,
      };
    },
    { timeout: 30000, maxWait: 5000 }
  );
}

/**
 * 独立清理已超过保留期的会话图片（默认 90 天）：
 * - 从消息 metadata 中移除过期附件引用并标记 attachmentsExpired；
 * - 删除附件行并把文件加入 media deletion task；
 * - 不删除消息本身，用户/管理端会看到“图片已按隐私政策清理”。
 *
 * 返回 0 表示未启用（ADVISOR_CHAT_ATTACHMENT_RETENTION_DAYS=0）。
 */
export async function purgeExpiredSupportChatAttachments(options: {
  now?: Date;
  retentionDays?: number;
  limit?: number;
} = {}): Promise<SupportChatCleanupResult & { disabled?: boolean }> {
  const envDays = Number(process.env.ADVISOR_CHAT_ATTACHMENT_RETENTION_DAYS);
  const retentionDays =
    options.retentionDays ??
    (Number.isFinite(envDays) && envDays >= 0 ? Math.floor(envDays) : 90);
  if (retentionDays <= 0) {
    return { scanned: 0, deleted: 0, queued: 0, failed: 0, disabled: true };
  }
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const limit = Math.max(1, Math.min(1000, options.limit ?? 200));

  let scanned = 0;
  let deleted = 0;
  let queued = 0;

  for (let batch = 0; batch < 100; batch += 1) {
    const result = await prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          Array<{ id: string; messageId: string | null; objectKey: string }>
        >`
          SELECT id, "messageId", "objectKey"
          FROM "SupportChatAttachment"
          WHERE status = 'ATTACHED' AND "createdAt" < ${cutoff}
          ORDER BY "createdAt" ASC
          LIMIT ${limit}
          FOR UPDATE SKIP LOCKED
        `;
        if (rows.length === 0) return { rows: 0, queued: 0 };

        const ids = rows.map((row) => row.id);
        const expiredByMessage = new Map<string, Set<string>>();
        for (const row of rows) {
          if (!row.messageId) continue;
          const set = expiredByMessage.get(row.messageId) ?? new Set<string>();
          set.add(row.id);
          expiredByMessage.set(row.messageId, set);
        }

        const messages =
          expiredByMessage.size > 0
            ? await tx.supportMessage.findMany({
                where: { id: { in: [...expiredByMessage.keys()] } },
                select: { id: true, metadata: true },
              })
            : [];
        const metadataByMessage = new Map(messages.map((message) => [message.id, message.metadata]));
        for (const [messageId, expiredIds] of expiredByMessage) {
          const messageMetadata = metadataByMessage.get(messageId);
          if (!messageMetadata || typeof messageMetadata !== "object") continue;
          const metadata = messageMetadata as Record<string, unknown>;
          const refs = readSupportChatAttachmentRefs(messageMetadata);
          if (refs.length === 0) continue;
          const remaining = refs.filter((ref) => !expiredIds.has(ref.attachmentId));
          if (remaining.length === refs.length) continue;
          const nextMetadata = {
            ...metadata,
            attachments: remaining,
            ...(remaining.length < refs.length ? { attachmentsExpired: true } : {}),
          };
          await tx.supportMessage.update({
            where: { id: messageId },
            data: { metadata: nextMetadata as unknown as Prisma.InputJsonObject },
          });
        }

        await tx.supportChatAttachment.deleteMany({ where: { id: { in: ids } } });
        const queuedCount = await enqueueSupportMediaTasks(
          tx,
          rows.map((row) => row.objectKey)
        );
        return { rows: rows.length, queued: queuedCount };
      },
      { timeout: 30000, maxWait: 5000 }
    );

    scanned += result.rows;
    deleted += result.rows;
    queued += result.queued;
    if (result.rows < limit) break;
  }

  return { scanned, deleted, queued, failed: 0 };
}

/** 账号注销：在最终事务内收集并删除附件行，文件交给 media deletion task。 */
export async function enqueueSupportChatAttachmentsForUser(
  tx: Prisma.TransactionClient,
  userId: string
): Promise<{ scanned: number; queued: number; failed: number }> {
  const attachments = await tx.supportChatAttachment.findMany({
    where: { userId },
    select: { objectKey: true },
  });
  await tx.supportChatAttachment.deleteMany({ where: { userId } });
  const queued = await enqueueSupportMediaTasks(
    tx,
    attachments.map((row) => row.objectKey)
  );
  return { scanned: attachments.length, queued, failed: 0 };
}
