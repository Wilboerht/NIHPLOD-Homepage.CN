-- 新邮件通知恢复投递综合管理群，同时保留运营群
ALTER TABLE "EmailAccount" ALTER COLUMN "notifyTargets" SET DEFAULT ARRAY['main', 'ops']::TEXT[];

UPDATE "EmailAccount"
SET "notifyTargets" = ARRAY['main', 'ops']::TEXT[]
WHERE NOT ('main' = ANY("notifyTargets") AND 'ops' = ANY("notifyTargets"));
