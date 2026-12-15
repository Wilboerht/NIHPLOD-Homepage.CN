-- 新建管理员或管理员重置密码后，首次登录必须先修改初始密码。
ALTER TABLE "Admin" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
