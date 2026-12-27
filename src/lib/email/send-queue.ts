import { randomUUID } from "crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { createAuditLog } from "@/lib/audit";
import { notifyWithCooldownAsync } from "@/lib/alert-notify";
import { escapeWecomInline } from "@/lib/wecom";
import { maskAuditText } from "@/lib/audit-sanitize";
import { normalizeEmailAddress } from "@/lib/email/address";
import {
  deleteEmailAttachmentObjectWithRetry,
  isDangerousEmailAttachment,
  readEmailAttachmentBuffer,
  sanitizeEmailAttachmentFilename,
  storeEmailAttachmentWithRetry,
} from "@/lib/email/attachments";
import {
  createEmailMessageId,
  sendEmailMessage,
  repairSentEmailPersistence,
  type OutgoingAttachment,
  type SendEmailResult,
} from "@/lib/email/smtp-send";

export type EmailSendJobStatus =
  "PENDING" | "PROCESSING" | "SENT" | "PARTIAL" | "SENT_UNPERSISTED" | "FAILED";

export interface EmailSendJobResult {
  jobId: string;
  status: EmailSendJobStatus;
  result?: SendEmailResult;
  error?: string;
}

const MAX_ATTEMPTS = 3;
const PROCESSING_STALE_MS = 15 * 60 * 1000;
const RETRY_BASE_MS = 60 * 1000;
const RETRY_MAX_MS = 10 * 60 * 1000;

class PermanentEmailSendError extends Error {}

function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

function toStringArray(value: Prisma.JsonValue | null): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000);
}

async function cleanupJobAttachments(
  jobId: string,
  attachments: { storageKey: string }[]
): Promise<boolean> {
  let cleaned = true;
  for (const attachment of attachments) {
    try {
      if (!(await deleteEmailAttachmentObjectWithRetry(attachment.storageKey))) {
        cleaned = false;
        apiConsole.warn("[EmailQueue] 队列附件删除失败:", attachment.storageKey);
      }
    } catch (error) {
      cleaned = false;
      apiConsole.warn("[EmailQueue] 队列附件删除异常:", error);
    }
  }
  if (!cleaned) return false;
  await prisma.emailSendJobAttachment.deleteMany({ where: { jobId } }).catch(() => undefined);
  return true;
}

export async function enqueueEmailSendJob(input: {
  accountId: string;
  accountAddress: string;
  adminId?: string | null;
  adminEmail?: string | null;
  adminName?: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string | null;
  addSignature: boolean;
  inReplyToId: string | null;
  attachments: OutgoingAttachment[];
}): Promise<{ jobId: string }> {
  const messageKey = `send-${randomUUID()}`;
  const stored: {
    filename: string;
    contentType: string;
    sizeBytes: number;
    storageKey: string;
    isDangerous: boolean;
  }[] = [];

  try {
    for (const attachment of input.attachments) {
      const filename = sanitizeEmailAttachmentFilename(attachment.filename);
      const contentType = attachment.contentType || "application/octet-stream";
      const { storageKey } = await storeEmailAttachmentWithRetry({
        accountId: input.accountId,
        messageKey,
        filename,
        contentType,
        buffer: attachment.content,
      });
      stored.push({
        filename,
        contentType,
        sizeBytes: attachment.content.length,
        storageKey,
        isDangerous: isDangerousEmailAttachment(filename, contentType),
      });
    }

    const job = await prisma.emailSendJob.create({
      data: {
        accountId: input.accountId,
        adminId: input.adminId ?? null,
        adminEmail: input.adminEmail ?? null,
        adminName: input.adminName ?? null,
        status: "PENDING",
        maxAttempts: MAX_ATTEMPTS,
        toAddresses: input.to,
        ccAddresses: input.cc.length > 0 ? input.cc : undefined,
        bccAddresses: input.bcc.length > 0 ? input.bcc : undefined,
        originalToAddresses: input.to,
        originalCcAddresses: input.cc.length > 0 ? input.cc : undefined,
        originalBccAddresses: input.bcc.length > 0 ? input.bcc : undefined,
        subject: input.subject,
        textBody: input.text || null,
        htmlBody: input.html,
        addSignature: input.addSignature,
        inReplyToId: input.inReplyToId,
        internetMessageId: createEmailMessageId(input.accountAddress),
        attachments: {
          create: stored.map((attachment) => ({
            filename: attachment.filename,
            contentType: attachment.contentType,
            sizeBytes: attachment.sizeBytes,
            storageKey: attachment.storageKey,
            isDangerous: attachment.isDangerous,
          })),
        },
      },
      select: { id: true },
    });

    return { jobId: job.id };
  } catch (error) {
    for (const attachment of stored) {
      await deleteEmailAttachmentObjectWithRetry(attachment.storageKey).catch(() => undefined);
    }
    throw error;
  }
}

async function recoverStaleJobs(): Promise<number> {
  const staleBefore = new Date(Date.now() - PROCESSING_STALE_MS);
  const recovered = await prisma.emailSendJob.updateMany({
    where: { status: "PROCESSING", startedAt: { lt: staleBefore } },
    data: { status: "PENDING", nextAttemptAt: new Date(), startedAt: null },
  });
  return recovered.count;
}

export async function notifyEmailSendIncident(params: {
  jobId: string;
  account: string;
  subject: string;
  kind: "partial" | "failed" | "unpersisted";
  error: string;
}): Promise<void> {
  const title =
    params.kind === "partial"
      ? "邮件仅部分送达"
      : params.kind === "unpersisted"
        ? "邮件已发送但本地留档失败"
        : "邮件发送最终失败";
  await notifyWithCooldownAsync({
    eventKey: "email.send_failed",
    ruleKey: `email-send:${params.jobId}:${params.kind}`,
    count: 1,
    cooldownMs: 6 * 60 * 60 * 1000,
    type: "admin",
    title,
    lines: [
      `- 任务：${params.jobId}`,
      `- 发件邮箱：${escapeWecomInline(maskAuditText(params.account))}`,
      `- 主题：${escapeWecomInline(maskAuditText(params.subject.slice(0, 200)))}`,
      `- 原因：${escapeWecomInline(maskAuditText(params.error.slice(0, 500)))}`,
      params.kind === "partial"
        ? "- 请前往邮件发送队列，仅向被拒绝收件人补发"
        : "- 请前往邮件发送队列核查，不要直接重发已接收邮件",
    ],
  }).catch((error) => apiConsole.warn("[EmailQueue] 发送异常告警失败:", error));
}

export async function processEmailSendJobs(limit = 3): Promise<EmailSendJobResult[]> {
  const recovered = await recoverStaleJobs();
  if (recovered > 0) {
    apiConsole.warn(`[EmailQueue] 恢复 ${recovered} 个超时发送任务`);
  }

  const candidates = await prisma.emailSendJob.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: new Date() } },
    orderBy: [{ nextAttemptAt: "asc" }, { createdAt: "asc" }],
    take: Math.max(1, Math.min(limit, 10)),
    select: { id: true },
  });

  const results: EmailSendJobResult[] = [];
  for (const candidate of candidates) {
    const leaseStartedAt = new Date();
    const claimed = await prisma.emailSendJob.updateMany({
      where: { id: candidate.id, status: "PENDING", nextAttemptAt: { lte: new Date() } },
      data: { status: "PROCESSING", startedAt: leaseStartedAt, attempts: { increment: 1 } },
    });
    if (claimed.count === 0) continue;

    const job = await prisma.emailSendJob.findUnique({
      where: { id: candidate.id },
      include: { attachments: true, account: true },
    });
    if (!job) continue;

    // 所有终态/重试更新都必须带本次租约（status+startedAt）CAS：
    // 若任务已被 recoverStaleJobs 回收并由另一 worker 接管，旧 worker 不得覆盖新状态。
    const leaseWhere = { id: job.id, status: "PROCESSING", startedAt: leaseStartedAt };
    const completeWithLease = async (
      data: Prisma.EmailSendJobUpdateManyMutationInput
    ): Promise<boolean> => {
      try {
        await prisma.emailSendJob.update({ where: leaseWhere as never, data: data as never });
        return true;
      } catch (updateError) {
        if (
          updateError instanceof Prisma.PrismaClientKnownRequestError &&
          updateError.code === "P2025"
        ) {
          apiConsole.warn("[EmailQueue] 发送租约已失效，跳过旧 worker 状态写入:", job.id);
          return false;
        }
        throw updateError;
      }
    };

    try {
      if (!job.account.isEnabled) {
        throw new PermanentEmailSendError("发件邮箱已停用");
      }

      const attachments: OutgoingAttachment[] = [];
      for (const attachment of job.attachments) {
        const content = await readEmailAttachmentBuffer(attachment.storageKey);
        if (!content) throw new Error(`附件读取失败：${attachment.filename}`);
        attachments.push({
          filename: attachment.filename,
          contentType: attachment.contentType,
          content,
        });
      }

      const result = await sendEmailMessage({
        account: {
          id: job.account.id,
          address: job.account.address,
          displayName: job.account.displayName,
          username: job.account.username,
          passwordEnc: job.account.passwordEnc,
          imapHost: job.account.imapHost,
          imapPort: job.account.imapPort,
          imapSecure: job.account.imapSecure,
          smtpHost: job.account.smtpHost,
          smtpPort: job.account.smtpPort,
          smtpSecure: job.account.smtpSecure,
        },
        to: toStringArray(job.toAddresses),
        cc: toStringArray(job.ccAddresses),
        bcc: toStringArray(job.bccAddresses),
        subject: job.subject,
        text: job.textBody ?? "",
        html: job.htmlBody,
        addSignature: job.addSignature,
        inReplyToId: job.inReplyToId,
        internetMessageId: job.internetMessageId ?? undefined,
        attachments,
      });

      const rejectedRecipients = result.rejectedRecipients ?? [];
      const partiallySent = rejectedRecipients.length > 0;
      const unpersisted = result.persisted === false;
      const jobStatus = unpersisted ? "SENT_UNPERSISTED" : partiallySent ? "PARTIAL" : "SENT";
      const sendError =
        [
          unpersisted ? "SMTP 已接收邮件，但本地已发送记录写入失败" : null,
          partiallySent ? `部分收件人被 SMTP 拒绝：${rejectedRecipients.join(", ")}` : null,
        ]
          .filter(Boolean)
          .join("；")
          .slice(0, 2000) || null;
      const completed = await completeWithLease({
        status: jobStatus,
        messageId: result.messageId || null,
        internetMessageId: result.internetMessageId ?? job.internetMessageId,
        finishedAt: new Date(),
        lastError: sendError,
        rejectedRecipients: rejectedRecipients.length > 0 ? rejectedRecipients : Prisma.JsonNull,
      });
      if (!completed) continue;
      if (jobStatus !== "SENT") {
        await notifyEmailSendIncident({
          jobId: job.id,
          account: job.account.address,
          subject: job.subject,
          kind: unpersisted ? "unpersisted" : "partial",
          error: sendError!,
        });
      } else {
        await cleanupJobAttachments(job.id, job.attachments).catch((error) => {
          apiConsole.warn("[EmailQueue] 发送成功但附件清理失败，将由清理任务继续:", error);
        });
      }
      await createAuditLog({
        action: "email_send",
        targetType: "email_message",
        targetId: result.messageId || job.id,
        targetLabel: job.subject.slice(0, 200),
        outcome: jobStatus === "SENT" ? "SUCCESS" : "PARTIAL",
        detail: {
          queued: true,
          jobId: job.id,
          account: job.account.address,
          attachments: attachments.length,
          persisted: result.persisted !== false,
          ...(result.rejectedRecipients && result.rejectedRecipients.length > 0
            ? { rejectedRecipients: result.rejectedRecipients }
            : {}),
        },
        actorType: "ADMIN",
        actorEmail: job.adminEmail ?? undefined,
        actorName: job.adminName ?? undefined,
        adminId: job.adminId ?? undefined,
        source: "CRON",
      }).catch(() => undefined);

      apiConsole.info(
        `[EmailQueue] ${jobStatus === "SENT" ? "发送成功" : jobStatus === "PARTIAL" ? "部分送达" : "已发送但留档失败"}: ${job.id} ${job.subject.slice(0, 60)} (${attachments.length} 个附件)`
      );
      results.push({ jobId: job.id, status: jobStatus, result });
    } catch (error) {
      const message = errorMessage(error);
      const failedPermanently =
        error instanceof PermanentEmailSendError || job.attempts >= job.maxAttempts;

      if (failedPermanently) {
        const completed = await completeWithLease({
          status: "FAILED",
          lastError: message,
          finishedAt: new Date(),
        });
        if (!completed) continue;
        await createAuditLog({
          action: "email_send",
          targetType: "email_message",
          targetId: job.id,
          targetLabel: job.subject.slice(0, 200),
          outcome: "FAILURE",
          detail: {
            queued: true,
            jobId: job.id,
            account: job.account.address,
            reason: message,
          },
          actorType: "ADMIN",
          actorEmail: job.adminEmail ?? undefined,
          actorName: job.adminName ?? undefined,
          adminId: job.adminId ?? undefined,
          source: "CRON",
        }).catch(() => undefined);
        await notifyEmailSendIncident({
          jobId: job.id,
          account: job.account.address,
          subject: job.subject,
          kind: "failed",
          error: message,
        });
        apiConsole.warn(`[EmailQueue] 发送最终失败: ${job.id} ${message}`);
        results.push({ jobId: job.id, status: "FAILED", error: message });
      } else {
        const nextAttemptAt = new Date(Date.now() + retryDelayMs(job.attempts));
        const completed = await completeWithLease({
          status: "PENDING",
          lastError: message,
          nextAttemptAt,
        });
        if (!completed) continue;
        apiConsole.warn(
          `[EmailQueue] 发送失败，第 ${job.attempts}/${job.maxAttempts} 次，将在 ${nextAttemptAt.toISOString()} 重试: ${message}`
        );
        results.push({ jobId: job.id, status: "PENDING", error: message });
      }
    }
  }

  return results;
}

/** 审计写入失败时撤销尚未执行的队列任务，避免出现“无审计但会发送”的任务。 */
export async function cancelQueuedEmailSendJob(jobId: string): Promise<boolean> {
  const job = await prisma.emailSendJob.findUnique({
    where: { id: jobId },
    select: { status: true, attachments: { select: { storageKey: true } } },
  });
  if (!job || job.status !== "PENDING") return false;
  const deleted = await prisma.emailSendJob.deleteMany({
    where: { id: jobId, status: "PENDING" },
  });
  if (deleted.count === 0) return false;
  await cleanupJobAttachments(jobId, job.attachments).catch(() => undefined);
  return true;
}

export async function retryEmailSendJob(jobId: string): Promise<boolean> {
  const retried = await prisma.emailSendJob.updateMany({
    where: { id: jobId, status: "FAILED" },
    data: {
      status: "PENDING",
      attempts: 0,
      lastError: null,
      nextAttemptAt: new Date(),
      startedAt: null,
      finishedAt: null,
    },
  });
  return retried.count > 0;
}

export async function retryPartialEmailSendJob(jobId: string): Promise<boolean> {
  const job = await prisma.emailSendJob.findUnique({
    where: { id: jobId },
    select: {
      status: true,
      toAddresses: true,
      ccAddresses: true,
      bccAddresses: true,
      originalToAddresses: true,
      originalCcAddresses: true,
      originalBccAddresses: true,
      rejectedRecipients: true,
    },
  });
  if (!job || job.status !== "PARTIAL") return false;

  const rejected = new Set(
    toStringArray(job.rejectedRecipients).map((address) => normalizeEmailAddress(address))
  );
  if (rejected.size === 0) return false;
  const onlyRejected = (addresses: Prisma.JsonValue | null) =>
    toStringArray(addresses).filter((address) => rejected.has(normalizeEmailAddress(address)));
  const to = onlyRejected(job.toAddresses);
  const cc = onlyRejected(job.ccAddresses);
  const bcc = onlyRejected(job.bccAddresses);
  if (to.length + cc.length + bcc.length === 0) return false;

  const retried = await prisma.emailSendJob.updateMany({
    where: { id: jobId, status: "PARTIAL" },
    data: {
      status: "PENDING",
      attempts: 0,
      toAddresses: to,
      ccAddresses: cc,
      bccAddresses: bcc,
      originalToAddresses: (job.originalToAddresses ?? job.toAddresses) as Prisma.InputJsonValue,
      originalCcAddresses: (job.originalCcAddresses ??
        job.ccAddresses ??
        Prisma.JsonNull) as Prisma.InputJsonValue,
      originalBccAddresses: (job.originalBccAddresses ??
        job.bccAddresses ??
        Prisma.JsonNull) as Prisma.InputJsonValue,
      lastError: null,
      rejectedRecipients: Prisma.JsonNull,
      nextAttemptAt: new Date(),
      startedAt: null,
      finishedAt: null,
    },
  });
  return retried.count > 0;
}

export async function repairEmailSendJobPersistence(jobId: string): Promise<boolean> {
  const job = await prisma.emailSendJob.findUnique({
    where: { id: jobId },
    include: { attachments: true, account: true },
  });
  if (!job || job.status !== "SENT_UNPERSISTED" || !job.internetMessageId) return false;

  // 先 CAS 抢占修复权，避免并发“修复留档”都创建本地 EmailMessage 副本
  const claimed = await prisma.emailSendJob.updateMany({
    where: { id: jobId, status: "SENT_UNPERSISTED" },
    data: { status: "REPAIRING" },
  });
  if (claimed.count === 0) return false;
  const releaseRepairClaim = async () => {
    await prisma.emailSendJob
      .updateMany({
        where: { id: jobId, status: "REPAIRING" },
        data: { status: "SENT_UNPERSISTED" },
      })
      .catch(() => undefined);
  };

  try {
    const attachments: OutgoingAttachment[] = [];
    for (const attachment of job.attachments) {
      const content = await readEmailAttachmentBuffer(attachment.storageKey);
      if (!content) throw new Error(`附件读取失败：${attachment.filename}`);
      attachments.push({
        filename: attachment.filename,
        contentType: attachment.contentType,
        content,
      });
    }
    const result = await repairSentEmailPersistence(
      {
        account: {
          id: job.account.id,
          address: job.account.address,
          displayName: job.account.displayName,
          username: job.account.username,
          passwordEnc: job.account.passwordEnc,
          imapHost: job.account.imapHost,
          imapPort: job.account.imapPort,
          imapSecure: job.account.imapSecure,
          smtpHost: job.account.smtpHost,
          smtpPort: job.account.smtpPort,
          smtpSecure: job.account.smtpSecure,
        },
        to: toStringArray(job.toAddresses),
        cc: toStringArray(job.ccAddresses),
        bcc: toStringArray(job.bccAddresses),
        subject: job.subject,
        text: job.textBody ?? "",
        html: job.htmlBody,
        addSignature: job.addSignature,
        inReplyToId: job.inReplyToId,
        internetMessageId: job.internetMessageId,
        attachments,
      },
      job.internetMessageId
    );
    if (!result.persisted) {
      await releaseRepairClaim();
      return false;
    }

    const rejectedRecipients = toStringArray(job.rejectedRecipients);
    const status = rejectedRecipients.length > 0 ? "PARTIAL" : "SENT";
    const lastError =
      rejectedRecipients.length > 0
        ? `部分收件人被 SMTP 拒绝：${rejectedRecipients.join(", ")}`.slice(0, 2000)
        : null;
    const updated = await prisma.emailSendJob.updateMany({
      where: { id: jobId, status: "REPAIRING" },
      data: {
        status,
        messageId: result.messageId || null,
        lastError,
        finishedAt: new Date(),
      },
    });
    if (updated.count === 0) return false;
    if (status === "SENT") await cleanupJobAttachments(job.id, job.attachments);
    await createAuditLog({
      action: "email_send_persistence_repair",
      targetType: "email_message",
      targetId: result.messageId || job.id,
      targetLabel: job.subject.slice(0, 200),
      detail: { jobId: job.id, account: job.account.address, smtpResent: false },
      actorType: "ADMIN",
      actorEmail: job.adminEmail ?? undefined,
      actorName: job.adminName ?? undefined,
      adminId: job.adminId ?? undefined,
      source: "WEB",
    }).catch(() => undefined);
    return true;
  } catch (error) {
    await releaseRepairClaim();
    throw error;
  }
}

export async function cleanupEmailSendJobs(days = 30): Promise<number> {
  if (days <= 0) return 0;
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const jobs = await prisma.emailSendJob.findMany({
    where: {
      status: { in: ["SENT", "PARTIAL", "SENT_UNPERSISTED", "FAILED"] },
      createdAt: { lt: cutoff },
    },
    select: { id: true, attachments: { select: { storageKey: true } } },
    take: 500,
  });

  const removable: string[] = [];
  for (const job of jobs) {
    // 附件对象删除失败时保留任务，下一轮清理继续重试
    if (await cleanupJobAttachments(job.id, job.attachments)) removable.push(job.id);
  }
  if (removable.length === 0) return 0;
  const deleted = await prisma.emailSendJob.deleteMany({
    where: { id: { in: removable } },
  });
  return deleted.count;
}
