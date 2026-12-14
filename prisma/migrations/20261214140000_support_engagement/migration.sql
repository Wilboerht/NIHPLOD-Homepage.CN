-- 客服协作与满意度：标签、内部备注、快捷回复、CSAT

ALTER TABLE "SupportConversation"
    ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "lastClosedAt" TIMESTAMP(3),
    ADD COLUMN "lastClosedByAdminId" TEXT;

-- 历史已关闭会话回填最后关闭时间，便于 CSAT/KPI 从上线起统计
UPDATE "SupportConversation"
SET "lastClosedAt" = "closedAt"
WHERE "status" = 'CLOSED' AND "closedAt" IS NOT NULL AND "lastClosedAt" IS NULL;

CREATE TABLE "SupportNote" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "adminId" TEXT,
    "adminName" TEXT,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportNote_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SupportNote_conversationId_createdAt_idx"
    ON "SupportNote"("conversationId", "createdAt" DESC);

ALTER TABLE "SupportNote"
    ADD CONSTRAINT "SupportNote_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "SupportConversation"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SupportQuickReply" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportQuickReply_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SupportQuickReply_enabled_sortOrder_idx"
    ON "SupportQuickReply"("enabled", "sortOrder");

CREATE INDEX "SupportQuickReply_category_idx"
    ON "SupportQuickReply"("category");

INSERT INTO "SupportQuickReply" ("id", "title", "content", "sortOrder", "enabled", "createdAt", "updatedAt")
VALUES
    ('sqr_default_greeting', '问候', '您好，我是您的专属护肤顾问，请问有什么可以帮您？', 10, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ('sqr_default_wait', '稍等确认', '稍等，我帮您确认一下相关信息。', 20, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ('sqr_default_received', '已收到', '已收到您的信息，我们会尽快为您处理。', 30, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ('sqr_default_aftersales', '售后引导', '已为您记录售后需求，请提供订单号或相关凭证。', 40, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
    ('sqr_default_close', '结束语', '本次咨询先到这里，如后续还有问题可以随时留言，祝您生活愉快。', 50, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

CREATE TABLE "SupportCsat" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "supportAdminId" TEXT,
    "cycleKey" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportCsat_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SupportCsat_conversationId_cycleKey_key"
    ON "SupportCsat"("conversationId", "cycleKey");

CREATE INDEX "SupportCsat_createdAt_idx"
    ON "SupportCsat"("createdAt" DESC);

CREATE INDEX "SupportCsat_supportAdminId_createdAt_idx"
    ON "SupportCsat"("supportAdminId", "createdAt" DESC);

ALTER TABLE "SupportCsat"
    ADD CONSTRAINT "SupportCsat_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "SupportConversation"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
