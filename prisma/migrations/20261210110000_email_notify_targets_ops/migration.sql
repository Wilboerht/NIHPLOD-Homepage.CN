-- 新邮件通知统一发送到运营群，不再进入综合管理群
ALTER TABLE "EmailAccount" ALTER COLUMN "notifyTargets" SET DEFAULT ARRAY['ops']::TEXT[];

UPDATE "EmailAccount"
SET "notifyTargets" = ARRAY['ops']::TEXT[]
WHERE 'main' = ANY("notifyTargets");
