import { prisma } from "@/lib/prisma";
import { apiConsole } from "@/lib/logger";
import { deleteEmailAttachmentObjectWithRetry } from "@/lib/email/attachments";
import { cleanupEmailSendJobs } from "@/lib/email/send-queue";
import { cleanupEmailDrafts } from "@/lib/email/drafts";

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? Math.floor(value) : fallback;
}

export async function cleanupEmailData(): Promise<{
  messages: number;
  attachments: number;
  files: number;
}> {
  await cleanupEmailSendJobs(envInt("EMAIL_SEND_JOB_RETENTION_DAYS", 30)).catch((error) => {
    apiConsole.warn("[EmailRetention] 发送队列清理失败:", error);
  });
  await cleanupEmailDrafts(envInt("EMAIL_DRAFT_RETENTION_DAYS", 180)).catch((error) => {
    apiConsole.warn("[EmailRetention] 草稿清理失败:", error);
  });

  const days = envInt("EMAIL_RETENTION_DAYS", 365);
  if (days <= 0) return { messages: 0, attachments: 0, files: 0 };

  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  let messagesDeleted = 0;
  let attachmentsDeleted = 0;
  let filesDeleted = 0;
  let processed = 0;

  // 逐封删除：附件私有对象全部删成功后才删数据库记录；
  // 失败保留记录，下一轮清理继续重试，避免数据库删除后留下无法追踪的孤儿文件。
  while (processed < 5000) {
    const messages = await prisma.emailMessage.findMany({
      where: { receivedAt: { lt: cutoff } },
      orderBy: { receivedAt: "asc" },
      take: 200,
      select: { id: true, attachments: { select: { storageKey: true } } },
    });
    if (messages.length === 0) break;

    let progressed = false;
    for (const message of messages) {
      let storageCleaned = true;
      for (const attachment of message.attachments) {
        const removed = await deleteEmailAttachmentObjectWithRetry(attachment.storageKey);
        if (removed) {
          attachmentsDeleted += 1;
          filesDeleted += 1;
        } else {
          storageCleaned = false;
        }
      }
      if (!storageCleaned) {
        apiConsole.warn(`[EmailRetention] 附件删除失败，保留邮件 ${message.id} 待重试`);
        continue;
      }
      try {
        await prisma.emailMessage.delete({ where: { id: message.id } });
        messagesDeleted += 1;
        progressed = true;
      } catch (error) {
        apiConsole.warn(`[EmailRetention] 邮件删除失败 ${message.id}:`, error);
      }
    }
    processed += messages.length;
    if (!progressed) break;
  }

  return { messages: messagesDeleted, attachments: attachmentsDeleted, files: filesDeleted };
}
