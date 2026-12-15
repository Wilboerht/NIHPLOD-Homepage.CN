import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { decryptAccountPassword } from "@/lib/email/accounts";
import {
  readEmailAttachmentBuffer,
  sanitizeEmailAttachmentFilename,
  storeEmailAttachmentWithRetry,
} from "@/lib/email/attachments";
import { scanEmailAttachment } from "@/lib/email/antivirus";
import { formatMailError } from "@/lib/email/errors";
import { acquireCronLock, releaseCronLock } from "@/lib/cron-lock";

export interface EmailAttachmentRepairResult {
  checked: number;
  missing: number;
  repaired: number;
  failed: number;
}

const LOOKBACK_DAYS = envInt("EMAIL_ATTACHMENT_REPAIR_LOOKBACK_DAYS", 90);
const CHECK_LIMIT = envInt("EMAIL_ATTACHMENT_REPAIR_LIMIT", 50);
const REPAIR_FOLDERS = ["INBOX", "SENT", "JUNK", "TRASH"] as const;

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export async function repairMissingEmailAttachments(): Promise<EmailAttachmentRepairResult> {
  const lockName = "email-attachment-repair";
  const lockOwner = await acquireCronLock(lockName, 10 * 60 * 1000);
  if (!lockOwner) {
    apiConsole.info("[EmailRepair] 已有附件修复任务运行中，跳过本轮");
    return { checked: 0, missing: 0, repaired: 0, failed: 0 };
  }
  try {
    return await runRepair();
  } finally {
    await releaseCronLock(lockName, lockOwner);
  }
}

async function runRepair(): Promise<EmailAttachmentRepairResult> {
  const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const attachments = await prisma.emailAttachment.findMany({
    where: {
      createdAt: { gte: cutoff },
      message: {
        folder: { in: [...REPAIR_FOLDERS] },
        uid: { not: null },
        account: { isEnabled: true },
      },
    },
    orderBy: { createdAt: "desc" },
    take: CHECK_LIMIT,
    select: {
      id: true,
      filename: true,
      contentType: true,
      sizeBytes: true,
      storageKey: true,
      isDangerous: true,
      message: {
        select: {
          id: true,
          folder: true,
          uid: true,
          accountId: true,
          account: {
            select: {
              address: true,
              username: true,
              passwordEnc: true,
              imapHost: true,
              imapPort: true,
              imapSecure: true,
            },
          },
        },
      },
    },
  });

  const result: EmailAttachmentRepairResult = {
    checked: attachments.length,
    missing: 0,
    repaired: 0,
    failed: 0,
  };

  const missingByMessage = new Map<string, typeof attachments>();
  for (const attachment of attachments) {
    const content = await readEmailAttachmentBuffer(attachment.storageKey).catch(() => null);
    if (content) continue;
    result.missing += 1;
    const existing = missingByMessage.get(attachment.message.id) ?? [];
    existing.push(attachment);
    missingByMessage.set(attachment.message.id, existing);
  }

  for (const [messageId, missing] of missingByMessage) {
    const message = missing[0]?.message;
    if (!message?.uid) {
      result.failed += missing.length;
      continue;
    }

    let mailboxPath = message.folder === "INBOX" ? "INBOX" : null;
    if (!mailboxPath) {
      const state = await prisma.emailSyncState.findUnique({
        where: {
          accountId_folder: { accountId: message.accountId, folder: message.folder },
        },
        select: { imapPath: true },
      });
      mailboxPath = state?.imapPath ?? null;
    }
    if (!mailboxPath) {
      result.failed += missing.length;
      apiConsole.warn(`[EmailRepair] 邮件 ${messageId} 缺少 IMAP 文件夹路径`);
      continue;
    }

    let password: string;
    try {
      password = decryptAccountPassword({ passwordEnc: message.account.passwordEnc });
    } catch (error) {
      result.failed += missing.length;
      apiConsole.warn(`[EmailRepair] 邮件 ${messageId} 凭据解密失败:`, formatMailError(error));
      continue;
    }

    const client = new ImapFlow({
      host: message.account.imapHost,
      port: message.account.imapPort,
      secure: message.account.imapSecure,
      auth: {
        user: message.account.username,
        pass: password,
      },
      logger: false,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
    client.on("error", (error) => {
      apiConsole.warn("[EmailRepair] IMAP 连接错误:", formatMailError(error));
    });

    try {
      await client.connect();
      await client.mailboxOpen(mailboxPath);
      const fetched = await client.fetchOne(Number(message.uid), { source: true }, { uid: true });
      if (!fetched || !fetched.source) {
        result.failed += missing.length;
        continue;
      }
      const parsed = await simpleParser(fetched.source);
      const candidates = parsed.attachments.filter(
        (attachment) => attachment.content && attachment.content.length > 0
      );

      for (const attachment of missing) {
        const targetName = sanitizeEmailAttachmentFilename(attachment.filename);
        const sameName = candidates.filter(
          (item) => sanitizeEmailAttachmentFilename(item.filename) === targetName
        );
        const exactSize = sameName.filter(
          (item) => item.content?.length === attachment.sizeBytes
        );
        const sameTypeAndSize = candidates.filter(
          (item) =>
            item.contentType === attachment.contentType &&
            item.content?.length === attachment.sizeBytes
        );
        // 文件名优先；同名多个时按大小消歧；同名都不同再按类型+大小且必须唯一匹配。
        const candidate =
          exactSize.length === 1
            ? exactSize[0]
            : sameName.length === 1
              ? sameName[0]
              : sameTypeAndSize.length === 1
                ? sameTypeAndSize[0]
                : null;
        if (!candidate?.content) {
          result.failed += 1;
          continue;
        }

        try {
          const stored = await storeEmailAttachmentWithRetry({
            accountId: message.accountId,
            messageKey: messageId,
            filename: attachment.filename,
            contentType: attachment.contentType,
            buffer: candidate.content,
          });
          const scan = await scanEmailAttachment(candidate.content);
          await prisma.emailAttachment.update({
            where: { id: attachment.id },
            data: {
              storageKey: stored.storageKey,
              isDangerous: attachment.isDangerous || scan.status === "INFECTED",
              scanStatus: scan.status,
              scanSignature: scan.signature ?? null,
              scannedAt: scan.status === "SKIPPED" ? null : new Date(),
            },
          });
          result.repaired += 1;
        } catch (error) {
          result.failed += 1;
          apiConsole.warn(
            `[EmailRepair] 附件 ${attachment.filename} 修复失败:`,
            formatMailError(error)
          );
        }
      }
    } catch (error) {
      result.failed += missing.length;
      apiConsole.warn(`[EmailRepair] 邮件 ${messageId} 拉取失败:`, formatMailError(error));
    } finally {
      try {
        client.close();
      } catch {}
    }
  }

  if (result.repaired > 0 || result.failed > 0) {
    apiConsole.info(
      `[EmailRepair] 检查 ${result.checked}，缺失 ${result.missing}，修复 ${result.repaired}，失败 ${result.failed}`
    );
  }
  return result;
}
