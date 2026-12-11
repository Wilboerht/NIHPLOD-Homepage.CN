-- 瀹㈡湇浼氳瘽鐘舵€佹満鐗堟湰涓庝汉宸ユ帴寰呮姠鍗犳椂闂淬€?ALTER TABLE "SupportConversation"
    ADD COLUMN "stateVersion" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "assignedAdminAt" TIMESTAMP(3);

-- 娓呯悊浠诲姟锛歝hannel + lastMessageAt銆?CREATE INDEX "SupportConversation_channel_lastMessage_idx"
    ON "SupportConversation"("channel", "lastMessageAt" DESC);

-- 绠＄悊绔細璇濆垪琛ㄦ帓搴忋€?CREATE INDEX "SupportConversation_channel_status_handoff_idx"
    ON "SupportConversation"("channel", "status", "handoffRequestedAt" DESC, "adminUnreadCount" DESC, "lastMessageAt" DESC);

-- AI 鍚屾剰璁板綍淇濈暀鏈熸竻鐞嗐€?CREATE INDEX "AdvisorAiConsent_updatedAt_idx"
    ON "AdvisorAiConsent"("updatedAt" DESC);

-- 鍥剧墖闃叉互鐢ㄦ棩璁℃暟銆?CREATE INDEX "SupportChatAttachment_user_uploader_created_idx"
    ON "SupportChatAttachment"("userId", "uploadedByAdminId", "createdAt");

