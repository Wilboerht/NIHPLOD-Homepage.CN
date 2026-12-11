-- 护肤顾问 AI 产品开关：默认关闭，存量产品由 scripts/backfill-advisor-ai-enabled.ts
-- 按「已发布且测肤子站已上架」回填，避免迁移期间未审核产品直接进入 AI 上下文。
ALTER TABLE "Product" ADD COLUMN "advisorAiEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "Product_published_advisorAiEnabled_idx" ON "Product"("published", "advisorAiEnabled");
