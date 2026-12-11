-- 管理员对系统告警的“忽略”状态（按管理员隔离）
CREATE TABLE "SystemAlertDismissal" (
    "adminId" TEXT NOT NULL,
    "alertKey" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "dismissedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemAlertDismissal_pkey" PRIMARY KEY ("adminId","alertKey")
);

-- CreateIndex
CREATE INDEX "SystemAlertDismissal_alertKey_idx" ON "SystemAlertDismissal"("alertKey");
