/**
 * 顾问会话图片上传（用户端）
 * POST /api/advisor/chat/upload - multipart/form-data，字段名 file
 *
 * 仅图片；上传后为 PENDING，发送消息时由 /api/advisor/chat/messages 绑定。
 * 存储/清理/额度逻辑见 src/lib/support-chat-media.ts。
 */
import { NextRequest, NextResponse } from "next/server";
import { withUserOrOAuthAuth } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { apiConsole } from "@/lib/logger";
import { BODY_LIMITS } from "@/lib/body-limits";
import { isBodyTooLargeError, payloadTooLargeResponse, readFormDataBody } from "@/lib/request-body";
import { advisorAuthOptions, hasAdvisorAccess, loadAdvisorMember } from "@/lib/advisor-support";
import {
  assertSupportChatImageUploadAllowedTx,
  countSupportChatImagesUploadedToday,
  getSupportChatImageQuota,
  SupportChatLimitError,
  supportChatImageAbuseDailyLimit,
  withSupportChatUserLock,
} from "@/lib/support-chat-quota";
import { deleteSupportChatImageObject, uploadSupportChatImage } from "@/lib/support-chat-media";
import { enqueueSupportMediaDeletionStandalone } from "@/lib/support-chat-cleanup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_MULTIPART_BYTES = BODY_LIMITS.imageUpload;

export const POST = withUserOrOAuthAuth(async (request: NextRequest, payload) => {
  const user = await loadAdvisorMember(payload.id);
  if (!user || user.status !== "ACTIVE") {
    return NextResponse.json(
      {
        success: false,
        error: { code: "ACCOUNT_UNAVAILABLE", message: "当前账号不可用，请联系客服" },
      },
      { status: 403 }
    );
  }
  if (!hasAdvisorAccess(user.membershipLevel)) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "ADVISOR_MEMBERSHIP_REQUIRED",
          message: "银卡及以上会员可使用专属护肤顾问",
        },
        data: { membershipLevel: user.membershipLevel },
      },
      { status: 403 }
    );
  }

  const uploadLimit = await rateLimit(`advisor-chat-image-upload:${user.id}`, "default", {
    maxRequests: 20,
    windowMs: 60 * 1000,
  });
  if (!uploadLimit.success) {
    return NextResponse.json(
      { success: false, error: { code: "RATE_LIMITED", message: "上传过于频繁，请稍后再试" } },
      { status: 429 }
    );
  }

  // 防滥用：人工图片不设产品日额度，但需要挡住批量上传/存储攻击。
  const uploadedToday = await countSupportChatImagesUploadedToday(user.id);
  if (uploadedToday >= supportChatImageAbuseDailyLimit()) {
    return NextResponse.json(
      {
        success: false,
        error: { code: "RATE_LIMITED", message: "今日图片发送次数过多，请明天再试" },
      },
      { status: 429 }
    );
  }

  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > MAX_MULTIPART_BYTES + 512 * 1024) {
    return NextResponse.json(
      { success: false, error: { code: "FILE_TOO_LARGE", message: "图片不能超过 5MB" } },
      { status: 413 }
    );
  }

  try {
    const formData = await readFormDataBody(request, MAX_MULTIPART_BYTES);
    const file = formData.get("file") as File | null;
    if (!file) {
      return NextResponse.json(
        { success: false, error: { code: "NO_FILE", message: "请选择要发送的图片" } },
        { status: 400 }
      );
    }

    const result = await uploadSupportChatImage(file, user.id);
    if (!result.ok) {
      return NextResponse.json(
        { success: false, error: { code: result.code, message: result.message } },
        { status: result.status }
      );
    }

    let attachment;
    try {
      attachment = await withSupportChatUserLock(user.id, async (tx) => {
        // 在用户级 advisory lock 内重新检查，避免并发上传突破日/总容量上限。
        await assertSupportChatImageUploadAllowedTx(tx, { userId: user.id });
        return tx.supportChatAttachment.create({
          data: {
            userId: user.id,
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
      data: {
        attachment,
        imageQuota: await getSupportChatImageQuota(user.id),
      },
    });
  } catch (error) {
    if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
    apiConsole.error("[AdvisorChatUpload] 图片上传失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "图片上传失败，请稍后重试" } },
      { status: 500 }
    );
  }
}, advisorAuthOptions());
