-- 邮箱级 ACL：按管理员角色控制可见/可操作邮箱；owner 始终可见全部
ALTER TABLE "EmailAccount"
    ADD COLUMN "allowedRoles" TEXT[] NOT NULL DEFAULT ARRAY['admin', 'ops', 'support']::TEXT[];
