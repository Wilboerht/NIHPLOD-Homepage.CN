-- 邮件附件风险标记（可执行/脚本类附件）
ALTER TABLE "EmailAttachment" ADD COLUMN "isDangerous" BOOLEAN NOT NULL DEFAULT false;

UPDATE "EmailAttachment"
SET "isDangerous" = true
WHERE "filename" ~* '\.(exe|com|bat|cmd|msi|scr|pif|hta|vbs|vbe|jse|wsf|wsh|ps1|jar|lnk|reg|iso|img)$';
