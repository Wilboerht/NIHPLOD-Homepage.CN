import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";
import { csrfForbiddenResponse, validateCSRFToken } from "@/lib/csrf";
import {
  deleteSupportChatImageObject,
  isValidSupportChatAttachmentId,
} from "@/lib/support-chat-media";
import { enqueueSupportMediaDeletionStandalone } from "@/lib/support-chat-cleanup";
import { apiConsole } from "@/lib/logger";

export const dynamic = "force-dynamic";

/** 管理员丢弃尚未发送的 PENDING 图片，避免占用用户图片配额。 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  if (!validateCSRFToken(request)) return csrfForbiddenResponse();
  try {
    const admin = await verifyAuth(request);
    if (!admin) {
      return NextResponse.json(
        { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
        { status: 401 }
      );
    }
    if (!hasAdminPermission(admin, "support:conversations:write")) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：客服会话回复" } },
        { status: 403 }
      );
    }
    const limited = await checkAdminRateLimit(request, "support-conversations-write", admin.id);
    if (limited) return limited;

    const { attachmentId } = await params;
    if (!isValidSupportChatAttachmentId(attachmentId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "图片标识无效" } },
        { status: 400 }
      );
    }

    const attachment = await prisma.supportChatAttachment.findFirst({
      where: {
        id: attachmentId,
        uploadedByAdminId: admin.id,
        status: "PENDING",
      },
      select: { id: true, objectKey: true },
    });
    if (!attachment) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "图片不存在或已发送" } },
        { status: 404 }
      );
    }

    const deleted = await prisma.supportChatAttachment.deleteMany({
      where: {
        id: attachment.id,
        uploadedByAdminId: admin.id,
        status: "PENDING",
      },
    });
    if (deleted.count === 0) {
      return NextResponse.json(
        { success: false, error: { code: "ALREADY_SENT", message: "图片已发送，无法删除" } },
        { status: 409 }
      );
    }

    const objectDeleted = await deleteSupportChatImageObject(attachment.objectKey);
    if (!objectDeleted) {
      await enqueueSupportMediaDeletionStandalone([attachment.objectKey]);
    }
    return NextResponse.json({ success: true, data: { id: attachment.id } });
  } catch (error) {
    apiConsole.error("[AdminCustomerService] discard attachment failed", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "删除图片失败，请重试" } },
      { status: 500 }
    );
  }
}
