-- OpenID 仅在单个微信 AppID 内唯一。多小程序共用 provider 时必须增加命名空间，
-- 防止不同 AppID 下相同 subjectId 被映射到同一官网账户。
ALTER TABLE "ExternalIdentity"
  ADD COLUMN IF NOT EXISTS "identityNamespace" TEXT NOT NULL DEFAULT '';

UPDATE "ExternalIdentity"
SET "identityNamespace" = COALESCE(metadata->>'mpClientId', '')
WHERE provider = 'wechat_miniprogram';

DROP INDEX IF EXISTS "ExternalIdentity_provider_subjectId_key";
CREATE UNIQUE INDEX "ExternalIdentity_provider_identityNamespace_subjectId_key"
  ON "ExternalIdentity"("provider", "identityNamespace", "subjectId");
