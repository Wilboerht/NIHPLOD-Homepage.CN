-- 邮件同步支持 Sent/Junk/Trash 及 IMAP 实际路径
ALTER TABLE "EmailSyncState" ADD COLUMN "imapPath" TEXT;
