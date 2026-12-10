import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { apiConsole } from "@/lib/logger";
import { BODY_LIMITS } from "@/lib/body-limits";
import { isBodyTooLargeError, payloadTooLargeResponse, readFormDataBody } from "@/lib/request-body";
import { sanitizeEmailAttachmentFilename } from "@/lib/email/attachments";
import { scanOutgoingAttachments } from "@/lib/email/antivirus";
import { replaceEmailDraftAttachments } from "@/lib/email/drafts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件发送" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    let formData: FormData;
    try {
      formData = await readFormDataBody(request, BODY_LIMITS.emailSend);
    } catch (error) {
      if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
      return NextResponse.json(
        { success: false, error: { code: "INVALID_FORM", message: "请求格式错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const files = formData
      .getAll("attachments")
      .filter((entry): entry is File => entry instanceof File);
    if (files.length > MAX_ATTACHMENTS) {
      return NextResponse.json(
        { success: false, error: { code: "TOO_MANY_ATTACHMENTS", message: "附件数量过多" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    let totalBytes = 0;
    const attachments: { filename: string; contentType: string; content: Buffer }[] = [];
    for (const file of files) {
      if (file.size === 0) continue;
      if (file.size > MAX_ATTACHMENT_BYTES) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ATTACHMENT_TOO_LARGE", message: "单个附件不能超过 10MB" },
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      totalBytes += file.size;
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
        return NextResponse.json(
          {
            success: false,
            error: { code: "ATTACHMENTS_TOO_LARGE", message: "附件总大小不能超过 25MB" },
          },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }
      attachments.push({
        filename: sanitizeEmailAttachmentFilename(file.name),
        contentType: file.type || "application/octet-stream",
        content: Buffer.from(await file.arrayBuffer()),
      });
    }

    if (attachments.length > 0) {
      const scan = await scanOutgoingAttachments(attachments);
      if (!scan.ok) {
        const infected = scan.result.status === "INFECTED";
        return NextResponse.json(
          {
            success: false,
            error: {
              code: infected ? "ATTACHMENT_INFECTED" : "ATTACHMENT_SCAN_BLOCKED",
              message: infected
                ? `附件 ${scan.filename} 检测到病毒${scan.result.signature ? `：${scan.result.signature}` : ""}`
                : `附件 ${scan.filename} 扫描失败，已按策略阻断保存`,
            },
          },
          { status: 422, headers: NO_STORE_HEADERS }
        );
      }
    }

    const result = await replaceEmailDraftAttachments(id, attachments, admin);
    if ("error" in result) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "EMAIL_DRAFT_UNAVAILABLE",
            message: result.error === "NOT_FOUND" ? "草稿不存在" : "无权操作该草稿",
          },
        },
        { status, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { success: true, data: { draft: result.draft } },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 保存草稿附件失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
