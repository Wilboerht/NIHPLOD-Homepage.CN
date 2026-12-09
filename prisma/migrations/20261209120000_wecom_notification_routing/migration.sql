-- CreateTable
CREATE TABLE "WecomRouteOverride" (
    "id" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "mutedUntil" TIMESTAMP(3),
    "updatedById" TEXT,
    "updatedByEmail" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WecomRouteOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WecomRouteOverride_eventKey_target_key" ON "WecomRouteOverride"("eventKey", "target");

-- CreateIndex
CREATE INDEX "WecomRouteOverride_eventKey_idx" ON "WecomRouteOverride"("eventKey");
