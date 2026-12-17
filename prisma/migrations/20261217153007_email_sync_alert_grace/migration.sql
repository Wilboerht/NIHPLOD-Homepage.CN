-- 邮件同步告警增加连续失败与持续失败宽限。
ALTER TABLE "EmailAccount"
    ADD COLUMN "lastSyncErrorAt" TIMESTAMP(3),
    ADD COLUMN "syncFailureCount" INTEGER NOT NULL DEFAULT 0;

-- 存量异常以最近同步时间作为持续失败起点，无同步时间时从迁移时间开始。
UPDATE "EmailAccount"
SET "lastSyncErrorAt" = COALESCE("lastSyncAt", NOW()),
    "syncFailureCount" = 1
WHERE "lastSyncError" IS NOT NULL;
