-- 邮件同步对账：记录上次与服务端核对删除/已读/星标的时间
ALTER TABLE "EmailSyncState" ADD COLUMN "lastReconciledAt" TIMESTAMP(3);
