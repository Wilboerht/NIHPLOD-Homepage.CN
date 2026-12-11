-- AlterTable
ALTER TABLE "Article" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "publishedNotifiedAt" TIMESTAMP(3);

-- Backfill: 历史已发布文章视为已通知，避免定时任务重复推送
UPDATE "Article"
SET "publishedNotifiedAt" = "publishedAt"
WHERE "published" = true
  AND "publishedAt" IS NOT NULL
  AND "publishedAt" <= NOW()
  AND "publishedNotifiedAt" IS NULL;

-- CreateTable
CREATE TABLE "ArticleRevision" (
    "id" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "editorId" TEXT,
    "editorName" TEXT,
    "reason" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArticleRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArticleMediaAsset" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "derivedUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "filename" TEXT,
    "contentType" TEXT,
    "sizeBytes" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArticleMediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArticleMediaUsage" (
    "assetId" TEXT NOT NULL,
    "articleId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArticleMediaUsage_pkey" PRIMARY KEY ("assetId","articleId","kind")
);

-- CreateIndex
CREATE INDEX "ArticleRevision_articleId_createdAt_idx" ON "ArticleRevision"("articleId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "ArticleMediaAsset_url_key" ON "ArticleMediaAsset"("url");

-- CreateIndex
CREATE INDEX "ArticleMediaAsset_createdAt_idx" ON "ArticleMediaAsset"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "ArticleMediaUsage_articleId_idx" ON "ArticleMediaUsage"("articleId");

-- CreateIndex
CREATE INDEX "Article_deletedAt_updatedAt_idx" ON "Article"("deletedAt", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "Article_deletedAt_publishedAt_idx" ON "Article"("deletedAt", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "Article_publishedNotifiedAt_publishedAt_idx" ON "Article"("publishedNotifiedAt", "publishedAt");

-- CreateIndex
CREATE INDEX "ArticleCollection_order_createdAt_idx" ON "ArticleCollection"("order", "createdAt");

-- AddForeignKey
ALTER TABLE "ArticleRevision" ADD CONSTRAINT "ArticleRevision_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArticleMediaUsage" ADD CONSTRAINT "ArticleMediaUsage_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "ArticleMediaAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArticleMediaUsage" ADD CONSTRAINT "ArticleMediaUsage_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 管理端品牌动态搜索 trigram 索引（pg_trgm 不可用时跳过，由 db:indexes:apply 补建）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Article_title_trgm" ON "Article" USING gin ("title" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Article_slug_trgm" ON "Article" USING gin ("slug" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "Article_excerpt_trgm" ON "Article" USING gin ("excerpt" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "ArticleCollection_title_trgm" ON "ArticleCollection" USING gin ("title" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "ArticleCollection_slug_trgm" ON "ArticleCollection" USING gin ("slug" gin_trgm_ops)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS "ArticleCollection_subtitle_trgm" ON "ArticleCollection" USING gin ("subtitle" gin_trgm_ops)';
  ELSE
    RAISE WARNING 'pg_trgm 扩展不可用，跳过品牌动态 trigram 索引';
  END IF;
END $$;
