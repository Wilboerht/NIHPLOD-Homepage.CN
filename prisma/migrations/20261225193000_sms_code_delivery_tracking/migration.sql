ALTER TABLE "SmsCode"
ADD COLUMN "provider" TEXT,
ADD COLUMN "providerMessageId" TEXT,
ADD COLUMN "sentAt" TIMESTAMP(3),
ADD COLUMN "deliveryStatus" TEXT,
ADD COLUMN "deliveryError" TEXT,
ADD COLUMN "deliveredAt" TIMESTAMP(3),
ADD COLUMN "statusCheckedAt" TIMESTAMP(3);

CREATE INDEX "SmsCode_deliveryStatus_statusCheckedAt_idx"
ON "SmsCode" ("deliveryStatus", "statusCheckedAt");
