CREATE TABLE "NotificationDeliveryProjection" (
    "idempotencyKey" TEXT NOT NULL,
    "groupKey" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "eventType" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "NotificationDeliveryProjection_pkey" PRIMARY KEY ("idempotencyKey")
);

CREATE INDEX "NotificationDeliveryProjection_groupKey_status_idx"
  ON "NotificationDeliveryProjection"("groupKey", "status");

INSERT INTO "NotificationDeliveryProjection" (
    "idempotencyKey", "groupKey", "channel", "eventType", "status",
    "lastError", "createdAt", "updatedAt"
)
SELECT
    o."idempotencyKey",
    CASE
        WHEN o."channel" = 'WECOM'
             AND o."payload"->>'target' IN ('main', 'ops', 'jobs', 'alerts')
             AND RIGHT(o."idempotencyKey", LENGTH(o."payload"->>'target') + 1) = ':' || (o."payload"->>'target')
        THEN LEFT(o."idempotencyKey", LENGTH(o."idempotencyKey") - LENGTH(o."payload"->>'target') - 1)
        ELSE o."idempotencyKey"
    END,
    o."channel", o."eventType", o."status", o."lastError", o."createdAt", o."updatedAt"
FROM "NotificationOutbox" AS o
ON CONFLICT ("idempotencyKey") DO NOTHING;
