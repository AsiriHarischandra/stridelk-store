-- Migration B (additive): SwiftDrop integration (plan v3.5, sections 7.2 and 7.3).
-- Every new column is nullable or defaulted; existing rows are unchanged.
-- Hand-written parts (CHECK constraints, triggers, view) are marked "raw SQL"; Prisma's schema can't
-- express them. tests/db/schema-objects.test.ts asserts they exist.

-- ---------- New tables ----------
-- CreateTable
CREATE TABLE "SwiftDropHub" (
    "id" TEXT NOT NULL,
    "districtCode" TEXT NOT NULL,
    "hubCode" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SwiftDropHub_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SwiftDropZone" (
    "id" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enabledBy" TEXT,
    "enabledAt" TIMESTAMP(3),
    "bookingEvidence" TEXT NOT NULL DEFAULT 'NONE',
    "bookingEvidenceAt" TIMESTAMP(3),
    "hubAssignedBy" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SwiftDropZone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryQuote" (
    "id" TEXT NOT NULL,
    "cartId" TEXT NOT NULL,
    "activeForCartId" TEXT,
    "userId" TEXT,
    "mode" TEXT NOT NULL,
    "pickupZoneId" TEXT NOT NULL,
    "dropoffZoneId" TEXT NOT NULL,
    "hubId" TEXT NOT NULL,
    "size" "ParcelSize" NOT NULL,
    "weightGrams" INTEGER NOT NULL,
    "pairs" INTEGER NOT NULL,
    "inputsHash" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "pricingRuleId" TEXT,
    "breakdown" JSONB,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "swiftdropQuotedAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "supersededAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ZoneSyncRun" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "inserted" INTEGER NOT NULL,
    "updated" INTEGER NOT NULL,
    "deactivated" INTEGER NOT NULL,
    "unassigned" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ZoneSyncRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockRestock" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderItemId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockRestock_pkey" PRIMARY KEY ("id")
);

-- ---------- Order ----------
-- AlterTable: legacy whole-rupee columns become nullable (new orders store exact decimals instead)
ALTER TABLE "Order" ALTER COLUMN "deliveryFee" DROP NOT NULL,
ALTER COLUMN "total" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "weightGrams" INTEGER,
ADD COLUMN     "deliveryFeeAmount" DECIMAL(12,2),
ADD COLUMN     "totalAmount" DECIMAL(12,2),
ADD COLUMN     "deliveryQuoteId" TEXT,
ADD COLUMN     "carrierFeeAmount" DECIMAL(12,2),
ADD COLUMN     "carrierFeeCurrency" TEXT,
ADD COLUMN     "carrierFeeSource" TEXT,
ADD COLUMN     "carrierFeeRecordedAt" TIMESTAMP(3),
ADD COLUMN     "carrierFeeRecordedByUserId" TEXT,
ADD COLUMN     "merchantOrderReference" TEXT,
ADD COLUMN     "swiftdropMode" TEXT,
ADD COLUMN     "swiftdropHubId" TEXT,
ADD COLUMN     "swiftdropZoneId" TEXT,
ADD COLUMN     "swiftdropBookingPayload" JSONB,
ADD COLUMN     "deliveryStatusRaw" TEXT,
ADD COLUMN     "deliverySequence" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "deliveryAttempt" INTEGER,
ADD COLUMN     "lastSyncErrorKind" TEXT,
ADD COLUMN     "lastSyncAt" TIMESTAMP(3);

-- ---------- DeliveryEvent ----------
-- AlterTable
ALTER TABLE "DeliveryEvent" ADD COLUMN     "statusRaw" TEXT,
ADD COLUMN     "sequence" INTEGER,
ADD COLUMN     "eventId" TEXT,
ADD COLUMN     "hubCode" TEXT,
ADD COLUMN     "attempt" INTEGER,
ADD COLUMN     "failureReasonCode" TEXT,
ADD COLUMN     "disposition" TEXT;

-- ---------- WebhookEvent ----------
-- AlterTable
ALTER TABLE "WebhookEvent" ADD COLUMN     "sequence" INTEGER,
ADD COLUMN     "merchantOrderReference" TEXT,
ADD COLUMN     "headerEventId" TEXT,
ADD COLUMN     "bodySha256" TEXT,
ADD COLUMN     "bodyBytes" INTEGER;

-- ---------- Indexes ----------
-- CreateIndex
CREATE UNIQUE INDEX "Order_deliveryQuoteId_key" ON "Order"("deliveryQuoteId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_merchantOrderReference_key" ON "Order"("merchantOrderReference");

-- CreateIndex (the pre-check in plan 7.4 must find no duplicate parcelId values first)
CREATE UNIQUE INDEX "Order_parcelId_key" ON "Order"("parcelId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryEvent_eventId_key" ON "DeliveryEvent"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryEvent_orderId_sequence_key" ON "DeliveryEvent"("orderId", "sequence");

-- CreateIndex
CREATE INDEX "WebhookEvent_receivedAt_idx" ON "WebhookEvent"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SwiftDropHub_districtCode_key" ON "SwiftDropHub"("districtCode");

-- CreateIndex
CREATE UNIQUE INDEX "SwiftDropHub_hubCode_key" ON "SwiftDropHub"("hubCode");

-- CreateIndex
CREATE INDEX "SwiftDropZone_hubId_source_active_enabled_idx" ON "SwiftDropZone"("hubId", "source", "active", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "SwiftDropZone_source_code_key" ON "SwiftDropZone"("source", "code");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryQuote_activeForCartId_key" ON "DeliveryQuote"("activeForCartId");

-- CreateIndex
CREATE INDEX "DeliveryQuote_cartId_idx" ON "DeliveryQuote"("cartId");

-- CreateIndex
CREATE UNIQUE INDEX "StockRestock_orderItemId_key" ON "StockRestock"("orderItemId");

-- CreateIndex
CREATE INDEX "StockRestock_orderId_idx" ON "StockRestock"("orderId");

-- ---------- Foreign keys ----------
-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_deliveryQuoteId_fkey" FOREIGN KEY ("deliveryQuoteId") REFERENCES "DeliveryQuote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_swiftdropHubId_fkey" FOREIGN KEY ("swiftdropHubId") REFERENCES "SwiftDropHub"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_swiftdropZoneId_fkey" FOREIGN KEY ("swiftdropZoneId") REFERENCES "SwiftDropZone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SwiftDropZone" ADD CONSTRAINT "SwiftDropZone_hubId_fkey" FOREIGN KEY ("hubId") REFERENCES "SwiftDropHub"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRestock" ADD CONSTRAINT "StockRestock_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRestock" ADD CONSTRAINT "StockRestock_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockRestock" ADD CONSTRAINT "StockRestock_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------- raw SQL: DeliveryQuote CHECK constraints ----------
ALTER TABLE "DeliveryQuote" ADD CONSTRAINT "DeliveryQuote_status_check"
    CHECK ("status" IN ('ACTIVE', 'SUPERSEDED', 'CONSUMED'));
ALTER TABLE "DeliveryQuote" ADD CONSTRAINT "DeliveryQuote_active_flag_check"
    CHECK (("status" = 'ACTIVE') = ("activeForCartId" IS NOT NULL));
ALTER TABLE "DeliveryQuote" ADD CONSTRAINT "DeliveryQuote_active_cart_check"
    CHECK ("activeForCartId" IS NULL OR "activeForCartId" = "cartId");

-- ---------- raw SQL: immutability triggers (plan 7.3) ----------
CREATE OR REPLACE FUNCTION stridelk_order_fee_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."deliveryFeeAmount" IS NOT NULL AND NEW."deliveryFeeAmount" IS DISTINCT FROM OLD."deliveryFeeAmount" THEN
        RAISE EXCEPTION 'order_fee_immutable: deliveryFeeAmount of order % cannot change', OLD."id";
    END IF;
    IF OLD."totalAmount" IS NOT NULL AND NEW."totalAmount" IS DISTINCT FROM OLD."totalAmount" THEN
        RAISE EXCEPTION 'order_fee_immutable: totalAmount of order % cannot change', OLD."id";
    END IF;
    IF OLD."deliveryQuoteId" IS NOT NULL AND NEW."deliveryQuoteId" IS DISTINCT FROM OLD."deliveryQuoteId" THEN
        RAISE EXCEPTION 'order_fee_immutable: deliveryQuoteId of order % cannot change', OLD."id";
    END IF;
    IF OLD."carrierFeeAmount" IS NOT NULL AND (
           NEW."carrierFeeAmount" IS DISTINCT FROM OLD."carrierFeeAmount"
        OR NEW."carrierFeeCurrency" IS DISTINCT FROM OLD."carrierFeeCurrency"
        OR NEW."carrierFeeSource" IS DISTINCT FROM OLD."carrierFeeSource"
        OR NEW."carrierFeeRecordedAt" IS DISTINCT FROM OLD."carrierFeeRecordedAt"
        OR NEW."carrierFeeRecordedByUserId" IS DISTINCT FROM OLD."carrierFeeRecordedByUserId") THEN
        RAISE EXCEPTION 'order_fee_immutable: carrier fee of order % is write-once', OLD."id";
    END IF;
    IF OLD."parcelId" IS NOT NULL AND NEW."parcelId" IS DISTINCT FROM OLD."parcelId" THEN
        RAISE EXCEPTION 'order_fee_immutable: parcelId of order % is write-once', OLD."id";
    END IF;
    IF OLD."parcelId" IS NOT NULL AND NEW."swiftdropBookingPayload" IS DISTINCT FROM OLD."swiftdropBookingPayload" THEN
        RAISE EXCEPTION 'order_fee_immutable: booking payload of order % is frozen once a parcel exists', OLD."id";
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "order_fee_immutable"
    BEFORE UPDATE ON "Order"
    FOR EACH ROW EXECUTE FUNCTION stridelk_order_fee_immutable();

CREATE OR REPLACE FUNCTION stridelk_quote_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."amount" IS DISTINCT FROM OLD."amount"
        OR NEW."currency" IS DISTINCT FROM OLD."currency"
        OR NEW."cartId" IS DISTINCT FROM OLD."cartId"
        OR NEW."userId" IS DISTINCT FROM OLD."userId"
        OR NEW."mode" IS DISTINCT FROM OLD."mode"
        OR NEW."pickupZoneId" IS DISTINCT FROM OLD."pickupZoneId"
        OR NEW."dropoffZoneId" IS DISTINCT FROM OLD."dropoffZoneId"
        OR NEW."hubId" IS DISTINCT FROM OLD."hubId"
        OR NEW."size" IS DISTINCT FROM OLD."size"
        OR NEW."weightGrams" IS DISTINCT FROM OLD."weightGrams"
        OR NEW."pairs" IS DISTINCT FROM OLD."pairs"
        OR NEW."inputsHash" IS DISTINCT FROM OLD."inputsHash"
        OR NEW."pricingRuleId" IS DISTINCT FROM OLD."pricingRuleId"
        OR NEW."breakdown" IS DISTINCT FROM OLD."breakdown"
        OR NEW."requestedAt" IS DISTINCT FROM OLD."requestedAt"
        OR NEW."swiftdropQuotedAt" IS DISTINCT FROM OLD."swiftdropQuotedAt"
        OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'quote_immutable: amount and inputs of quote % cannot change', OLD."id";
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status"
        AND NOT (OLD."status" = 'ACTIVE' AND NEW."status" IN ('SUPERSEDED', 'CONSUMED')) THEN
        RAISE EXCEPTION 'quote_immutable: quote % cannot go from % to %', OLD."id", OLD."status", NEW."status";
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "quote_immutable"
    BEFORE UPDATE ON "DeliveryQuote"
    FOR EACH ROW EXECUTE FUNCTION stridelk_quote_immutable();

-- ---------- raw SQL: fee reporting view (plan 9.5.6); read-only for the app (grants.sql) ----------
CREATE VIEW "delivery_fee_report" AS
SELECT
    o."id"                  AS "orderId",
    o."orderNumber",
    o."createdAt",
    o."swiftdropMode",
    o."status"::text        AS "status",
    o."deliveryStatus"::text AS "deliveryStatus",
    o."deliveryFeeAmount"   AS "customerDeliveryFee",
    o."carrierFeeAmount",
    o."carrierFeeCurrency",
    CASE WHEN o."carrierFeeAmount" IS NOT NULL AND o."carrierFeeCurrency" = 'LKR'
         THEN o."carrierFeeAmount" - o."deliveryFeeAmount" END AS "differenceAmount",
    CASE WHEN o."carrierFeeAmount" IS NULL THEN 'CARRIER_FEE_UNKNOWN'
         WHEN o."carrierFeeCurrency" IS DISTINCT FROM 'LKR' THEN 'CURRENCY_MISMATCH'
         WHEN o."carrierFeeAmount" = o."deliveryFeeAmount" THEN 'MATCHED'
         ELSE 'DIFFERENT' END AS "feeStatus",
    q."swiftdropQuotedAt"   AS "quotedAt",
    o."carrierFeeRecordedAt" AS "bookedAt",
    (o."swiftdropZoneId" IS DISTINCT FROM q."dropoffZoneId") AS "zoneRemapped",
    (o."deliveryStatus"::text IN ('CANCELLED', 'RETURNED', 'FAILED')) AS "undelivered",
    o."carrierFeeSource"
FROM "Order" o
JOIN "DeliveryQuote" q ON q."id" = o."deliveryQuoteId"
WHERE o."parcelId" IS NOT NULL;
