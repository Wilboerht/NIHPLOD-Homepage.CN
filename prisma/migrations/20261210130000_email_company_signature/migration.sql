-- 公司邮件签名与 Co-data 完全对齐：结构化签名字段 + 默认值与 Co-data 当前生效签名一致
ALTER TABLE "EmailSettings" ADD COLUMN "signatureEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "EmailSettings" ADD COLUMN "brandName" TEXT NOT NULL DEFAULT 'NIHPLOD 旎柏';
ALTER TABLE "EmailSettings" ADD COLUMN "tagline" TEXT NOT NULL DEFAULT '';
ALTER TABLE "EmailSettings" ADD COLUMN "website" TEXT NOT NULL DEFAULT 'https://nihplod.cn/';
ALTER TABLE "EmailSettings" ADD COLUMN "contactEmail" TEXT NOT NULL DEFAULT 'pr@nihplod.cn';
ALTER TABLE "EmailSettings" ADD COLUMN "contactPhone" TEXT NOT NULL DEFAULT '';
ALTER TABLE "EmailSettings" ADD COLUMN "contactWechat" TEXT NOT NULL DEFAULT '';
ALTER TABLE "EmailSettings" ADD COLUMN "address" TEXT NOT NULL DEFAULT '上海市普陀区大渡河路 1460 号（信泰中心）T3 栋 610 室';
ALTER TABLE "EmailSettings" ADD COLUMN "footerText" TEXT NOT NULL DEFAULT '';
ALTER TABLE "EmailSettings" ADD COLUMN "accentColor" TEXT NOT NULL DEFAULT '#00263e';
