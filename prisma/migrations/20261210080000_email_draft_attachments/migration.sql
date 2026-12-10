-- 草稿附件：私有存储，草稿删除/替换时清理
CREATE TABLE "EmailDraftAttachment" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "isDangerous" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailDraftAttachment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "EmailDraftAttachment_draftId_idx" ON "EmailDraftAttachment"("draftId");

ALTER TABLE "EmailDraftAttachment"
    ADD CONSTRAINT "EmailDraftAttachment_draftId_fkey"
    FOREIGN KEY ("draftId") REFERENCES "EmailDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
