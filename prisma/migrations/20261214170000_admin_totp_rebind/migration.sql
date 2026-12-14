-- 管理员 TOTP 更换验证器：旧因子在 verify 前保持有效
CREATE TABLE "AdminTotpRebind" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "encryptedSecret" TEXT NOT NULL,
    "backupCodes" TEXT NOT NULL,
    "tokenVersion" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminTotpRebind_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminTotpRebind_adminId_key" ON "AdminTotpRebind"("adminId");
CREATE INDEX "AdminTotpRebind_expiresAt_idx" ON "AdminTotpRebind"("expiresAt");

ALTER TABLE "AdminTotpRebind"
    ADD CONSTRAINT "AdminTotpRebind_adminId_fkey"
    FOREIGN KEY ("adminId") REFERENCES "Admin"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
