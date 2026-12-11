import { renderEmailHtmlDocument } from "@/lib/email/render";
import { isEmailAttachmentBlocked } from "@/lib/email/antivirus";
import {
  readEmailAttachmentBuffer,
  resolveInlineImageContentType,
} from "@/lib/email/attachments";

const MAX_INLINE_DATA_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_INLINE_DATA_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_DATA_IMAGES = 30;

export interface MessageAttachmentImageRow {
  id: string;
  filename: string;
  contentType: string | null;
  sizeBytes: number;
  contentId: string | null;
  storageKey: string;
  scanStatus: string | null;
}

export interface InlineImageDataResult {
  urls: Map<string, string>;
  unavailable: Set<string>;
}

export async function buildInlineImageDataUrls(
  attachments: readonly MessageAttachmentImageRow[],
  html: string | null
): Promise<InlineImageDataResult> {
  const urls = new Map<string, string>();
  const unavailable = new Set<string>();
  if (!html || !/cid:/i.test(html)) return { urls, unavailable };

  let totalBytes = 0;
  for (const attachment of attachments) {
    if (urls.size >= MAX_INLINE_DATA_IMAGES) break;
    if (!attachment.contentId || isEmailAttachmentBlocked(attachment.scanStatus)) continue;
    if (attachment.sizeBytes > MAX_INLINE_DATA_IMAGE_BYTES) continue;

    const preflightType = resolveInlineImageContentType(
      attachment.contentType,
      attachment.filename
    );
    const genericType = !attachment.contentType
      ? true
      : /^(?:application|binary)\/octet-stream$/i.test(
          attachment.contentType.split(";")[0].trim()
        );
    if (!preflightType && !genericType) {
      unavailable.add(attachment.id);
      continue;
    }

    const buffer = await readEmailAttachmentBuffer(attachment.storageKey).catch(() => null);
    if (!buffer) {
      unavailable.add(attachment.id);
      continue;
    }
    const contentType = resolveInlineImageContentType(
      attachment.contentType,
      attachment.filename,
      buffer
    );
    if (!contentType || buffer.length > MAX_INLINE_DATA_IMAGE_BYTES) {
      unavailable.add(attachment.id);
      continue;
    }
    if (totalBytes + buffer.length > MAX_INLINE_DATA_TOTAL_BYTES) break;

    totalBytes += buffer.length;
    urls.set(attachment.id, `data:${contentType};base64,${buffer.toString("base64")}`);
  }
  return { urls, unavailable };
}

export async function renderEmailMessageDocument(input: {
  html: string | null;
  text: string | null;
  attachments: readonly MessageAttachmentImageRow[];
  allowRemoteImages: boolean;
  baseUrl: string;
}): Promise<string> {
  const inlineImageData = await buildInlineImageDataUrls(input.attachments, input.html);
  return renderEmailHtmlDocument({
    html: input.html,
    text: input.text,
    allowRemoteImages: input.allowRemoteImages,
    proxyRemoteImages: true,
    baseUrl: input.baseUrl,
    inlineAttachments: input.attachments
      .filter(
        (attachment) =>
          !isEmailAttachmentBlocked(attachment.scanStatus) &&
          !inlineImageData.unavailable.has(attachment.id)
      )
      .map((attachment) => ({
        id: attachment.id,
        contentId: attachment.contentId,
        url: inlineImageData.urls.get(attachment.id),
      })),
  });
}
