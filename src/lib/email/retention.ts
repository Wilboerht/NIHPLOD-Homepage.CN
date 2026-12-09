import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { deleteEmailAttachmentObject } from "@/lib/email/attachments";

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

export async function cleanupEmailData(): Promise<{
  messages: number;
  attachments: number;
  files: number;
}> {
  const days = envInt("EMAIL_RETENTION_DAYS", 365);
  if (days <= 0) return { messages: 0, attachments: 0, files: 0 };

  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const attachments = await prisma.emailAttachment.findMany({
    where: { message: { receivedAt: { lt: cutoff } } },
    select: { id: true, storageKey: true },
  });

  let files = 0;
  for (const attachment of attachments) {
    try {
      if (await deleteEmailAttachmentObject(attachment.storageKey)) files += 1;
    } catch (error) {
      apiConsole.warn("[EmailRetention] 附件删除失败:", error);
    }
  }

  const deleted = await prisma.emailMessage.deleteMany({
    where: { receivedAt: { lt: cutoff } },
  });

  return { messages: deleted.count, attachments: attachments.length, files };
}
