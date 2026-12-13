/**
 * 头像存储对账：登记历史头像 + 清理无引用文件
 *
 * 用途：
 * 1. 把历史遗留（AvatarAsset 迁移之前上传）的当前头像补登记到 AvatarAsset，
 *    使后续换头像/注销时能进入可靠的删除队列；
 * 2. 扫描本地 public/uploads/avatars 与 OSS 的 avatars/ 前缀，
 *    删除超过指定天数、且未被 User.avatar / AvatarAsset / 图片引用体系使用的文件。
 *
 * 用法：
 *   npx tsx scripts/avatar-storage-reconcile.ts                 # dry-run：仅统计与样例
 *   npx tsx scripts/avatar-storage-reconcile.ts --apply         # 实际登记并删除
 *   npx tsx scripts/avatar-storage-reconcile.ts --apply --older-than-days=30
 *
 * 安全策略：
 * - 默认仅 dry-run；--apply 才写入/删除
 * - 只处理 avatars 目录/前缀，不触碰其他媒体
 * - 删除前逐文件复核产品图片 / 文章媒体引用
 * - 小于阈值的文件一律跳过（避免与正在进行的上传竞争）
 */
import "./load-env";
import { existsSync } from "fs";
import { readdir, stat } from "fs/promises";
import { join, relative, sep } from "path";

const apply = process.argv.includes("--apply");

function readOlderThanDays(): number {
  const raw = process.argv.find((arg) => arg.startsWith("--older-than-days="));
  if (!raw) return 30;
  const value = Number(raw.slice("--older-than-days=".length));
  if (!Number.isFinite(value) || value < 1) return 30;
  return Math.min(3650, Math.floor(value));
}

/** 将数据库中的头像 URL 归一化为存储 key（uploads/avatars/... 或 avatars/...） */
function toStorageKey(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith("/")) {
    const path = url.replace(/^\/+/, "");
    return path.startsWith("uploads/avatars/") ? path : null;
  }
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/^\/+/, "");
    return path.startsWith("uploads/avatars/") || path.startsWith("avatars/") ? path : null;
  } catch {
    return null;
  }
}

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(full)));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

async function main(): Promise<void> {
  const { prisma } = await import("@/lib/prisma");
  const { deleteUploadedFile } = await import("@/lib/upload");
  const { isOSSConfigured, getOSSPublicDomain, listPublicOSSObjects } =
    await import("@/lib/ali-oss");

  const olderThanDays = readOlderThanDays();
  const cutoffMs = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;

  // ---------- 1. 补登记历史头像 ----------
  const users = await prisma.user.findMany({
    where: { avatar: { not: null } },
    select: { id: true, avatar: true },
  });
  const existingAssets = await prisma.avatarAsset.findMany({
    select: { objectKey: true, derivedUrls: true },
  });
  const knownKeys = new Set<string>();
  for (const asset of existingAssets) {
    const key = toStorageKey(asset.objectKey);
    if (key) knownKeys.add(key);
    for (const derived of asset.derivedUrls) {
      const derivedKey = toStorageKey(derived);
      if (derivedKey) knownKeys.add(derivedKey);
    }
  }

  let registered = 0;
  let registerSkipped = 0;
  const backfillSamples: { userId: string; key: string }[] = [];
  for (const user of users) {
    const key = toStorageKey(user.avatar);
    if (!key || knownKeys.has(key)) continue;
    const isLocal = key.startsWith("uploads/");
    if (isLocal && !existsSync(join(process.cwd(), "public", key))) {
      registerSkipped += 1;
      continue;
    }
    const objectKey = isLocal ? `/${key}` : `${getOSSPublicDomain()}/${key}`;
    if (apply) {
      try {
        await prisma.avatarAsset.create({
          data: { userId: user.id, objectKey, attachedAt: new Date() },
        });
      } catch {
        // 同一文件可能已被其他账号登记（objectKey 唯一），跳过即可
        registerSkipped += 1;
        continue;
      }
    }
    knownKeys.add(key);
    registered += 1;
    if (backfillSamples.length < 10) backfillSamples.push({ userId: user.id, key });
  }

  // ---------- 2. 构建引用集合 ----------
  const assets = await prisma.avatarAsset.findMany({
    select: { objectKey: true, derivedUrls: true },
  });
  const usersAfter = await prisma.user.findMany({
    where: { avatar: { not: null } },
    select: { avatar: true },
  });
  const referenced = new Set<string>();
  const addReference = (url: string | null | undefined) => {
    const key = toStorageKey(url);
    if (key) referenced.add(key);
  };
  for (const asset of assets) {
    addReference(asset.objectKey);
    for (const derived of asset.derivedUrls) addReference(derived);
  }
  for (const user of usersAfter) addReference(user.avatar);

  /** 删除前复核产品图片 / 文章媒体引用，避免把被引用的文件当成头像孤儿删除 */
  async function referencedByOtherMedia(url: string, key: string): Promise<boolean> {
    const or = [
      { url },
      { url: key },
      { derivedUrls: { has: url } },
      { derivedUrls: { has: key } },
    ];
    const [image, articleAsset] = await Promise.all([
      prisma.image.findFirst({ where: { OR: or }, select: { id: true } }),
      prisma.articleMediaAsset.findFirst({ where: { OR: or }, select: { id: true } }),
    ]);
    return Boolean(image || articleAsset);
  }

  // ---------- 3. 本地目录扫描 ----------
  const publicDir = join(process.cwd(), "public");
  const localRoot = join(publicDir, "uploads", "avatars");
  let localScanned = 0;
  let localDeleted = 0;
  let failures = 0;
  const localSamples: string[] = [];

  if (existsSync(localRoot)) {
    const files = await walkFiles(localRoot);
    for (const file of files) {
      localScanned += 1;
      const key = relative(publicDir, file).split(sep).join("/");
      if (referenced.has(key)) continue;
      const info = await stat(file);
      if (info.mtimeMs > cutoffMs) continue;
      const url = `/${key}`;
      if (await referencedByOtherMedia(url, key)) continue;
      if (apply) {
        try {
          await deleteUploadedFile(url);
          localDeleted += 1;
        } catch (error) {
          failures += 1;
          console.error(`[AvatarReconcile] 删除失败: ${url}`, error);
        }
      } else {
        localDeleted += 1;
        if (localSamples.length < 10) localSamples.push(url);
      }
    }
  }

  // ---------- 4. OSS 扫描 ----------
  let ossScanned = 0;
  let ossDeleted = 0;
  const ossSamples: string[] = [];

  if (isOSSConfigured()) {
    try {
      const objects = await listPublicOSSObjects("avatars/");
      for (const object of objects) {
        ossScanned += 1;
        const key = object.name.replace(/^\/+/, "");
        if (referenced.has(key)) continue;
        if (!object.lastModified) continue;
        const lastModifiedMs = new Date(object.lastModified).getTime();
        if (!Number.isFinite(lastModifiedMs) || lastModifiedMs > cutoffMs) continue;
        const url = `${getOSSPublicDomain()}/${key}`;
        if (await referencedByOtherMedia(url, key)) continue;
        if (apply) {
          try {
            await deleteUploadedFile(url);
            ossDeleted += 1;
          } catch (error) {
            failures += 1;
            console.error(`[AvatarReconcile] OSS 删除失败: ${url}`, error);
          }
        } else {
          ossDeleted += 1;
          if (ossSamples.length < 10) ossSamples.push(url);
        }
      }
    } catch (error) {
      console.error("[AvatarReconcile] OSS 列举失败，跳过 OSS 扫描:", error);
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: apply ? "apply" : "dry-run",
        olderThanDays,
        backfill: {
          candidates: registered,
          skipped: registerSkipped,
          samples: backfillSamples,
        },
        local: { scanned: localScanned, deleted: localDeleted, samples: localSamples },
        oss: { scanned: ossScanned, deleted: ossDeleted, samples: ossSamples },
        failures,
      },
      null,
      2
    )
  );

  await prisma.$disconnect();
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[AvatarReconcile] 执行失败:", error);
  process.exitCode = 1;
});
