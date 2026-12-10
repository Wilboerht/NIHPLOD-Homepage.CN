import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { canAccessEmailAccount } from "@/lib/email/access";
import { buildContentDisposition, readEmailAttachmentBuffer } from "@/lib/email/attachments";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; attachmentId: string }> }
) {
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401, headers: NO_STORE_HEADERS }
      );
    }
    if (!hasAdminPermission(admin, "email:read")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件服务查看" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    const limited = await checkAdminRateLimit(request, "email:read", admin.id);
    if (limited) return limited;

    const { id, attachmentId } = await params;
    if (!validateCUID(id) || !validateCUID(attachmentId)) return invalidIdResponse();

    const attachment = await prisma.emailDraftAttachment.findUnique({
      where: { id: attachmentId },
      select: {
        filename: true,
        contentType: true,
        storageKey: true,
        draft: {
          select: {
            id: true,
            adminId: true,
            account: { select: { allowedRoles: true } },
          },
        },
      },
    });
    if (!attachment || attachment.draft.id !== id) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "草稿附件不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (attachment.draft.adminId && attachment.draft.adminId !== admin.id) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "草稿附件不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessEmailAccount(admin.role, attachment.draft.account.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权查看该草稿附件" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const buffer = await readEmailAttachmentBuffer(attachment.storageKey);
    if (!buffer) {
      return NextResponse.json(
        { success: false, error: { code: "ATTACHMENT_UNAVAILABLE", message: "草稿附件不可用" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const contentType = (attachment.contentType || "application/octet-stream")
      .replace(/[\r\n]/g, "")
      .slice(0, 200);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": contentType,
        "Content-Length": String(buffer.length),
        "Content-Disposition": buildContentDisposition(attachment.filename, false),
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    apiConsole.error("[AdminEmail] 下载草稿附件失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
