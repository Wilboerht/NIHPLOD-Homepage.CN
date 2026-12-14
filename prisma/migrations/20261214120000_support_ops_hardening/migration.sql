-- 客服运营加固：售后四眼隔离字段 + 直连资金日累计计数器

ALTER TABLE "PointRedemption"
    ADD COLUMN "afterSalesRequestedById" TEXT;

CREATE TABLE "AdminDirectLimitCounter" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminDirectLimitCounter_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminDirectLimitCounter_adminId_day_kind_key"
    ON "AdminDirectLimitCounter"("adminId", "day", "kind");

CREATE INDEX "AdminDirectLimitCounter_day_idx"
    ON "AdminDirectLimitCounter"("day");
