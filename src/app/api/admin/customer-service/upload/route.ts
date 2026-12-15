/**
 * 客服会话图片上传（管理端）
 * POST /api/admin/customer-service/upload - multipart/form-data：file + conversationId
 *
 * 权限：support:conversations:write；CSRF/限流与其它管理端写接口一致。
 * 附件归属会话用户，发送消息时由管理端消息接口绑定。
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { ADVISOR_CHANNEL, hasAdvisorHumanAccess } from "@/lib/advisor-support";
import { isSupportClaimStale } from "@/lib/support-conversation-state";
import { BODY_LIMITS } from "@/lib/body-limits";
import { isBodyTooLargeError, payloadTooLargeResponse, readFormDataBody } from "@/lib/request-body";
import { deleteSupportChatImageObject, uploadSupportChatImage } from "@/lib/support-chat-media";
import { enqueueSupportMediaDeletionStandalone } from "@/lib/support-chat-cleanup";
import {
  assertSupportChatImageUploadAllowedTx,
  SupportChatLimitError,
  withSupportChatUserLock,
} from "@/lib/support-chat-quota";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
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
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();

    const rateLimitResponse = await checkAdminRateLimit(request, "admin-write", admin.id);
    if (rateLimitResponse) return rateLimitResponse;

    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > BODY_LIMITS.imageUpload + 512 * 1024) {
      return NextResponse.json(
        { success: false, error: { code: "FILE_TOO_LARGE", message: "图片不能超过 5MB" } },
        { status: 413 }
      );
    }

    let formData: FormData;
    try {
      formData = await readFormDataBody(request, BODY_LIMITS.imageUpload);
    } catch (error) {
      if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
      return NextResponse.json(
        { success: false, error: { code: "INVALID_FORM", message: "请求格式错误" } },
        { status: 400 }
      );
    }

    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json(
        { success: false, error: { code: "NO_FILE", message: "请选择要发送的图片" } },
        { status: 400 }
      );
    }

    const conversationId = formData.get("conversationId");
    if (typeof conversationId !== "string" || !validateCUID(conversationId)) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "会话标识无效" } },
        { status: 400 }
      );
    }

    const conversation = await prisma.supportConversation.findFirst({
      where: { id: conversationId, channel: ADVISOR_CHANNEL },
      select: {
        id: true,
        userId: true,
        assignedAdminId: true,
        assignedAdminAt: true,
        user: { select: { membershipLevel: true } },
      },
    });
    if (!conversation) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "会话不存在" } },
        { status: 404 }
      );
    }
    if (!hasAdvisorHumanAccess(conversation.user.membershipLevel)) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "ADVISOR_HUMAN_MEMBER_REQUIRED",
            message: "人工专属护肤顾问为钻石卡权益；请让用户继续使用 AI 顾问",
          },
        },
        { status: 403 }
      );
    }
    if (
      conversation.assignedAdminId &&
      conversation.assignedAdminId !== admin.id &&
      admin.role !== "owner" &&
      !isSupportClaimStale(conversation.assignedAdminAt)
    ) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "SUPPORT_STATE_CONFLICT", message: "会话正由其他客服接待，请刷新后重试" },
        },
        { status: 409 }
      );
    }

    const result = await uploadSupportChatImage(file, conversation.userId);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: { code: result.code, message: result.message } },
        { status: result.status }
      );
    }

    let attachment;
    try {
      attachment = await withSupportChatUserLock(conversation.userId, async (tx) => {
        await assertSupportChatImageUploadAllowedTx(tx, {
          userId: conversation.userId,
          uploaderAdminId: admin.id,
        });
        return tx.supportChatAttachment.create({
          data: {
            userId: conversation.userId,
            uploadedByAdminId: admin.id,
            objectKey: result.objectKey,
            contentType: result.contentType,
            sizeBytes: result.sizeBytes,
            width: result.width,
            height: result.height,
            status: "PENDING",
          },
          select: { id: true, width: true, height: true },
        });
      });
    } catch (error) {
      const deleted = await deleteSupportChatImageObject(result.objectKey);
      if (!deleted) {
        await enqueueSupportMediaDeletionStandalone([result.objectKey]);
      }
      if (error instanceof SupportChatLimitError) {
        return NextResponse.json(
          { success: false, error: { code: error.code, message: error.message } },
          { status: 429 }
        );
      }
      throw error;
    }

    return NextResponse.json({
      success: true,
      data: { attachment },
    });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    apiConsole.error("[AdminCustomerService] 图片上传失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "图片上传失败，请稍后重试" } },
      { status: 500 }
    );
  }
}
