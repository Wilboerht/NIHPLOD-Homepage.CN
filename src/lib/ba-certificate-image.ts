import sharp from "sharp";

export type CertificatePreviewFormat = "webp" | "png";

export interface CertificateImageVariant {
  body: Buffer;
  contentType: string;
  contentLength: number;
}

const MAX_INPUT_BYTES = 20 * 1024 * 1024;
const MIN_WIDTH = 120;
const MAX_WIDTH = 1600;

/** 预览宽度收敛到 120–1600，避免被当成原图或超大图处理。 */
export function parsePreviewWidth(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(parsed)));
}

/**
 * 将 BA 返回的证书预览按需缩放/转 WebP。
 * - 没有 width/format 时返回 null，调用方继续流式透传
 * - sharp 处理失败时回退原始 buffer，保证预览可用
 */
export async function prepareCertificateImage(
  response: Response,
  options: { width?: number; format?: CertificatePreviewFormat }
): Promise<CertificateImageVariant | null> {
  if (!options.width && !options.format) return null;

  const contentType = response.headers.get("content-type") || "";
  if (!contentType.startsWith("image/")) return null;

  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_INPUT_BYTES) return null;

  const input = Buffer.from(await response.arrayBuffer());
  if (input.length === 0) return null;

  if (input.length > MAX_INPUT_BYTES) {
    return { body: input, contentType, contentLength: input.length };
  }

  try {
    let image = sharp(input, { failOn: "none" }).rotate();
    const metadata = await image.metadata();
    const width = options.width;
    const shouldResize = Boolean(width && metadata.width && metadata.width > width);

    if (shouldResize && width) {
      image = image.resize({ width, withoutEnlargement: true });
    }

    if (options.format === "webp") {
      image = image.webp({ quality: 88, effort: 4 });
    } else if (options.format === "png" || shouldResize) {
      image = image.png({ compressionLevel: 9, adaptiveFiltering: true });
    } else {
      return { body: input, contentType, contentLength: input.length };
    }

    const body = await image.toBuffer();
    if (body.length === 0) {
      return { body: input, contentType, contentLength: input.length };
    }
    return {
      body,
      contentType: options.format === "webp" ? "image/webp" : "image/png",
      contentLength: body.length,
    };
  } catch {
    return { body: input, contentType, contentLength: input.length };
  }
}
