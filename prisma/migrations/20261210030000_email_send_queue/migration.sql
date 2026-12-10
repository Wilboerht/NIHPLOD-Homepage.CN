-- 异步发信队列：请求只负责校验与入队，附件邮件由 cron 后台发送
CREATE TABLE "EmailSendJob" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "adminId" TEXT,
    "adminEmail" TEXT,
    "adminName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "toAddresses" JSONB NOT NULL,
    "ccAddresses" JSONB,
    "bccAddresses" JSONB,
    "subject" TEXT NOT NULL,
    "textBody" TEXT,
    "htmlBody" TEXT,
    "addSignature" BOOLEAN NOT NULL DEFAULT true,
    "inReplyToId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "messageId" TEXT,
    "internetMessageId" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailSendJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmailSendJobAttachment" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "isDangerous" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailSendJobAttachment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EmailSendJob_status_nextAttemptAt_idx" ON "EmailSendJob"("status", "nextAttemptAt");
CREATE INDEX "EmailSendJob_createdAt_idx" ON "EmailSendJob"("createdAt");
CREATE INDEX "EmailSendJobAttachment_jobId_idx" ON "EmailSendJobAttachment"("jobId");

ALTER TABLE "EmailSendJob"
    ADD CONSTRAINT "EmailSendJob_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "EmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EmailSendJobAttachment"
    ADD CONSTRAINT "EmailSendJobAttachment_jobId_fkey"
    FOREIGN KEY ("jobId") REFERENCES "EmailSendJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
