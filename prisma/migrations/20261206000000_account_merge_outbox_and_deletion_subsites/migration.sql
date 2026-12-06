-- Account deletion: track when all configured subsites have been purged.
ALTER TABLE "AccountDeletionRequest"
  ADD COLUMN IF NOT EXISTS "subsitesPurgedAt" TIMESTAMP(3);

-- Durable admin account-merge outbox. Main User merge commits first, then Skin
-- is merged idempotently; failures are retried by cron instead of losing state.
CREATE TABLE IF NOT EXISTS "AdminAccountMergeOperation" (
  "operationId" TEXT NOT NULL,
  "sourceUserId" TEXT NOT NULL,
  "targetUserId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'RUNNING',
  "result" JSONB,
  "lastError" TEXT,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "sourcePhone" TEXT,
  "targetPhone" TEXT,
  "mainCommittedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  "actorId" TEXT,
  "actorEmail" TEXT,
  "actorName" TEXT,
  "reason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "AdminAccountMergeOperation_pkey" PRIMARY KEY ("operationId")
);

CREATE INDEX IF NOT EXISTS "AdminAccountMergeOperation_status_updatedAt_idx"
  ON "AdminAccountMergeOperation"("status", "updatedAt");
CREATE INDEX IF NOT EXISTS "AdminAccountMergeOperation_sourceUserId_idx"
  ON "AdminAccountMergeOperation"("sourceUserId");
CREATE INDEX IF NOT EXISTS "AdminAccountMergeOperation_targetUserId_idx"
  ON "AdminAccountMergeOperation"("targetUserId");
