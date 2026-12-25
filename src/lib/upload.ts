import sharp from "sharp";
import { existsSync, mkdirSync, unlinkSync } from "fs";
import { writeFile } from "fs/promises";
import { join, resolve } from "path";
import { randomUUID } from "crypto";
import { fileTypeFromBuffer } from "file-type";
import { apiConsole } from "@/lib/logger";
import { isOSSConfigured, uploadToOSS, deleteOSSFiles, getOSSPublicDomain } from "./ali-oss";

/**
 * 智能存储模式检测 (优先级: OSS > Local)
 * 允许通过环境变量强制指定，否则采用自动降级策略
 */
function getAutoStorageMode(): "oss" | "local" {
  // 如果手动指定了模式，优先遵循
  if (process.env.STORAGE_MODE) {
    const mode = process.env.STORAGE_MODE;
    if (mode === "oss" || mode === "local") {
      return mode;
    }
    // 非法值（如旧的 "supabase"）fallback 到 local
    console.warn(`[Upload] 未知的 STORAGE_MODE: ${mode}，回退到 local`);
    return "local";
  }

  // 1. 优先检查 OSS
  if (isOSSConfigured()) {
    return "oss";
  }

  // 2. 默认 fallback 到 local
  return "local";
}

export const storageMode = getAutoStorageMode();

// 上传配置
export const uploadConfig = {
  maxFileSize: 10 * 1024 * 1024, // 10MB (支持 PDF)
  allowedTypes: [
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "application/pdf", // 支持 PDF
  ],
  uploadDir: "public/uploads",
  quality: 80, // WebP 质量
  maxWidth: 2000, // 最大宽度
  maxHeight: 2000, // 最大高度
};

// MIME 到安全扩展名的映射（服务端上传强制使用）
const MIME_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
};

// 安全字符白名单
const FILENAME_SAFE_REGEX = /^[a-zA-Z0-9._-]+$/;
const PATH_SAFE_REGEX = /^[a-zA-Z0-9._/-]+$/;
const FOLDER_SAFE_REGEX = /^[a-zA-Z0-9_-]+$/;

/**
 * 校验 folder 白名单
 */
export function validateFolder(folder: string): { valid: boolean; error?: string } {
  if (!FOLDER_SAFE_REGEX.test(folder)) {
    return { valid: false, error: "folder 只能包含字母、数字、下划线和连字符" };
  }
  return { valid: true };
}

/**
 * 校验文件名安全字符
 */
export function validateFilename(filename: string): boolean {
  return FILENAME_SAFE_REGEX.test(filename);
}

/**
 * 获取 MIME 类型对应的安全扩展名
 */
export function getSafeExtension(mimeType: string): string | null {
  return MIME_TO_EXT[mimeType] || null;
}

// 图片尺寸配置
export const imageSizes = {
  thumbnail: { width: 400, height: 400, quality: 80 }, // 缩略图
  small: { width: 640, height: 640, quality: 80 }, // 小图
  medium: { width: 1024, height: 1024, quality: 80 }, // 中图
  large: { width: 1920, height: 1920, quality: 85 }, // 大图
  og: { width: 1200, height: 630, quality: 85 }, // OG 分享图
} as const;

export type ImageSizeKey = keyof typeof imageSizes;

/**
 * 头像专用处理参数：
 * - 头像展示尺寸远小于通用图片（最大 80–96px 逻辑像素），512px 已覆盖 3x DPR 与子站使用；
 * - 不再生成缩略图/模糊占位符（头像渲染未使用，纯占额外存储与 CPU）。
 */
export const avatarProcessing = {
  maxSize: 512,
  quality: 80,
  /** 头像无需超高像素原图，限制解码像素数以防压缩炸弹耗尽内存 */
  inputPixelLimit: 40_000_000,
} as const;

// 上传结果类型
export interface UploadResult {
  url: string;
  filename: string;
  originalName: string;
  size: number;
  width: number;
  height: number;
  format: string;
  blurDataURL?: string; // Base64 模糊占位符
  thumbnailUrl?: string; // 缩略图 URL
}

// 验证文件类型
export function validateFileType(mimeType: string): boolean {
  return uploadConfig.allowedTypes.includes(mimeType);
}

// 验证文件大小
export function validateFileSize(size: number): boolean {
  return size <= uploadConfig.maxFileSize;
}

/**
 * 通过 magic bytes 检测文件真实类型（防止 MIME 伪造）
 * @param buffer 文件内容
 * @returns 检测结果
 */
export async function validateFileBuffer(
  buffer: Buffer
): Promise<{ valid: boolean; detectedType?: string; error?: string }> {
  const type = await fileTypeFromBuffer(buffer);
  if (!type) {
    return { valid: false, error: "无法识别文件类型或文件内容为空" };
  }
  if (!uploadConfig.allowedTypes.includes(type.mime)) {
    return {
      valid: false,
      detectedType: type.mime,
      error: `不支持的文件类型: ${type.mime}。支持的类型: ${uploadConfig.allowedTypes.join(", ")}`,
    };
  }
  return { valid: true, detectedType: type.mime };
}

// 路径净化：只允许字母、数字、下划线、连字符和单层路径
function sanitizeFolder(folder: string): string {
  return folder
    .replace(/\\/g, "/")
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");
}

// 确保上传目录存在
function ensureUploadDir(folder: string = ""): string {
  const baseDir = join(process.cwd(), uploadConfig.uploadDir);
  const sanitized = sanitizeFolder(folder);
  const targetDir = sanitized ? join(baseDir, sanitized) : baseDir;

  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true });
  }

  return targetDir;
}

// 生成唯一文件名
function generateFilename(): string {
  const uuid = randomUUID();
  const timestamp = Date.now();
  return `${timestamp}-${uuid}.webp`;
}

// ============================================
// 图片处理核心函数
// ============================================

/**
 * 生成模糊占位符 (Base64 Data URL)
 * 用于 Next.js Image 组件的 blurDataURL
 */
export async function generateBlurDataURL(buffer: Buffer): Promise<string> {
  const blurBuffer = await sharp(buffer)
    .rotate()
    .resize(10, 10, { fit: "inside" })
    .blur(2)
    .webp({ quality: 20 })
    .toBuffer();

  return `data:image/webp;base64,${blurBuffer.toString("base64")}`;
}

/**
 * 生成指定尺寸的图片
 */
export async function generateSizedImage(
  buffer: Buffer,
  size: ImageSizeKey,
  folder: string = "images"
): Promise<{ url: string; width: number; height: number }> {
  const folderCheck = validateFolder(folder);
  if (!folderCheck.valid) {
    throw new Error(folderCheck.error);
  }

  const config = imageSizes[size];
  const filename = generateFilename();

  const { data: processedBuffer, info } = await sharp(buffer)
    .rotate()
    .resize({
      width: config.width,
      height: config.height,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: config.quality })
    .toBuffer({ resolveWithObject: true });

  let url: string;

  if (storageMode === "oss") {
    // 优先级 1: 阿里云 OSS
    const objectName = `${folder}/${size}/${filename}`;
    const result = await uploadToOSS(processedBuffer, objectName, "image/webp");
    url = result.url;
  } else {
    // 优先级 2: 本地存储
    const uploadDir = ensureUploadDir(`${folder}/${size}`);
    const filepath = join(uploadDir, filename);
    await writeFile(filepath, processedBuffer);
    url = `/uploads/${folder}/${size}/${filename}`;
  }

  return { url, width: info.width, height: info.height };
}

/**
 * 处理并保存图片 (主函数)
 * 自动生成缩略图和模糊占位符
 */
export async function processAndSaveImage(
  buffer: Buffer,
  originalName: string,
  folder: string = "images",
  options: {
    generateThumbnail?: boolean;
    generateBlur?: boolean;
    maxWidth?: number;
    maxHeight?: number;
    quality?: number;
    inputPixelLimit?: number;
  } = {}
): Promise<UploadResult> {
  const folderCheck = validateFolder(folder);
  if (!folderCheck.valid) {
    throw new Error(folderCheck.error);
  }

  const {
    generateThumbnail = true,
    generateBlur = true,
    maxWidth = uploadConfig.maxWidth,
    maxHeight = uploadConfig.maxHeight,
    quality = uploadConfig.quality,
    inputPixelLimit,
  } = options;
  const createdUrls: string[] = [];

  try {
    const filename = generateFilename();

    // 处理图片：自动应用 EXIF 方向（手机竖拍照片），限制在给定画幅内，转 WebP 压缩
    const image = inputPixelLimit
      ? sharp(buffer, { limitInputPixels: inputPixelLimit })
      : sharp(buffer);
    const { data: processedImage, info } = await image
      .rotate()
      .resize({
        width: maxWidth,
        height: maxHeight,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality })
      .toBuffer({ resolveWithObject: true });

    let url: string;

    if (storageMode === "oss") {
      // 优先级 1: 阿里云 OSS
      const objectName = `${folder}/${filename}`;
      const result = await uploadToOSS(processedImage, objectName, "image/webp");
      url = result.url;
    } else {
      // 优先级 2: 本地存储（直接写已编码 buffer，避免二次解码/编码）
      const uploadDir = ensureUploadDir(folder);
      const filepath = join(uploadDir, filename);
      await writeFile(filepath, processedImage);
      url = `/uploads/${folder}/${filename}`;
    }
    createdUrls.push(url);

    // 生成模糊占位符
    let blurDataURL: string | undefined;
    if (generateBlur) {
      blurDataURL = await generateBlurDataURL(buffer);
    }

    // 生成缩略图
    let thumbnailUrl: string | undefined;
    if (generateThumbnail) {
      const thumbnail = await generateSizedImage(buffer, "thumbnail", folder);
      thumbnailUrl = thumbnail.url;
      createdUrls.push(thumbnailUrl);
    }

    return {
      url,
      filename,
      originalName,
      size: processedImage.length,
      width: info.width,
      height: info.height,
      format: "webp",
      blurDataURL,
      thumbnailUrl,
    };
  } catch (error) {
    for (const url of createdUrls) {
      try {
        await deleteUploadedFile(url);
      } catch (cleanupError) {
        apiConsole.error("[Upload] 部分上传失败后的文件清理失败:", cleanupError);
      }
    }
    throw error;
  }
}

/**
 * 头像上传专用：512px 上限、q80、不生成缩略图/模糊占位符。
 * 头像渲染会直接使用该主图（无需额外派生文件），显著节省存储与带宽。
 */
export async function processAndSaveAvatar(
  buffer: Buffer,
  originalName: string
): Promise<UploadResult> {
  return processAndSaveImage(buffer, originalName, "avatars", {
    generateThumbnail: false,
    generateBlur: false,
    maxWidth: avatarProcessing.maxSize,
    maxHeight: avatarProcessing.maxSize,
    quality: avatarProcessing.quality,
    inputPixelLimit: avatarProcessing.inputPixelLimit,
  });
}

/**
 * 仅处理图片（缩放 + 转 WebP），不落盘。
 * 供需要自定义存储目标的调用方使用（如私有 bucket 直传）。
 */
export async function processImageToWebp(buffer: Buffer): Promise<Buffer> {
  return sharp(buffer, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize({
      width: uploadConfig.maxWidth,
      height: uploadConfig.maxHeight,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: uploadConfig.quality })
    .toBuffer();
}

/**
 * 上传文件（不做处理，适用于 PDF 等非图片文件）
 * 注意：扩展名由 mimeType 从白名单映射决定，不会使用用户传入的 originalName
 */
export async function uploadFile(
  buffer: Buffer,
  _originalName: string,
  mimeType: string,
  folder: string = "files",
  allowedTypes: string[] = uploadConfig.allowedTypes
): Promise<{ url: string; filename: string; size: number }> {
  const folderCheck = validateFolder(folder);
  if (!folderCheck.valid) {
    throw new Error(folderCheck.error);
  }

  if (!allowedTypes.includes(mimeType)) {
    throw new Error(`不支持的文件类型: ${mimeType}`);
  }

  const safeExt = getSafeExtension(mimeType);
  if (!safeExt) {
    throw new Error(`无法确定安全扩展名: ${mimeType}`);
  }

  const timestamp = Date.now();
  const uuid = randomUUID();
  const filename = `${timestamp}-${uuid}.${safeExt}`;

  if (!validateFilename(filename)) {
    throw new Error("生成的文件名包含非法字符");
  }

  let url: string;

  if (storageMode === "oss") {
    // 优先级 1: 阿里云 OSS
    const objectName = `${folder}/${filename}`;
    const result = await uploadToOSS(buffer, objectName, mimeType);
    url = result.url;
  } else {
    // 优先级 2: 本地存储
    const uploadDir = ensureUploadDir(folder);
    const filepath = join(uploadDir, filename);
    const fs = await import("fs/promises");
    await fs.writeFile(filepath, buffer);
    url = `/uploads/${folder}/${filename}`;
  }

  return {
    url,
    filename,
    size: buffer.length,
  };
}

// 删除上传的文件
export async function deleteUploadedFile(url: string): Promise<boolean> {
  try {
    // 只允许删除配置的自有 OSS 域名下的对象，禁止凭 "aliyuncs.com" 子串
    // 删除任意 Aliyun Bucket（防止流入任意 URL 后造成跨对象删除）。
    const ossHost = (() => {
      try {
        return new URL(getOSSPublicDomain()).host;
      } catch {
        return null;
      }
    })();
    const parsedHost = (() => {
      try {
        return new URL(url).host;
      } catch {
        return null;
      }
    })();

    if (parsedHost && ossHost && parsedHost === ossHost) {
      await deleteOSSFiles([url]);
      return true;
    } else if (url.startsWith("/uploads/")) {
      // 识别为本地存储，先进行 URL 解码（防止 %2e%2e 编码绕过）
      let decodedUrl: string;
      try {
        decodedUrl = decodeURIComponent(url);
      } catch {
        apiConsole.error("[DeleteFile] URL 解码失败:", url);
        return false;
      }

      // 白名单字符检查
      if (!PATH_SAFE_REGEX.test(decodedUrl)) {
        apiConsole.error("[DeleteFile] 路径包含非法字符:", decodedUrl);
        return false;
      }

      const relativePath = decodedUrl.replace(/^\//, "");
      const segments = relativePath.split("/");

      // 严格拒绝任何包含路径遍历的段
      for (const segment of segments) {
        if (segment === ".." || segment === ".") {
          apiConsole.error("[DeleteFile] 路径包含非法段:", segment);
          return false;
        }
      }

      const publicDir = resolve(join(process.cwd(), "public"));
      const filepath = resolve(join(publicDir, relativePath));

      // 路径越界检查
      if (!filepath.startsWith(publicDir)) {
        apiConsole.error("[DeleteFile] 路径越界:", filepath);
        return false;
      }

      if (existsSync(filepath)) {
        unlinkSync(filepath);
      }
      // 本地文件不存在视为幂等成功；路径非法、存储不受支持等 false 仍由调用方重试。
      return true;
    }

    return false;
  } catch (error) {
    apiConsole.error("删除文件失败:", error);
    throw error;
  }
}

// 验证上传文件（服务端）
export function validateUploadServer(
  mimeType: string,
  size: number
): { valid: boolean; error?: string } {
  if (!validateFileType(mimeType)) {
    return {
      valid: false,
      error: `不支持的文件类型: ${mimeType}。支持的类型: ${uploadConfig.allowedTypes.join(", ")}`,
    };
  }

  if (!validateFileSize(size)) {
    const maxMB = uploadConfig.maxFileSize / (1024 * 1024);
    return {
      valid: false,
      error: `文件大小超过限制。最大允许: ${maxMB}MB`,
    };
  }

  return { valid: true };
}
