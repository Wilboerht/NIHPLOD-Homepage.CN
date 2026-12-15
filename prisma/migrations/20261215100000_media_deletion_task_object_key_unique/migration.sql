-- Deduplicate existing media deletion tasks before enforcing one task per object key.
DELETE FROM "MediaDeletionTask" a
USING "MediaDeletionTask" b
WHERE a."objectKey" = b."objectKey"
  AND a."id" > b."id";

CREATE UNIQUE INDEX "MediaDeletionTask_objectKey_key" ON "MediaDeletionTask"("objectKey");

CREATE INDEX "EmailAttachment_scanStatus_createdAt_idx" ON "EmailAttachment"("scanStatus", "createdAt");
