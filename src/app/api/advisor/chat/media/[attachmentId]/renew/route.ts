import { NextRequest, NextResponse } from "next/server";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { prisma } from "@/lib/prisma";
import {
  ADVISOR_CHANNEL,
  advisorAuthOptions,
  hasAdvisorAccess,
  loadAdvisorMember,
} from "@/lib/advisor-support";
import {
  buildSupportChatMediaUrl,
  isValidSupportChatAttachmentId,
} from "@/lib/support-chat-attachments";

export const dynamic = "force-dynamic";

/** 重新签发当前用户已绑定附件的短时 URL，供旧消息图片过期后刷新。 */
export const POST = withUserOrOAuthAuth(async (request: NextRequest, payload) => {
  const user = await loadAdvisorMember(payload.id);
  if (!user || user.status !== "ACTIVE") {
    return NextResponse.json(
      { success: false, error: { code: "ACCOUNT_UNAVAILABLE", message: "当前账号不可用" } },
      { status: 403 }
    );
  }
  if (!hasAdvisorAccess(user.membershipLevel)) {
    return NextResponse.json(
      { success: false, error: { code: "ADVISOR_MEMBERSHIP_REQUIRED", message: "会员等级不足" } },
      { status: 403 }
    );
  }
  const limited = await rateLimit(`advisor-chat-media-renew:${user.id}`, "default", {
    maxRequests: 60,
    windowMs: 60 * 1000,
    storage: "database",
  });
  if (!limited.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" } },
      { status: 429 }
    );
  }

  const match = /\/media\/([^/]+)\/renew\/?$/.exec(request.nextUrl.pathname);
  const attachmentId = match?.[1] ? decodeURIComponent(match[1]) : "";
  if (!isValidSupportChatAttachmentId(attachmentId)) {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_PARAMS", message: "图片标识无效" } },
      { status: 400 }
    );
  }

  const attachment = await prisma.supportChatAttachment.findFirst({
    where: {
      id: attachmentId,
      userId: user.id,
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
}, advisorAuthOptions());
