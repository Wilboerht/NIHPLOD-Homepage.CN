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
    return deletePrivateOSSObject(objectName);
  }

  const target = localObjectPath(objectName);
  if (!target) return false;
  try {
    await fs.unlink(target);
    return true;
  } catch {
    return false;
  }
}
