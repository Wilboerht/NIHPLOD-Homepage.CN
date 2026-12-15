-- 修复 audit_retention 专用角色权限：
-- 1. 清理完成后写入 audit_retention_execute 汇总审计需要 INSERT "AuditLog"；
-- 2. 哈希链写入需要读取并推进 "AuditChainCursor"。
-- 兼容角色不存在或表尚未创建的场景（幂等）。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'audit_retention') THEN
    IF to_regclass('public."AuditLog"') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT, INSERT, DELETE ON "AuditLog" TO audit_retention';
      EXECUTE 'REVOKE UPDATE ON "AuditLog" FROM audit_retention';
    END IF;
    IF to_regclass('public."AuditChainCursor"') IS NOT NULL THEN
      EXECUTE 'GRANT SELECT, INSERT, UPDATE ON "AuditChainCursor" TO audit_retention';
    END IF;
  END IF;
END
$$;
