/**
 * 客服会话图片的轻量协议层：附件引用、短时签名 URL、序列化。
 *
 * 不依赖 sharp / OSS / 文件系统，可被 advisor-support 等高频模块安全引用；
 * 重存储逻辑保留在 support-chat-media.ts。
 */
import { createHash, createHmac, timingSafeEqual } from "crypto";
import type { Prisma } from "@/generated/prisma/client";

const ATTACHMENT_ID_RE = /^[0-9A-Za-z_-]{8,64}$/;

/** 签名过期时间桶：每 10 分钟变化一次，保证轮询期间图片 URL 稳定。 */
const SIGNATURE_WINDOW_MS = 10 * 60 * 1000;
const SIGNATURE_MIN_TTL_MS = 15 * 60 * 1000;
const SIGNATURE_MAX_TTL_MS = 30 * 60 * 1000;

export interface SupportChatAttachmentView {
  id: string;
  type: "image";
  url: string;
  width: number;
  height: number;
}

export interface SupportChatAttachmentRef {
  attachmentId: string;
  type: "image";
  width: number;
  height: number;
}

function signingKey(): Buffer {
  const secret = process.env.JWT_ACCESS_SECRET;
  if (secret) {
    return createHash("sha256").update(`support_chat_media:${secret}`).digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("[SupportChatMedia] 缺少 JWT_ACCESS_SECRET，无法签名图片 URL");
  }
  return createHash("sha256").update("support_chat_media:dev-only").digest();
}

export function isValidSupportChatAttachmentId(value: unknown): value is string {
  return typeof value === "string" && ATTACHMENT_ID_RE.test(value);
}

/** 生成短时签名 URL（相对路径，客户端自行拼接站点域名）。 */
export function buildSupportChatMediaUrl(attachmentId: string): string {
  if (!isValidSupportChatAttachmentId(attachmentId)) return "";
  const now = Date.now();
  const expMs = Math.ceil((now + SIGNATURE_MIN_TTL_MS) / SIGNATURE_WINDOW_MS) * SIGNATURE_WINDOW_MS;
  const exp = Math.floor(expMs / 1000);
  const sig = createHmac("sha256", signingKey())
    .update(`${attachmentId}.${exp}`)
    .digest("base64url");
  return `/api/advisor/chat/media/${encodeURIComponent(attachmentId)}?exp=${exp}&sig=${sig}`;
}

export function verifySupportChatMediaSignature(
  attachmentId: string,
  expRaw: string | null,
  sig: string | null
): boolean {
  if (!isValidSupportChatAttachmentId(attachmentId) || !expRaw || !sig) return false;
  const exp = Number(expRaw);
  if (!Number.isInteger(exp)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (exp <= now || exp > now + SIGNATURE_MAX_TTL_MS / 1000) return false;

  const expected = createHmac("sha256", signingKey())
    .update(`${attachmentId}.${exp}`)
    .digest("base64url");
  const actualBuffer = Buffer.from(sig);
  const expectedBuffer = Buffer.from(expected);
  if (actualBuffer.length !== expectedBuffer.length) return false;
  return timingSafeEqual(actualBuffer, expectedBuffer);
}

/** 从 SupportMessage.metadata 中读取附件引用（忽略损坏数据）。 */
export function readSupportChatAttachmentRefs(
  metadata: Prisma.JsonValue | null | undefined
): SupportChatAttachmentRef[] {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const raw = (metadata as Record<string, unknown>).attachments;
  if (!Array.isArray(raw)) return [];
  const refs: SupportChatAttachmentRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const attachmentId = record.attachmentId;
    if (!isValidSupportChatAttachmentId(attachmentId)) continue;
    const width = Number(record.width);
    const height = Number(record.height);
    refs.push({
      attachmentId,
      type: "image",
      width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0,
      height: Number.isFinite(height) && height > 0 ? Math.round(height) : 0,
    });
    if (refs.length >= 3) break;
  }
  return refs;
}

export function buildSupportChatAttachmentMetadata(
  refs: SupportChatAttachmentRef[]
): Prisma.InputJsonObject {
  return { attachments: refs.slice(0, 3) } as unknown as Prisma.InputJsonObject;
}

/** 序列化消息附件：换成短时签名 URL，隐藏存储 key。 */
export function serializeSupportChatAttachments(
  metadata: Prisma.JsonValue | null | undefined
): SupportChatAttachmentView[] {
  return readSupportChatAttachmentRefs(metadata).map((ref) => ({
    id: ref.attachmentId,
    type: "image",
    url: buildSupportChatMediaUrl(ref.attachmentId),
    width: ref.width,
    height: ref.height,
  }));
}
