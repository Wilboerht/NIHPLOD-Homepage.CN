-- CreateTable：多实例共享的短期凭证缓存（微信 access_token / JSAPI ticket）
CREATE TABLE "SharedCacheEntry" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SharedCacheEntry_pkey" PRIMARY KEY ("key")
);
