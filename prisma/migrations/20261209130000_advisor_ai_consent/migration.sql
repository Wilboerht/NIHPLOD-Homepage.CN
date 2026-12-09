-- CreateTable
CREATE TABLE "AdvisorAiConsent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipHash" TEXT,
    "userAgent" TEXT,

    CONSTRAINT "AdvisorAiConsent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdvisorAiConsent_userId_key" ON "AdvisorAiConsent"("userId");

-- CreateIndex
CREATE INDEX "AdvisorAiConsent_version_idx" ON "AdvisorAiConsent"("version");

-- CreateIndex
CREATE INDEX "AdvisorAiConsent_grantedAt_idx" ON "AdvisorAiConsent"("grantedAt" DESC);

-- AddForeignKey
ALTER TABLE "AdvisorAiConsent" ADD CONSTRAINT "AdvisorAiConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
