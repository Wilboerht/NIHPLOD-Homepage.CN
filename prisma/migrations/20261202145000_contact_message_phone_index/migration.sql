-- CreateIndex：支撑联系留言按手机号+时间的重复提交去重查询
CREATE INDEX "ContactMessage_phone_createdAt_idx" ON "ContactMessage"("phone", "createdAt" DESC);
