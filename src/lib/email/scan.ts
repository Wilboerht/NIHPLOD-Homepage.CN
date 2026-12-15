import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { readEmailAttachmentBuffer } from "@/lib/email/attachments";
import { isClamAvConfigured, scanEmailAttachment } from "@/lib/email/antivirus";

export interface EmailAttachmentScanResult {
  configured: boolean;
  checked: number;
  clean: number;
  infected: number;
  errors: number;
}

const LOOKBACK_DAYS = Math.max(
  1,
  Math.min(3650, Number(process.env.EMAIL_ATTACHMENT_SCAN_LOOKBACK_DAYS) || 90)
);
const RETRY_ERROR_AFTER_MS = 24 * 60 * 60 * 1000;
const SCAN_LIMIT = Math.max(
  1,
  Math.min(200, Number(process.env.EMAIL_ATTACHMENT_SCAN_LIMIT) || 30)
);

export async function scanPendingEmailAttachments(): Promise<EmailAttachmentScanResult> {
  const empty: EmailAttachmentScanResult = {
    configured: isClamAvConfigured(),
    checked: 0,
    clean: 0,
    infected: 0,
    errors: 0,
  };
  if (!empty.configured) return empty;

  const cutoff = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
  const errorCutoff = new Date(Date.now() - RETRY_ERROR_AFTER_MS);
  const attachments = await prisma.emailAttachment.findMany({
    where: {
      createdAt: { gte: cutoff },
      OR: [{ scanStatus: "SKIPPED" }, { scanStatus: "ERROR", scannedAt: { lt: errorCutoff } }],
    },
    orderBy: { createdAt: "desc" },
    take: SCAN_LIMIT,
    select: {
      id: true,
      storageKey: true,
      isDangerous: true,
    },
  });

  const result = { ...empty, checked: attachments.length };
  for (const attachment of attachments) {
    const buffer = await readEmailAttachmentBuffer(attachment.storageKey).catch(() => null);
    if (!buffer) {
      result.errors += 1;
      await prisma.emailAttachment
        .update({
          where: { id: attachment.id },
          data: {
            scanStatus: "ERROR",
            scanSignature: "附件对象缺失",
            scannedAt: new Date(),
          },
        })
        .catch(() => undefined);
      continue;
    }

    const scan = await scanEmailAttachment(buffer);
    if (scan.status === "CLEAN") result.clean += 1;
    else if (scan.status === "INFECTED") result.infected += 1;
    else if (scan.status === "ERROR") result.errors += 1;

    await prisma.emailAttachment
      .update({
        where: { id: attachment.id },
        data: {
          isDangerous: attachment.isDangerous || scan.status === "INFECTED",
          scanStatus: scan.status,
          scanSignature: scan.signature ?? scan.error ?? null,
          scannedAt: new Date(),
        },
      })
      .catch((error) => {
        apiConsole.warn("[EmailScan] 扫描状态写回失败:", error);
      });
  }

  if (result.checked > 0) {
    apiConsole.info(
      `[EmailScan] 扫描 ${result.checked}：干净 ${result.clean}，感染 ${result.infected}，失败 ${result.errors}`
    );
  }
  return result;
}
