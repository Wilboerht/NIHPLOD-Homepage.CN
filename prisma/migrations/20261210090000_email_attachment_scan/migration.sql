-- 附件病毒扫描状态：SKIPPED | CLEAN | INFECTED | ERROR
ALTER TABLE "EmailAttachment"
    ADD COLUMN "scanStatus" TEXT NOT NULL DEFAULT 'SKIPPED',
    ADD COLUMN "scanSignature" TEXT,
    ADD COLUMN "scannedAt" TIMESTAMP(3);
