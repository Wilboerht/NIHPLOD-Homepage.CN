-- CreateTable
CREATE TABLE "SupportChatAttachment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "uploadedByAdminId" TEXT,
    "objectKey" TEXT NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT 'image/webp',
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "aiProcessed" BOOLEAN NOT NULL DEFAULT false,
    "aiProcessedAt" TIMESTAMP(3),
    "messageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportChatAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SupportChatAttachment_objectKey_key" ON "SupportChatAttachment"("objectKey");

-- CreateIndex
CREATE UNIQUE INDEX "SupportChatAttachment_messageId_key" ON "SupportChatAttachment"("messageId");

-- CreateIndex
CREATE INDEX "SupportChatAttachment_userId_createdAt_idx" ON "SupportChatAttachment"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "SupportChatAttachment_status_createdAt_idx" ON "SupportChatAttachment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "SupportChatAttachment_userId_aiProcessed_aiProcessedAt_idx" ON "SupportChatAttachment"("userId", "aiProcessed", "aiProcessedAt");

-- AddForeignKey
ALTER TABLE "SupportChatAttachment" ADD CONSTRAINT "SupportChatAttachment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportChatAttachment" ADD CONSTRAINT "SupportChatAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "SupportMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
