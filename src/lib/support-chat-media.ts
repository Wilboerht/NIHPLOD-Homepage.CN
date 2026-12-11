/**
 * 客服会话图片：私有存储、短时签名访问、每日额度与清理。
 *
 * 安全模型与消费凭证一致：
 * - 图片只写入私有 OSS / 本地 private 目录，绝不进入 public/uploads；
 * - 接口只暴露 attachmentId + 短时签名 URL，不暴露 objectKey；
 * - 上传后为 PENDING，消息发送时在同一事务内绑定为 ATTACHED；
 * - 未发送附件 24h 清理；90 天会话清理与账号注销时同步删除文件。
 */
import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import { dirname, resolve, sep } from "path";
import sharp from "sharp";
import { prisma } from "@/lib/prisma";
import { validateFileBuffer } from "@/lib/upload";
import {
  deletePrivateOSSObject,
  getPrivateOSSObject,
  isPrivateBucketConfigured,
  uploadToPrivateOSS,
} from "@/lib/ali-oss";

export {
  buildSupportChatAttachmentMetadata,
  buildSupportChatMediaUrl,
  isValidSupportChatAttachmentId,
  readSupportChatAttachmentRefs,
  serializeSupportChatAttachments,
  verifySupportChatMediaSignature,
  type SupportChatAttachmentRef,
  type SupportChatAttachmentView,
} from "@/lib/support-chat-attachments";

export const SUPPORT_CHAT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const SUPPORT_CHAT_IMAGE_MAX_EDGE = 1600;
export const SUPPORT_CHAT_IMAGE_ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
export const SUPPORT_CHAT_ATTACHMENT_PENDING_TTL_MS = 24 * 60 * 60 * 1000;

const OBJECT_PREFIX = "chat-images";
const LOCAL_KEY_PREFIX = "private-local:";
const OSS_KEY_PREFIX = "private-oss:";
const PRIVATE_ROOT = resolve(process.cwd(), "private");

export type SupportChatImageUploadResult =
  | {
      ok: true;
      objectKey: string;
      contentType: string;
      sizeBytes: number;
      width: number;
      height: number;
    }
  | { ok: false; status: number; code: string; message: string };

function isLocalStorageAllowed(): boolean {
  return (
    process.env.ALLOW_LOCAL_CHAT_MEDIA_STORAGE === "true" || process.env.NODE_ENV !== "production"
  );
}

function localPathForObject(objectName: string): string | null {
  const localPath = resolve(PRIVATE_ROOT, objectName);
  if (!localPath.startsWith(`${PRIVATE_ROOT}${sep}`)) return null;
  return localPath;
}

function normalizeObjectKey(key: unknown): string | null {
  if (typeof key !== "string" || !key || key.length > 300) return null;
  if (key.includes("..") || key.includes("\\")) return null;
  if (!key.startsWith(LOCAL_KEY_PREFIX) && !key.startsWith(OSS_KEY_PREFIX)) return null;
  return key;
}

function objectNameFromKey(key: string): string | null {
  if (key.startsWith(LOCAL_KEY_PREFIX)) return key.slice(LOCAL_KEY_PREFIX.length);
  if (key.startsWith(OSS_KEY_PREFIX)) return key.slice(OSS_KEY_PREFIX.length);
  return null;
}

/** 校验并压缩客服会话图片；仅 JPG/PNG/WebP，单张 ≤5MB。 */
export async function uploadSupportChatImage(
  file: File,
  userId: string
): Promise<SupportChatImageUploadResult> {
  if (!file || file.size <= 0) {
    return { ok: false, status: 400, code: "NO_FILE", message: "请选择要发送的图片" };
  }
  if (file.size > SUPPORT_CHAT_IMAGE_MAX_BYTES) {
    return { ok: false, status: 413, code: "FILE_TOO_LARGE", message: "图片不能超过 5MB" };
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const typeCheck = await validateFileBuffer(buffer);
  if (!typeCheck.valid || !typeCheck.detectedType) {
    return { ok: false, status: 400, code: "INVALID_FILE_TYPE", message: "图片格式无效" };
  }
  if (!SUPPORT_CHAT_IMAGE_ALLOWED_TYPES.has(typeCheck.detectedType)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_FILE_TYPE",
      message: "图片仅支持 JPG / PNG / WebP",
    };
  }

  let processed: Buffer;
  let width = 0;
  let height = 0;
  try {
    const image = sharp(buffer, { failOn: "none", limitInputPixels: 32_000_000 }).rotate();
    const metadata = await image.metadata();
    if (!metadata.width || !metadata.height) {
      return { ok: false, status: 400, code: "INVALID_IMAGE", message: "图片尺寸无效" };
    }
    // 方形目标框 + fit inside：无论 EXIF 方向如何，最长边都限制在 1600px 且不变形
    processed = await image
      .resize({
        width: SUPPORT_CHAT_IMAGE_MAX_EDGE,
        height: SUPPORT_CHAT_IMAGE_MAX_EDGE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer();

    // AI 内部接口限制解码后 ≤2MB：极端细节图如果超限，逐步降尺寸/质量，
    // 保证“AI 看图”不会因为图片体积被内部接口拒绝。
    if (processed.length > 1_900_000) {
      for (const edge of [1440, 1280, 1024]) {
        processed = await sharp(buffer)
          .rotate()
          .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
          .webp({ quality: 76 })
          .toBuffer();
        if (processed.length <= 1_900_000) break;
      }
    }

    const processedMeta = await sharp(processed).metadata();
    width = processedMeta.width || metadata.width;
    height = processedMeta.height || metadata.height;
  } catch {
    return { ok: false, status: 400, code: "INVALID_IMAGE", message: "图片无法解析，请更换图片" };
  }

  const objectName = `${OBJECT_PREFIX}/${userId}/${randomUUID()}.webp`;
  const contentType = "image/webp";

  try {
    if (isPrivateBucketConfigured()) {
      const uploaded = await uploadToPrivateOSS(processed, objectName, contentType);
      return {
        ok: true,
        objectKey: `${OSS_KEY_PREFIX}${uploaded.objectName}`,
        contentType,
        sizeBytes: processed.length,
        width,
        height,
      };
    }

    if (!isLocalStorageAllowed()) {
      return {
        ok: false,
        status: 503,
        code: "STORAGE_NOT_CONFIGURED",
        message: "图片存储未配置，请联系管理员（需配置私有 OSS 或本地存储开关）",
      };
    }

    const localPath = localPathForObject(objectName);
    if (!localPath) {
      return { ok: false, status: 500, code: "STORAGE_ERROR", message: "图片存储路径无效" };
    }
    await fs.mkdir(dirname(localPath), { recursive: true, mode: 0o700 });
    await fs.writeFile(localPath, processed, { mode: 0o600 });
    await fs.chmod(localPath, 0o600);

    return {
      ok: true,
      objectKey: `${LOCAL_KEY_PREFIX}${objectName}`,
      contentType,
      sizeBytes: processed.length,
      width,
      height,
    };
  } catch {
    return { ok: false, status: 500, code: "STORAGE_ERROR", message: "图片保存失败，请稍后重试" };
  }
}

/** 读取图片内容（本地或私有 OSS），供签名媒体接口和 AI 图片输入使用。 */
export async function readSupportChatImageObject(
  objectKey: string
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const key = normalizeObjectKey(objectKey);
  if (!key) return null;
  const objectName = objectNameFromKey(key);
  if (!objectName) return null;

  if (key.startsWith(LOCAL_KEY_PREFIX)) {
    const localPath = localPathForObject(objectName);
    if (!localPath) return null;
    try {
      const buffer = await fs.readFile(localPath);
      return { buffer, contentType: "image/webp" };
    } catch {
      return null;
    }
  }

  try {
    const buffer = await getPrivateOSSObject(objectName);
    return buffer ? { buffer, contentType: "image/webp" } : null;
  } catch {
    return null;
  }
}

/** 删除附件对象；失败返回 false（调用方按需记录日志）。 */
export async function deleteSupportChatImageObject(objectKey: string): Promise<boolean> {
  const key = normalizeObjectKey(objectKey);
  if (!key) return false;
  const objectName = objectNameFromKey(key);
  if (!objectName) return false;

  if (key.startsWith(LOCAL_KEY_PREFIX)) {
    const localPath = localPathForObject(objectName);
    if (!localPath) return false;
    try {
      await fs.unlink(localPath);
    } catch {
      // 文件可能已不存在，视为删除完成
    }
    return true;
  }

  try {
    await deletePrivateOSSObject(objectName);
    return true;
  } catch {
    return false;
  }
}

export {
  chinaDayBounds,
  countSupportChatImagesUploadedToday,
  getSupportChatImageQuota,
  supportChatAiImageDailyLimit,
  supportChatImageAbuseDailyLimit,
  type SupportChatImageQuota,
} from "@/lib/support-chat-quota";

/** 清理超时未发送的 PENDING 附件。 */
export async function purgePendingSupportChatAttachments(
  options: {
    now?: Date;
    limit?: number;
  } = {}
): Promise<{ scanned: number; purged: number; failed: number }> {
  const olderThan = new Date(
    (options.now ?? new Date()).getTime() - SUPPORT_CHAT_ATTACHMENT_PENDING_TTL_MS
  );
  const rows = await prisma.supportChatAttachment.findMany({
    where: { status: "PENDING", createdAt: { lt: olderThan } },
    orderBy: { createdAt: "asc" },
    take: options.limit ?? 50,
    select: { id: true, objectKey: true },
  });
  let purged = 0;
  let failed = 0;
  for (const row of rows) {
    const deleted = await deleteSupportChatImageObject(row.objectKey);
    if (!deleted) {
      failed += 1;
      continue;
    }
    await prisma.supportChatAttachment.delete({ where: { id: row.id } }).catch(() => {});
    purged += 1;
  }
  return { scanned: rows.length, purged, failed };
}

/** 账号注销：删除用户全部附件文件与记录；删除失败的文件进入媒体删除队列重试。 */
export async function deleteSupportChatAttachmentsForUser(
  userId: string
): Promise<{ scanned: number; deleted: number; failed: number }> {
  const rows = await prisma.supportChatAttachment.findMany({
    where: { userId },
    select: { id: true, objectKey: true },
  });
  let deleted = 0;
  const failedKeys: string[] = [];
  for (const row of rows) {
    const ok = await deleteSupportChatImageObject(row.objectKey);
    if (ok) deleted += 1;
    else failedKeys.push(row.objectKey);
  }
  await prisma.supportChatAttachment.deleteMany({ where: { userId } }).catch(() => {});
  if (failedKeys.length > 0) {
    await prisma.mediaDeletionTask
      .createMany({
        data: failedKeys.map((objectKey) => ({ objectKey, nextRetryAt: new Date() })),
      })
      .catch(() => {});
  }
  return { scanned: rows.length, deleted, failed: failedKeys.length };
}

/** 90 天会话清理：在删除会话前删除其消息对应的图片文件；失败文件进入重试队列。 */
export async function deleteSupportChatAttachmentsForConversations(
  conversationIds: string[]
): Promise<{ scanned: number; deleted: number; failed: number }> {
  if (conversationIds.length === 0) return { scanned: 0, deleted: 0, failed: 0 };
  const rows = await prisma.supportChatAttachment.findMany({
    where: { message: { is: { conversationId: { in: conversationIds } } } },
    select: { objectKey: true },
  });
  let deleted = 0;
  const failedKeys: string[] = [];
  for (const row of rows) {
    const ok = await deleteSupportChatImageObject(row.objectKey);
    if (ok) deleted += 1;
    else failedKeys.push(row.objectKey);
  }
  if (failedKeys.length > 0) {
    await prisma.mediaDeletionTask
      .createMany({
        data: failedKeys.map((objectKey) => ({ objectKey, nextRetryAt: new Date() })),
      })
      .catch(() => {});
  }
  return { scanned: rows.length, deleted, failed: failedKeys.length };
}
