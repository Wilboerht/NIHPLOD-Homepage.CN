ALTER TABLE "BackchannelLogoutFailure" ADD COLUMN "eventKey" TEXT;
ALTER TABLE "WebhookDeliveryFailure" ADD COLUMN "eventKey" TEXT;

CREATE UNIQUE INDEX "BackchannelLogoutFailure_eventKey_key" ON "BackchannelLogoutFailure"("eventKey");
CREATE UNIQUE INDEX "WebhookDeliveryFailure_eventKey_key" ON "WebhookDeliveryFailure"("eventKey");
