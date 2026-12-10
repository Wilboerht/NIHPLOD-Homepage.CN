-- CreateEnum
CREATE TYPE "SystemAlertTransition" AS ENUM ('ACTIVATED', 'RESOLVED');

-- CreateTable
CREATE TABLE "SystemAlertState" (
    "key" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "count" INTEGER NOT NULL DEFAULT 0,
    "firstSeenAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemAlertState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "SystemAlertEvent" (
    "id" TEXT NOT NULL,
    "alertKey" TEXT NOT NULL,
    "transition" "SystemAlertTransition" NOT NULL,
    "count" INTEGER NOT NULL,
    "previousCount" INTEGER NOT NULL DEFAULT 0,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SystemAlertEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SystemAlertEvent_alertKey_occurredAt_idx" ON "SystemAlertEvent"("alertKey", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "SystemAlertEvent_transition_occurredAt_idx" ON "SystemAlertEvent"("transition", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "SystemAlertEvent_occurredAt_idx" ON "SystemAlertEvent"("occurredAt" DESC);
