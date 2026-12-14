ALTER TABLE "Shipment"
  ADD COLUMN "olistOrderId" TEXT,
  ADD COLUMN "olistSalesChannel" TEXT,
  ADD COLUMN "olistTrackingCode" TEXT,
  ADD COLUMN "olistTrackingUrl" TEXT;

CREATE INDEX "Shipment_olistSalesChannel_idx" ON "Shipment"("olistSalesChannel");
