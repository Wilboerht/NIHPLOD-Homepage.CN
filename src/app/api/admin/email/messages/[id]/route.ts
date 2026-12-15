import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { setEmailMessageFlags } from "@/lib/email/imap-sync";
import { canAccessEmailAccount } from "@/lib/email/access";
import { isEmailAttachmentBlocked } from "@/lib/email/antivirus";
import { hasRemoteImages } from "@/lib/email/html-images";
import { parseAdminJsonBody } from "@/lib/request-body";
import { auditEmailRead } from "@/lib/email/read-audit";
import { runAfterResponse } from "@/lib/alert-notify";

async function syncFlagsWithRetry(input: Parameters<typeof setEmailMessageFlags>[0]) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      if (await setEmailMessageFlags(input)) return;
    } catch {
      // 继续重试
    }
    if (attempt < 2) {
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  apiConsole.warn("[AdminEmail] 邮件状态回写 IMAP 多次失败，将由对账任务校准");
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;

const PatchSchema = z.object({
  isRead: z.boolean().optional(),
  isStarred: z.boolean().optional(),
});

function asAddressList(value: unknown): Array<{ name?: string | null; address?: string | null }> {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is { name?: string | null; address?: string | null } =>
    Boolean(entry && typeof entry === "object")
  );
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const message = await prisma.emailMessage.findUnique({
      where: { id },
      include: {
        account: { select: { address: true, displayName: true, allowedRoles: true } },
        attachments: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            filename: true,
            contentType: true,
            sizeBytes: true,
            contentId: true,
            isDangerous: true,
            scanStatus: true,
            scanSignature: true,
          },
        },
      },
    });
    if (!message) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "邮件不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    if (!canAccessEmailAccount(admin.role, message.account.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权查看该邮箱邮件" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    try {
      await auditEmailRead({
        admin,
        request,
        action: "email_message_view",
        targetId: message.id,
        targetLabel: message.subject?.slice(0, 200) || message.id,
        detail: {
          accountId: message.accountId,
          folder: message.folder,
          attachmentCount: message.attachments.length,
          hasRemoteImages: hasRemoteImages(message.htmlBody),
        },
      });
    } catch (error) {
      apiConsole.error("[AdminEmail] 邮件详情读取审计失败，拒绝返回正文:", error);
      return NextResponse.json(
        {
          success: false,
          error: { code: "AUDIT_UNAVAILABLE", message: "审计服务不可用，已拒绝查看邮件" },
        },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const remoteImagesAvailable = hasRemoteImages(message.htmlBody);

    const metadata = (message.metadata ?? {}) as {
      bounce?: unknown;
      skippedAttachments?: unknown;
    };
    const skippedAttachments = Array.isArray(metadata.skippedAttachments)
      ? metadata.skippedAttachments
          .filter((name): name is string => typeof name === "string")
          .slice(0, 20)
      : [];

    return NextResponse.json(
      {
        success: true,
        data: {
          message: {
            id: message.id,
            accountId: message.accountId,
            accountAddress: message.account.address,
            folder: message.folder,
            subject: message.subject,
            fromName: message.fromName,
            fromAddress: message.fromAddress,
            to: asAddressList(message.toAddresses),
            cc: asAddressList(message.ccAddresses),
            bcc: asAddressList(message.bccAddresses),
            replyTo: message.replyTo,
            receivedAt: message.receivedAt.toISOString(),
            isRead: message.isRead,
            isStarred: message.isStarred,
            isOutbound: message.isOutbound,
            isBounce: Boolean(metadata.bounce),
            skippedAttachments,
            inReplyTo: message.inReplyTo,
            hasRemoteImages: remoteImagesAvailable,
            textBody: message.textBody,
          },
          attachments: message.attachments.map((attachment) => ({
            id: attachment.id,
            filename: attachment.filename,
            contentType: attachment.contentType,
            sizeBytes: attachment.sizeBytes,
            isInline: Boolean(attachment.contentId),
            isDangerous: attachment.isDangerous,
            scanStatus: attachment.scanStatus,
            scanSignature: attachment.scanSignature,
            blocked: isEmailAttachmentBlocked(attachment.scanStatus),
          })),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 邮件详情查询失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
        { success: false, error: { code: "FORBIDDEN", message: "权限不足：邮件操作" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:write", admin.id);
    if (limited) return limited;

    const { id } = await params;
    if (!validateCUID(id)) return invalidIdResponse();

    const body = await parseAdminJsonBody<unknown>(request);
    if (!body.ok) return body.response;
    const parsed = PatchSchema.safeParse(body.data);
    if (
      !parsed.success ||
      (parsed.data.isRead === undefined && parsed.data.isStarred === undefined)
    ) {
      return NextResponse.json(
        { success: false, error: { code: "INVALID_PARAMS", message: "参数格式错误" } },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const existing = await prisma.emailMessage.findUnique({
      where: { id },
      include: { account: { select: { allowedRoles: true } } },
    });
    if (!existing) {
      return NextResponse.json(
        { success: false, error: { code: "NOT_FOUND", message: "邮件不存在" } },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }
    if (!canAccessEmailAccount(admin.role, existing.account.allowedRoles)) {
      return NextResponse.json(
        { success: false, error: { code: "FORBIDDEN", message: "无权操作该邮箱邮件" } },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    const updated = await prisma.emailMessage.update({
      where: { id },
      data: {
        ...(parsed.data.isRead !== undefined ? { isRead: parsed.data.isRead } : {}),
        ...(parsed.data.isStarred !== undefined ? { isStarred: parsed.data.isStarred } : {}),
      },
    });

    if (existing.uid) {
      // 已读/星标双向同步：本地立即生效，响应后带重试回写 IMAP；对账任务最终校准
      const flags = {
        accountId: existing.accountId,
        folder: existing.folder,
        uid: existing.uid,
        ...(parsed.data.isRead !== undefined ? { seen: parsed.data.isRead } : {}),
        ...(parsed.data.isStarred !== undefined ? { flagged: parsed.data.isStarred } : {}),
      };
      runAfterResponse(() => syncFlagsWithRetry(flags), "EmailFlagSync");
    }

    return NextResponse.json(
      {
        success: true,
        data: { isRead: updated.isRead, isStarred: updated.isStarred },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 更新邮件状态失败:", error);
    return NextResponse.json(
      { success: false, error: { code: "INTERNAL_ERROR", message: "服务器错误" } },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
