-- 招聘看板按阶段读取最近更新候选人。
CREATE INDEX "JobApplication_status_updatedAt_id_idx"
    ON "JobApplication"("status", "updatedAt" DESC, "id" ASC);
