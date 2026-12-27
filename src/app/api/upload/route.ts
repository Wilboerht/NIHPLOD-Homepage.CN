import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission, type AdminPermission } from "@/lib/admin-permissions";
import { apiConsole } from "@/lib/logger";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { BODY_LIMITS } from "@/lib/body-limits";
import { isBodyTooLargeError, payloadTooLargeResponse, readFormDataBody } from "@/lib/request-body";
import {
  processAndSaveImage,
  uploadFile,
  validateUploadServer,
  validateFileBuffer,
  validateFolder,
} from "@/lib/upload";
import { registerArticleMediaAsset } from "@/lib/article-media-assets";
import { prisma } from "@/lib/prisma";
import { enqueueMediaDeletions } from "@/lib/media-deletion";

/** 产品图片上传后若未随产品保存，24 小时后由媒体删除队列自动清理（仍需引用检查保护） */
const PRODUCT_UPLOAD_ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;

// POST /api/upload - 上传图片
// 强制动态渲染，禁止静态预渲染
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  if (!validateCSRFToken(request)) {
    return csrfForbiddenResponse();
  }

  try {
    // 验证认证
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权访问" } },
        { status: 401 }
      );
    }

    // 媒体上传需至少具备一个内容写权限；防止财务/客服等只读角色写入文件系统
    const canManageMedia = (
      [
        "products:write",
        "categories:write",
        "jobs:write",
        "articles:write",
        "applications:write",
        "sso:clients:write",
      ] as const
    ).some((permission) => hasAdminPermission(admin, permission));
    if (!canManageMedia) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无媒体上传权限" } },
        { status: 403 }
      );
    }

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-upload", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    // 获取表单数据（有硬上限，chunked 请求也受控）
    const formData = await readFormDataBody(request, BODY_LIMITS.imageUpload);
    const file = formData.get("file") as File | null;
    const folder = (formData.get("folder") as string) || "images";

    // folder 白名单校验
    const folderCheck = validateFolder(folder);
    if (!folderCheck.valid) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_FOLDER", message: folderCheck.error } },
        { status: 400 }
      );
    }

    // 头像文件由专用上传接口处理并登记 AvatarAsset，通用媒体上传禁止写入该目录，
    // 避免产生无法被头像生命周期追踪的孤儿文件。
    if (folder === "avatars") {
      return NextResponse.json(
        {
          success: false,
          error: { code: "INVALID_FOLDER", message: "头像请使用头像上传接口" },
        },
        { status: 400 }
      );
    }

    if (!file) {
      return NextResponse.json(
        { success: false, error: { code: "NO_FILE", message: "请选择要上传的文件" } },
        { status: 400 }
      );
    }

    // 验证扩展名白名单
    const ext = file.name.split(".").pop()?.toLowerCase() || "";
    const allowedExts = ["jpg", "jpeg", "png", "webp", "gif", "pdf"];
    if (!allowedExts.includes(ext)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_FILE_EXT", message: "不支持的文件扩展名" } },
        { status: 400 }
      );
    }

    // 按目录收敛权限：不同业务域只能写入自己的上传目录
    const folderPermissionMap: Record<string, AdminPermission> = {
      articles: "articles:write",
      files: "articles:write",
      products: "products:write",
      images: "products:write",
      categories: "categories:write",
      jobs: "jobs:write",
    };
    // PDF 实际保存到 files 目录，权限必须按实际存储目录收敛
    const effectiveFolder = file.type === "application/pdf" ? "files" : folder;
    const requiredFolderPermission = folderPermissionMap[effectiveFolder];
    if (!requiredFolderPermission) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_FOLDER", message: "不支持的上传目录" } },
        { status: 400 }
      );
    }
    if (!hasAdminPermission(admin, requiredFolderPermission)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无该目录的上传权限" } },
        { status: 403 }
      );
    }

    // 验证文件
    const validation = validateUploadServer(file.type, file.size);
    if (!validation.valid) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_FILE", message: validation.error } },
        { status: 400 }
      );
    }

    // 读取文件内容
    const buffer = Buffer.from(await file.arrayBuffer());

    // 检测真实文件类型（防止 MIME 伪造）
    const typeCheck = await validateFileBuffer(buffer);
    if (!typeCheck.valid) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_FILE_TYPE", message: typeCheck.error } },
        { status: 400 }
      );
    }
    if (!typeCheck.detectedType || typeCheck.detectedType !== file.type) {
      return NextResponse.json(
        { success: false, error: { code: "MIME_MISMATCH", message: "文件内容与声明类型不一致" } },
        { status: 400 }
      );
    }
    const expectedExts: Record<string, readonly string[]> = {
      "image/jpeg": ["jpg", "jpeg"],
      "image/png": ["png"],
      "image/webp": ["webp"],
      "image/gif": ["gif"],
      "application/pdf": ["pdf"],
    };
    if (!(expectedExts[file.type] ?? []).includes(ext)) {
      return NextResponse.json(
        { success: false, error: { code: "EXT_MISMATCH", message: "文件扩展名与内容类型不一致" } },
        { status: 400 }
      );
    }

    // 安全清理文件名：移除路径遍历字符，仅保留安全字符
    const safeName = file.name
      .replace(/\\/g, "/") // 统一分隔符
      .replace(/^.*[\\/]/, "") // 移除目录路径
      .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, "_") // 仅保留安全字符
      .replace(/_{2,}/g, "_") // 压缩连续下划线
      .substring(0, 200); // 限制长度

    // PDF 无法通过 sharp 处理，走原样保存管线；图片走压缩处理管线
    const mimeType = file.type;
    const result =
      mimeType === "application/pdf"
        ? await uploadFile(buffer, safeName || "upload", mimeType, "files", ["application/pdf"])
        : await processAndSaveImage(buffer, safeName || "upload", folder, {
            // 品牌动态只使用原图 URL，不生成未被引用的缩略图/模糊图
            generateThumbnail: folder !== "articles",
            generateBlur: folder !== "articles",
          });

    if (folder === "articles" && mimeType !== "application/pdf") {
      const imageResult = result as {
        url: string;
        filename?: string;
        size?: number;
        width?: number;
        height?: number;
        thumbnailUrl?: string;
        format?: string;
      };
      await registerArticleMediaAsset({
        url: imageResult.url,
        filename: imageResult.filename,
        contentType: imageResult.format ? `image/${imageResult.format}` : mimeType,
        sizeBytes: imageResult.size,
        width: imageResult.width,
        height: imageResult.height,
        derivedUrls: imageResult.thumbnailUrl ? [imageResult.thumbnailUrl] : [],
        createdBy: admin.id,
      });
    }

    // 产品图片上传发生在保存产品之前：先登记延迟孤儿删除任务，
    // 若随产品成功保存，媒体删除队列执行时会因 Image 引用而放弃删除；
    // 若保存失败或放弃编辑，宽限期满后自动清理原图与缩略图，避免永久孤儿。
    // 仅限 products 目录，避免误删可能被其他内容复用的通用 images 文件。
    if (folder === "products" && mimeType !== "application/pdf") {
      const imageResult = result as { url: string; thumbnailUrl?: string };
      try {
        await prisma.$transaction((tx) =>
          enqueueMediaDeletions(
            tx,
            [imageResult.url, ...(imageResult.thumbnailUrl ? [imageResult.thumbnailUrl] : [])],
            { delayMs: PRODUCT_UPLOAD_ORPHAN_GRACE_MS }
          )
        );
      } catch (error) {
        apiConsole.error("[Upload] 登记产品图片延迟孤儿清理任务失败:", error);
      }
    }

    return NextResponse.json({
      success: true,
      data: result,
    });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    apiConsole.error("[Upload] 上传失败:", error);
    const isDev = process.env.NODE_ENV === "development";
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "UPLOAD_ERROR",
          message: isDev
            ? error instanceof Error
              ? error.message
              : "上传失败"
            : "上传失败，请稍后重试",
        },
      },
      { status: 500 }
    );
  }
}
