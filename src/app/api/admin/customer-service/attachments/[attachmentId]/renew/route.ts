import { NextRequest, NextResponse } from "next/server";
import { verifyAuth } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { prisma } from "@/lib/prisma";
import {
  buildSupportChatMediaUrl,
  isValidSupportChatAttachmentId,
} from "@/lib/support-chat-attachments";

export const dynamic = "force-dynamic";

/** 管理员重新签发已绑定附件的短时 URL。 */
export async function GET(request: NextRequest) {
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

  const match = /\/attachments\/([^/]+)\/renew\/?$/.exec(request.nextUrl.pathname);
  const attachmentId = match?.[1] ? decodeURIComponent(match[1]) : "";
  if (!isValidSupportChatAttachmentId(attachmentId)) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_PARAMS", message: "图片标识无效" } },
      { status: 400 }
    );
  }

  const attachment = await prisma.supportChatAttachment.findFirst({
    where: { id: attachmentId, status: "ATTACHED", messageId: { not: null } },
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
