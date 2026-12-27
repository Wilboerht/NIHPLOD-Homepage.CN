ALTER TABLE "EmailSendJob" ADD COLUMN "rejectedRecipients" JSONB;
ALTER TABLE "EmailSendJob" ADD COLUMN "originalToAddresses" JSONB;
ALTER TABLE "EmailSendJob" ADD COLUMN "originalCcAddresses" JSONB;
ALTER TABLE "EmailSendJob" ADD COLUMN "originalBccAddresses" JSONB;
