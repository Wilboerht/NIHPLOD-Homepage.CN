import { NextRequest, NextResponse } from "next/server";
import { verifyAuth, checkAdminRateLimit } from "@/lib/auth";
import { hasAdminPermission } from "@/lib/admin-permissions";
import { validateCSRFToken, csrfForbiddenResponse } from "@/lib/csrf";
import { requireAdminStepUp } from "@/lib/admin-totp";
import { validateCUID, invalidIdResponse } from "@/lib/validation";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { createAuditLog, createAuditLogStrict } from "@/lib/audit";
import { adminAuditContext } from "@/lib/audit-context";
import { isValidEmailAddress, normalizeEmailAddress, splitEmailList } from "@/lib/email/address";
import { sanitizeEmailComposeHtml } from "@/lib/html-sanitize";
import { sendEmailMessage, type OutgoingAttachment } from "@/lib/email/smtp-send";
import {
  cancelQueuedEmailSendJob,
  enqueueEmailSendJob,
  notifyEmailSendIncident,
  processEmailSendJobs,
} from "@/lib/email/send-queue";
import { canAccessEmailAccount } from "@/lib/email/access";
import { scanOutgoingAttachments } from "@/lib/email/antivirus";
import { BODY_LIMITS } from "@/lib/body-limits";
import { isBodyTooLargeError, payloadTooLargeResponse, readFormDataBody } from "@/lib/request-body";
import { sanitizeEmailAttachmentFilename } from "@/lib/email/attachments";
import { consumeEmailDraft } from "@/lib/email/drafts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE_HEADERS = { "Cache-Control": "no-store, private" } as const;
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_SUBJECT_LENGTH = 500;
const MAX_BODY_LENGTH = 200_000;

function jsonError(code: string, message: string, status = 400) {
  return NextResponse.json(
    { success: false, error: { code, message } },
    { status, headers: NO_STORE_HEADERS }
  );
}

function validateRecipients(list: string[]): string | null {
  if (list.length === 0) return null;
  if (list.length > 50) return "收件人数量过多";
  for (const address of list) {
    if (!isValidEmailAddress(address)) return `邮箱地址格式不正确：${address}`;
  }
  return null;
}

export async function POST(request: NextRequest) {
  let accountId = "";
  let subject = "";
  let success = false;
  let admin: Awaited<ReturnType<typeof verifyAuth>> = null;

  try {
    admin = await verifyAuth(request);
    if (!admin) return jsonError("UNAUTHORIZED", "未授权", 401);
    if (!hasAdminPermission(admin, "email:write"))
      return jsonError("FORBIDDEN", "权限不足：邮件发送", 403);
    if (!validateCSRFToken(request)) return csrfForbiddenResponse();
    const limited = await checkAdminRateLimit(request, "email:send", admin.id);
    if (limited) return limited;
    const stepUp = await requireAdminStepUp(request, admin);
    if (stepUp) return stepUp;

    let formData: FormData;
    try {
      formData = await readFormDataBody(request, BODY_LIMITS.emailSend);
    } catch (error) {
      if (isBodyTooLargeError(error)) return payloadTooLargeResponse(error.limit);
      return jsonError("INVALID_FORM", "请求格式错误");
    }

    accountId = String(formData.get("accountId") ?? "").trim();
    if (!accountId || !validateCUID(accountId)) return invalidIdResponse();

    const to = splitEmailList(String(formData.get("to") ?? ""));
    const cc = splitEmailList(String(formData.get("cc") ?? ""));
    const bcc = splitEmailList(String(formData.get("bcc") ?? ""));
    const invalid = validateRecipients(to) ?? validateRecipients(cc) ?? validateRecipients(bcc);
    if (invalid) return jsonError("INVALID_RECIPIENTS", invalid);
    if (to.length + cc.length + bcc.length === 0)
      return jsonError("INVALID_RECIPIENTS", "请填写收件人");

    subject = String(formData.get("subject") ?? "").trim();
    if (!subject) return jsonError("INVALID_SUBJECT", "请填写邮件主题");
    if (/[\r\n]/.test(subject)) return jsonError("INVALID_SUBJECT", "邮件主题不能包含换行");
    if (subject.length > MAX_SUBJECT_LENGTH) return jsonError("INVALID_SUBJECT", "邮件主题过长");

    const text = String(formData.get("text") ?? "").trim();
    const rawHtml = String(formData.get("html") ?? "").trim();
    const html = rawHtml ? sanitizeEmailComposeHtml(rawHtml) : null;
    if (!text && !html) return jsonError("INVALID_BODY", "请填写邮件内容");
    if (text.length > MAX_BODY_LENGTH || (html?.length ?? 0) > MAX_BODY_LENGTH) {
      return jsonError("INVALID_BODY", "邮件内容过长");
    }

    const addSignature = ["1", "true", "on"].includes(
      String(formData.get("addSignature") ?? "").toLowerCase()
    );
    const inReplyToId = String(formData.get("inReplyToId") ?? "").trim() || null;
    if (inReplyToId && !validateCUID(inReplyToId)) return invalidIdResponse();
    const draftId = String(formData.get("draftId") ?? "").trim() || null;
    if (draftId && !validateCUID(draftId)) return invalidIdResponse();

    const files = formData
      .getAll("attachments")
      .filter((entry): entry is File => entry instanceof File);
    if (files.length > MAX_ATTACHMENTS) return jsonError("TOO_MANY_ATTACHMENTS", "附件数量过多");
    let totalBytes = 0;
    const attachments: OutgoingAttachment[] = [];
    for (const file of files) {
      if (file.size === 0) continue;
      if (file.size > MAX_ATTACHMENT_BYTES)
        return jsonError("ATTACHMENT_TOO_LARGE", "单个附件不能超过 10MB");
      totalBytes += file.size;
      if (totalBytes > MAX_TOTAL_ATTACHMENT_BYTES)
        return jsonError("ATTACHMENTS_TOO_LARGE", "附件总大小不能超过 25MB");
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
        return jsonError(
          infected ? "ATTACHMENT_INFECTED" : "ATTACHMENT_SCAN_BLOCKED",
          infected
            ? `附件 ${scan.filename} 检测到病毒${scan.result.signature ? `：${scan.result.signature}` : ""}`
            : `附件 ${scan.filename} 扫描失败，已按策略阻断发送`,
          422
        );
      }
    }

    const account = await prisma.emailAccount.findUnique({ where: { id: accountId } });
    if (!account || !account.isEnabled)
      return jsonError("EMAIL_ACCOUNT_UNAVAILABLE", "发件邮箱不可用", 404);
    if (!canAccessEmailAccount(admin.role, account.allowedRoles))
      return jsonError("FORBIDDEN", "无权使用该发件邮箱", 403);

    if (attachments.length > 0) {
      const { jobId } = await enqueueEmailSendJob({
        accountId: account.id,
        accountAddress: account.address,
        adminId: admin.id,
        adminEmail: admin.email,
        adminName: admin.name,
        to,
        cc,
        bcc,
        subject,
        text,
        html,
        addSignature,
        inReplyToId,
        attachments,
      });
      try {
        await createAuditLogStrict({
          action: "email_send",
          targetType: "email_message",
          targetId: jobId,
          targetLabel: subject.slice(0, 200),
          detail: {
            queued: true,
            jobId,
            account: normalizeEmailAddress(account.address),
            to: to.length,
            cc: cc.length,
            bcc: bcc.length,
            attachments: attachments.length,
          },
          ...adminAuditContext(admin, request),
        });
      } catch (error) {
        apiConsole.error("[AdminEmail] 队列发送审计写入失败:", error);
        await cancelQueuedEmailSendJob(jobId).catch(() => undefined);
        return jsonError("AUDIT_UNAVAILABLE", "审计服务不可用，请稍后重试", 503);
      }
      if (draftId) {
        await consumeEmailDraft(draftId, admin).catch((error) => {
          apiConsole.warn("[AdminEmail] 邮箱草稿清理失败:", error);
        });
      }
      success = true;
      void processEmailSendJobs(1).catch((error) => {
        apiConsole.error("[AdminEmail] 队列发送任务立即处理失败:", error);
      });
      return NextResponse.json(
        {
          success: true,
          data: {
            queued: true,
            jobId,
            message: "邮件已加入发送队列，完成后会出现在已发送",
          },
        },
        { status: 202, headers: NO_STORE_HEADERS }
      );
    }

    const result = await sendEmailMessage({
      account: {
        id: account.id,
        address: account.address,
        displayName: account.displayName,
        username: account.username,
        passwordEnc: account.passwordEnc,
        imapHost: account.imapHost,
        imapPort: account.imapPort,
        imapSecure: account.imapSecure,
        smtpHost: account.smtpHost,
        smtpPort: account.smtpPort,
        smtpSecure: account.smtpSecure,
      },
      to,
      cc,
      bcc,
      subject,
      text,
      html,
      addSignature,
      inReplyToId,
      attachments,
    });

    success = true;
    let auditWarning: string | null = null;
    let deliveryWarning: string | null = null;
    const directRejected = result.rejectedRecipients ?? [];
    const directUnpersisted = result.persisted === false;
    if (directRejected.length > 0 || directUnpersisted) {
      deliveryWarning = directUnpersisted
        ? "SMTP 已接收邮件，但本地已发送记录写入失败，请联系管理员核查"
        : `部分收件人被 SMTP 拒绝：${directRejected.join(", ")}`;
      await notifyEmailSendIncident({
        jobId: `direct:${result.internetMessageId ?? result.messageId ?? Date.now()}`,
        account: account.address,
        subject,
        kind: directUnpersisted ? "unpersisted" : "partial",
        error: deliveryWarning,
      }).catch((alertError) => {
        apiConsole.warn("[AdminEmail] 直接发送异常告警失败:", alertError);
      });
    }
    try {
      await createAuditLogStrict({
        action: "email_send",
        targetType: "email_message",
        targetId: result.messageId || inReplyToId || "email-sent",
        targetLabel: subject.slice(0, 200),
        detail: {
          account: normalizeEmailAddress(account.address),
          to: to.length,
          cc: cc.length,
          bcc: bcc.length,
          attachments: attachments.length,
          persisted: result.persisted !== false,
          ...(result.rejectedRecipients && result.rejectedRecipients.length > 0
            ? { rejectedRecipients: result.rejectedRecipients }
            : {}),
        },
        ...adminAuditContext(admin, request),
      });
    } catch (auditError) {
      // 邮件已被 SMTP 接受，不能再返回失败诱导管理员重试导致重复发信
      apiConsole.error("[AdminEmail] 邮件已发送但审计写入失败:", auditError);
      auditWarning = "邮件已发送，但审计日志写入失败，请联系管理员核查";
      await createAuditLog({
        action: "email_send",
        targetType: "email_message",
        targetId: result.messageId || inReplyToId || "email-sent",
        targetLabel: subject.slice(0, 200),
        outcome: "SUCCESS",
        detail: {
          account: normalizeEmailAddress(account.address),
          to: to.length,
          cc: cc.length,
          bcc: bcc.length,
          attachments: attachments.length,
          persisted: result.persisted !== false,
          auditFallback: true,
        },
        ...adminAuditContext(admin, request),
      }).catch(() => undefined);
    }

    if (draftId) {
      await consumeEmailDraft(draftId, admin).catch((error) => {
        apiConsole.warn("[AdminEmail] 邮箱草稿清理失败:", error);
      });
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          queued: false,
          messageId: result.messageId || null,
          internetMessageId: result.internetMessageId,
          ...([auditWarning, deliveryWarning].filter(Boolean).length > 0
            ? { warning: [auditWarning, deliveryWarning].filter(Boolean).join("；") }
            : {}),
          ...(directRejected.length > 0 ? { rejectedRecipients: directRejected } : {}),
        },
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    apiConsole.error("[AdminEmail] 发送邮件失败:", error);
    if (admin) {
      await createAuditLogStrict({
        action: "email_send",
        targetType: "email_message",
        targetLabel: subject.slice(0, 200),
        outcome: "FAILURE",
        detail: {
          accountId,
          to: 0,
          reason: (error instanceof Error ? error.message : String(error)).slice(0, 200),
        },
        ...adminAuditContext(admin, request),
      }).catch(() => undefined);
    }
    if (success) {
      return jsonError("INTERNAL_ERROR", "邮件已发送，但返回结果处理失败", 500);
    }
    return jsonError("EMAIL_SEND_FAILED", "邮件发送失败，请稍后重试或联系管理员", 502);
  }
}
