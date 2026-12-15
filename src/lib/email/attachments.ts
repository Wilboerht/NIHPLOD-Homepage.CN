import { randomUUID } from "crypto";
import { promises as fs } from "fs";
import { dirname, resolve, sep } from "path";
import {
  deletePrivateOSSObject,
  getPrivateOSSObject,
  isPrivateBucketConfigured,
  signPrivateObjectUrl,
  uploadToPrivateOSS,
} from "@/lib/ali-oss";

const LOCAL_KEY_PREFIX = "private-local:";
const OSS_KEY_PREFIX = "private-oss:";
const OBJECT_PREFIX = "email-attachments/";
const PRIVATE_ROOT = resolve(process.cwd(), "private");
const SIGNED_URL_TTL_SECONDS = 5 * 60;

export type EmailAttachmentStorageBackend = "local" | "oss";

export type EmailAttachmentDownload =
  { kind: "redirect"; url: string } | { kind: "file"; path: string };

export function isLocalEmailStorageAllowed(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.ALLOW_LOCAL_EMAIL_STORAGE === "true";
}

const DANGEROUS_EXTENSION =
  /\.(?:exe|com|bat|cmd|msi|scr|pif|hta|vbs|vbe|jse|wsf|wsh|ps1|jar|lnk|reg|iso|img)$/i;
const DANGEROUS_CONTENT_TYPE =
  /^(?:application\/(?:x-msdownload|x-msdos-program|x-executable|x-sh|x-bat|vnd\.microsoft\.portable-executable|java-archive)|text\/javascript|application\/javascript)$/i;

export function isDangerousEmailAttachment(
  filename: string | null | undefined,
  contentType: string | null | undefined
): boolean {
  return DANGEROUS_EXTENSION.test(filename ?? "") || DANGEROUS_CONTENT_TYPE.test(contentType ?? "");
}

export function sanitizeEmailAttachmentFilename(input: string | null | undefined): string {
  const base = (input ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .trim();
  return (base || "attachment").slice(0, 180);
}

function asciiFallbackFilename(filename: string): string {
  return filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "attachment";
}

export function buildContentDisposition(filename: string, inline: boolean): string {
  const safe = sanitizeEmailAttachmentFilename(filename);
  const fallback = asciiFallbackFilename(safe);
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

const INLINE_IMAGE_MIME = /^image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)$/i;
const IMAGE_MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
  "image/vnd.microsoft.icon": "image/x-icon",
};
const IMAGE_EXTENSION_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jpe: "image/jpeg",
  jfif: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  dib: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
};

function sniffImageMime(buffer: Buffer | undefined): string | null {
  if (!buffer || buffer.length < 4) return null;
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "image/png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  const head = buffer.toString("ascii", 0, Math.min(buffer.length, 12));
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  if (buffer[0] === 0x42 && buffer[1] === 0x4d) return "image/bmp";
  if (
    head.slice(4, 8) === "ftyp" &&
    (head.slice(8, 12) === "avif" || head.slice(8, 12) === "avis")
  ) {
    return "image/avif";
  }
  if (buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00) {
    return "image/x-icon";
  }
  return null;
}

export function resolveInlineImageContentType(
  contentType: string | null | undefined,
  filename: string | null | undefined,
  buffer?: Buffer
): string | null {
  const raw = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (raw) {
    const aliased = IMAGE_MIME_ALIASES[raw] ?? raw;
    if (INLINE_IMAGE_MIME.test(aliased)) return aliased;
    if (raw !== "application/octet-stream" && raw !== "binary/octet-stream") return null;
  }

  const extension = (filename ?? "").match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
  const fromExtension = extension ? IMAGE_EXTENSION_MIME[extension] : null;
  if (fromExtension) return fromExtension;
  return sniffImageMime(buffer);
}

function localObjectPath(objectName: string): string | null {
  const target = resolve(PRIVATE_ROOT, objectName);
  if (!target.startsWith(`${PRIVATE_ROOT}${sep}`)) return null;
  return target;
}

export function getEmailAttachmentBackend(
  storageKey: string
): EmailAttachmentStorageBackend | null {
  if (storageKey.startsWith(LOCAL_KEY_PREFIX)) return "local";
  if (storageKey.startsWith(OSS_KEY_PREFIX)) return "oss";
  return null;
}

export function getEmailAttachmentObjectName(storageKey: string): string | null {
  if (storageKey.startsWith(LOCAL_KEY_PREFIX)) return storageKey.slice(LOCAL_KEY_PREFIX.length);
  if (storageKey.startsWith(OSS_KEY_PREFIX)) return storageKey.slice(OSS_KEY_PREFIX.length);
  return null;
}

export async function storeEmailAttachment(input: {
  accountId: string;
  messageKey: string;
  filename: string;
  contentType: string;
  buffer: Buffer;
}): Promise<{ storageKey: string }> {
  const safeName = sanitizeEmailAttachmentFilename(input.filename);
  const objectName = `${OBJECT_PREFIX}${input.accountId}/${input.messageKey}/${randomUUID()}-${safeName}`;

  if (isPrivateBucketConfigured()) {
    await uploadToPrivateOSS(
      input.buffer,
      objectName,
      input.contentType || "application/octet-stream"
    );
    return { storageKey: `${OSS_KEY_PREFIX}${objectName}` };
  }

  if (!isLocalEmailStorageAllowed()) {
    throw new Error("PRIVATE_EMAIL_STORAGE_NOT_CONFIGURED");
  }

  const target = localObjectPath(objectName);
  if (!target) throw new Error("INVALID_EMAIL_STORAGE_PATH");
  await fs.mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await fs.writeFile(target, input.buffer, { mode: 0o600 });
  return { storageKey: `${LOCAL_KEY_PREFIX}${objectName}` };
}

export async function storeEmailAttachmentWithRetry(
  input: {
    accountId: string;
    messageKey: string;
    filename: string;
    contentType: string;
    buffer: Buffer;
  },
  attempts = 3
): Promise<{ storageKey: string }> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await storeEmailAttachment(input);
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("EMAIL_ATTACHMENT_STORE_FAILED");
}

export async function resolveEmailAttachmentDownload(
  storageKey: string,
  filename: string,
  inline: boolean
): Promise<EmailAttachmentDownload | null> {
  const objectName = getEmailAttachmentObjectName(storageKey);
  const backend = getEmailAttachmentBackend(storageKey);
  if (!objectName || !backend) return null;

  if (backend === "oss") {
    if (!isPrivateBucketConfigured()) return null;
    const url = signPrivateObjectUrl(
      objectName,
      SIGNED_URL_TTL_SECONDS,
      buildContentDisposition(filename, inline)
    );
    return url ? { kind: "redirect", url } : null;
  }

  const target = localObjectPath(objectName);
  if (!target) return null;
  try {
    await fs.access(target);
    return { kind: "file", path: target };
  } catch {
    return null;
  }
}

export async function readEmailAttachmentBuffer(storageKey: string): Promise<Buffer | null> {
  const objectName = getEmailAttachmentObjectName(storageKey);
  const backend = getEmailAttachmentBackend(storageKey);
  if (!objectName || !backend) return null;

  if (backend === "oss") {
    if (!isPrivateBucketConfigured()) return null;
    return getPrivateOSSObject(objectName);
  }

  const target = localObjectPath(objectName);
  if (!target) return null;
  try {
    return await fs.readFile(target);
  } catch {
    return null;
  }
}

export async function deleteEmailAttachmentObject(storageKey: string): Promise<boolean> {
  const objectName = getEmailAttachmentObjectName(storageKey);
  const backend = getEmailAttachmentBackend(storageKey);
  if (!objectName || !backend) return false;

  if (backend === "oss") {
    if (!isPrivateBucketConfigured()) return false;
    try {
      return await deletePrivateOSSObject(objectName);
    } catch {
      return false;
    }
  }

  const target = localObjectPath(objectName);
  if (!target) return false;
  try {
    await fs.unlink(target);
    return true;
  } catch (error) {
    // 文件已不存在视为删除成功，避免清理任务因历史缺失文件永久卡住
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return true;
    return false;
  }
}

/** 带重试的附件对象删除；清理任务用它减少孤儿私有文件。 */
export async function deleteEmailAttachmentObjectWithRetry(
  storageKey: string,
  attempts = 3
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      if (await deleteEmailAttachmentObject(storageKey)) return true;
    } catch {
      // 单个对象删除异常不应中止任务清理，继续重试或交给下一轮
    }
    if (attempt < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
    }
  }
  return false;
}
