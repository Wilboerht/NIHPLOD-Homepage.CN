-- CreateIndex：支撑仪表盘 365 天活动聚合按 createdAt 范围扫描
CREATE INDEX "ContactMessage_createdAt_idx" ON "ContactMessage"("createdAt" DESC);
