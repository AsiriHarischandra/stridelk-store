import { createHash, randomUUID } from "crypto";
import { db } from "@/lib/db";
import { setSwiftDropClientForTests } from "@/lib/swiftdrop/client";
import { MockSwiftDropClient, mockUuid, resetMockSwiftDrop } from "@/lib/swiftdrop/mock";
import { signWebhook } from "@/lib/swiftdrop/signature";
import { syncZones } from "@/lib/swiftdrop/zones";
import { resetQuoteThrottle } from "@/lib/swiftdrop/quote-throttle";
import type { CheckoutInput } from "@/lib/validation";

export const hasDb = !!process.env.TEST_DATABASE_URL;

const TABLES = [
  "StockRestock", "DeliveryEvent", "OrderItem", "Order", "DeliveryQuote", "SwiftDropZone", "SwiftDropHub", "ZoneSyncRun",
  "WebhookEvent", "CartItem", "Cart", "ProductVariant", "Product", "Category", "User",
];

/** Empties every application table of the DISPOSABLE test database. */
export async function resetDb() {
  await db.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
  await db.$executeRawUnsafe(`ALTER SEQUENCE "Order_orderNumber_seq" RESTART WITH 10001`);
  resetMockSwiftDrop();
  resetQuoteThrottle();
  setSwiftDropClientForTests(null);
  delete process.env.SWIFTDROP_MOCK_BOOKING_EXTRA;
  delete process.env.SWIFTDROP_MOCK_FAIL;
}

export async function seedCatalog(stock = 50) {
  const cat = await db.category.create({ data: { name: "Running", slug: `running-${randomUUID().slice(0, 6)}` } });
  const product = await db.product.create({
    data: { name: "Stride Runner", slug: `runner-${randomUUID().slice(0, 6)}`, description: "x", price: 12999, imageUrl: "/x.jpg", categoryId: cat.id },
  });
  const v1 = await db.productVariant.create({ data: { productId: product.id, sizeUk: "8", sizeEu: "42", stock } });
  const v2 = await db.productVariant.create({ data: { productId: product.id, sizeUk: "9", sizeEu: "43", stock } });
  return { product, v1, v2 };
}

/** Mock zones synced and enabled (including the deliberately unserved CMB-02). */
export async function seedZones() {
  await syncZones("test-admin");
  await db.swiftDropZone.updateMany({ data: { enabled: true, enabledBy: "test-admin", enabledAt: new Date() } });
  const hub = (code: string) => db.swiftDropHub.findUniqueOrThrow({ where: { districtCode: code } });
  return {
    kandyHub: await hub("KDY"),
    colomboHub: await hub("CMB"),
    kandyZone: mockUuid("zone:KDY"),
    colomboZone: mockUuid("zone:CMB"),
    colomboUnserved: mockUuid("zone:CMB-02"),
  };
}

export async function makeCart(lines: { variantId: string; quantity: number }[], userId: string | null = null) {
  return db.cart.create({ data: { userId, items: { create: lines } } });
}

export function form(over: Partial<CheckoutInput> & Pick<CheckoutInput, "hubId" | "zoneId" | "quoteId" | "displayedDeliveryFee">): CheckoutInput {
  return {
    customerName: "Nimal Perera", email: "nimal@example.com", phone: "+94771234567", line1: "5 Hill Rd", line2: undefined,
    city: "Kandy", district: "Kandy", notes: undefined, ...over,
  };
}

export function useMockClient() {
  const c = new MockSwiftDropClient();
  setSwiftDropClientForTests(c);
  return c;
}

/** A signed SwiftDrop webhook request (raw bytes + header getter), as SwiftDrop's WebhookSender builds it. */
export function signedRequest(event: object, opts: { secret?: string; ts?: number; headerEventId?: string } = {}) {
  const raw = Buffer.from(JSON.stringify(event), "utf8");
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const e = event as { eventId?: string; eventType?: string };
  const headers: Record<string, string> = {
    "x-swiftdrop-event-id": opts.headerEventId ?? e.eventId ?? "",
    "x-swiftdrop-event-type": e.eventType ?? "",
    "x-swiftdrop-timestamp": String(ts),
    "x-swiftdrop-signature": signWebhook(raw, ts, opts.secret ?? "whsec_test_secret"),
  };
  return { raw, header: (n: string) => headers[n.toLowerCase()] ?? null };
}

export function parcelEvent(o: { ref: string; parcelId: string; tracking: string }, newStatus: string, sequence: number, extra: object = {}) {
  return {
    eventId: randomUUID(), eventType: "parcel.status-changed", schemaVersion: 1, occurredAt: new Date().toISOString(), producer: "delivery",
    data: {
      parcelId: o.parcelId, trackingNumber: o.tracking, previousStatus: null, newStatus, sequence, source: "MERCHANT",
      ownerCustomerId: null, ownerMerchantId: "m1", merchantOrderReference: o.ref, failureReasonCode: null, hubCode: null, attempt: null, ...extra,
    },
  };
}

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
