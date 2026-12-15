-- 将无冲突的历史管理员邮箱规范化为小写；存在大小写冲突的记录保留原值，由代码按活动账号优先兼容。
UPDATE "Admin" AS a
SET "email" = lower(btrim(a."email"))
WHERE a."email" <> lower(btrim(a."email"))
  AND NOT EXISTS (
    SELECT 1 FROM "Admin" AS b
    WHERE b."id" <> a."id"
      AND lower(btrim(b."email")) = lower(btrim(a."email"))
  );
