-- 客服会话状态机版本与人工接待抢占时间。
ALTER TABLE "SupportConversation"
    ADD COLUMN "stateVersion" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "assignedAdminAt" TIMESTAMP(3);

-- 清理任务：channel + lastMessageAt。
CREATE INDEX "SupportConversation_channel_lastMessage_idx"
    ON "SupportConversation"("channel", "lastMessageAt" DESC);

-- 管理端会话列表排序。
CREATE INDEX "SupportConversation_channel_status_handoff_idx"
    ON "SupportConversation"("channel", "status", "handoffRequestedAt" DESC, "adminUnreadCount" DESC, "lastMessageAt" DESC);

-- AI 同意记录保留期清理。
CREATE INDEX "AdvisorAiConsent_updatedAt_idx"
    ON "AdvisorAiConsent"("updatedAt" DESC);

-- 图片防滥用日计数。
CREATE INDEX "SupportChatAttachment_user_uploader_created_idx"
    ON "SupportChatAttachment"("userId", "uploadedByAdminId", "createdAt");
