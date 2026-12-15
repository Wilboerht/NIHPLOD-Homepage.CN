import { NextRequest, NextResponse } from "next/server";
import { checkAdminRateLimit, verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";
import { ADVISOR_CHANNEL } from "@/lib/advisor-support";
import {
  buildSupportChatMediaUrl,
  isValidSupportChatAttachmentId,
} from "@/lib/support-chat-attachments";

export const dynamic = "force-dynamic";

/** 管理员重新签发已绑定附件的短时 URL。 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  const admin = await verifyAuth(request);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: { code: "UNAUTHORIZED", message: "未授权" } },
      { status: 401 }
    );
  }
  if (!hasAdminPermission(admin, "support:conversations:read")) {
    return NextResponse.json(
      { success: false, error: { code: "FORBIDDEN", message: "权限不足" } },
      { status: 403 }
    );
  }
  const rate = await checkAdminRateLimit(request, "support-conversations-read", admin.id, {
    maxRequests: 120,
    windowMs: 60 * 1000,
  });
  if (rate) return rate;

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
      status: "ATTACHED",
      messageId: { not: null },
      message: { is: { conversation: { channel: ADVISOR_CHANNEL } } },
    },
    select: { id: true },
  });
  if (!attachment) {
    return NextResponse.json(
      { success: false, error: { code: "NOT_FOUND", message: "图片不存在" } },
      { status: 404 }
    );
  }

  return NextResponse.json({
    success: true,
    data: { url: buildSupportChatMediaUrl(attachment.id) },
  });
}
