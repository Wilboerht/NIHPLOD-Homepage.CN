-- 发信草稿：按管理员/邮箱保存，发送成功后删除
CREATE TABLE "EmailDraft" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "adminId" TEXT,
    "toAddresses" JSONB NOT NULL,
    "ccAddresses" JSONB,
    "bccAddresses" JSONB,
    "subject" TEXT NOT NULL,
    "textBody" TEXT,
    "htmlBody" TEXT,
    "addSignature" BOOLEAN NOT NULL DEFAULT true,
    "inReplyToId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailDraft_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EmailDraft_accountId_updatedAt_idx" ON "EmailDraft"("accountId", "updatedAt" DESC);

ALTER TABLE "EmailDraft"
    ADD CONSTRAINT "EmailDraft_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "EmailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
