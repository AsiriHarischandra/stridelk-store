import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { mergeCarts } from "@/lib/cart";
import { createOrderFromCart, requestQuoteForCart } from "@/lib/checkout-core";
import { reconcileOrder, remapOrderZone, replayForActualFee, retryPendingOrders, sendOrderToSwiftDrop } from "@/lib/orders";
import { setSwiftDropClientForTests } from "@/lib/swiftdrop/client";
import { MockSwiftDropClient } from "@/lib/swiftdrop/mock";
import { lockQuote } from "@/lib/swiftdrop/quotes";
import { processWebhook } from "@/lib/swiftdrop/webhook";
import { form, hasDb, makeCart, parcelEvent, resetDb, seedCatalog, seedZones, signedRequest } from "./helpers";

type Ok<T> = Extract<T, { ok: true }>;

async function quote(cartId: string, hubId: string, zoneId: string, userId: string | null = null) {
  const q = await requestQuoteForCart({ cartId, userId, hubId, zoneId });
  if (!q.ok) throw new Error(`quote failed: ${q.error}`);
  return q as Ok<typeof q>;
}

describe.skipIf(!hasDb)("checkout → booking → webhooks (end to end, mock SwiftDrop)", () => {
  let cat: Awaited<ReturnType<typeof seedCatalog>>;
  let z: Awaited<ReturnType<typeof seedZones>>;

  beforeEach(async () => {
    await resetDb();
    cat = await seedCatalog();
    z = await seedZones();
  });

  it("happy path: quote → order with the locked fee → booking payload → parcel → webhooks → final", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 2 }]);
    const q = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    expect(q).toMatchObject({ amount: "750.00", currency: "LKR", size: "MEDIUM", weightGrams: 1600, pairs: 2 });

    const placed = await createOrderFromCart({ cartId: cart.id, userId: null, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) });
    expect(placed.ok).toBe(true);
    const id = (placed as Ok<typeof placed>).orderId;

    let order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order.deliveryFeeAmount!.toFixed(2)).toBe("750.00");
    expect(order.totalAmount!.toFixed(2)).toBe("26748.00"); // 2 × 12,999 + 750.00
    expect(order).toMatchObject({ status: "DELIVERY_PENDING", swiftdropMode: "mock", merchantOrderReference: `SLKTEST-${order.orderNumber}`, weightGrams: 1600, parcelSize: "MEDIUM", deliveryQuoteId: q.quoteId });
    expect(await db.deliveryQuote.findUniqueOrThrow({ where: { id: q.quoteId } })).toMatchObject({ status: "CONSUMED", activeForCartId: null });
    expect(await db.cartItem.count({ where: { cartId: cart.id } })).toBe(0);
    expect((await db.productVariant.findUniqueOrThrow({ where: { id: cat.v1.id } })).stock).toBe(48);

    // Booking: spy on the exact request body SwiftDrop receives
    const client = new MockSwiftDropClient();
    const create = vi.spyOn(client, "createOrder");
    setSwiftDropClientForTests(client);
    const sent = await sendOrderToSwiftDrop(id);
    expect(sent.ok).toBe(true);
    const body = create.mock.calls[0][0];
    expect(body).toEqual({
      merchantOrderReference: order.merchantOrderReference,
      pickup: { contactName: "StrideLK Warehouse", phone: "+94110000000", line1: "12 Warehouse Rd", city: "Colombo 10", zoneId: z.colomboZone },
      dropoff: { contactName: "Nimal Perera", phone: "+94771234567", line1: "5 Hill Rd", city: "Kandy", zoneId: z.kandyZone },
      size: "MEDIUM", weightGrams: 1600, description: `Shoes x2 (StrideLK order #${order.orderNumber})`,
    });
    expect(JSON.stringify(body)).not.toMatch(/fee|amount|nimal@example/i);

    order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order.status).toBe("CONFIRMED");
    expect(order.swiftdropParcelId).toBeTruthy();
    expect(order.trackingNumber).toMatch(/^SD[A-Z0-9]{10}$/);
    expect(order.carrierFeeAmount!.toFixed(2)).toBe("750.00");
    expect(order.carrierFeeSource).toBe("CREATE_201");
    expect(order.deliveryFeeAmount!.toFixed(2)).toBe("750.00");
    expect((await db.swiftDropZone.findUniqueOrThrow({ where: { id: z.kandyZone } })).bookingEvidence).toBe("BOOKED");

    // Webhooks in SwiftDrop's envelope
    const o = { ref: order.merchantOrderReference!, parcelId: order.swiftdropParcelId!, tracking: order.trackingNumber! };
    const send = async (ev: object) => { const r = signedRequest(ev); return processWebhook(r.raw, r.header); };
    expect((await send(parcelEvent(o, "CREATED", 1))).status).toBe(200);
    expect(await db.deliveryEvent.count({ where: { orderId: id, status: "CREATED" } })).toBe(1); // placeholder got seq 1
    for (const [s, n] of [["PICKED_UP", 2], ["AT_HUB", 3], ["IN_TRANSIT", 4], ["OUT_FOR_DELIVERY", 5], ["DELIVERED", 6]] as const) {
      expect((await send(parcelEvent(o, s, n, s === "OUT_FOR_DELIVERY" ? { attempt: 1 } : {}))).body).toMatchObject({ result: "PROCESSED" });
    }
    order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order).toMatchObject({ status: "DELIVERED", deliveryStatus: "DELIVERED", deliverySequence: 6 });
    // After final: recorded for admins, order unchanged
    expect((await send(parcelEvent(o, "OUT_FOR_DELIVERY", 7))).body).toMatchObject({ result: "AFTER_FINAL" });
    expect((await db.order.findUniqueOrThrow({ where: { id } })).deliveryStatus).toBe("DELIVERED");
  });

  it("D9: a higher (or lower) SwiftDrop fee never changes the customer's fee; reported separately", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    const placed = await createOrderFromCart({ cartId: cart.id, userId: null, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) });
    const id = (placed as Ok<typeof placed>).orderId;
    process.env.SWIFTDROP_MOCK_BOOKING_EXTRA = "100"; // SwiftDrop's price changed after the quote
    await sendOrderToSwiftDrop(id);
    const order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order.deliveryFeeAmount!.toFixed(2)).toBe(q.amount);
    expect(order.carrierFeeAmount!.minus(order.deliveryFeeAmount!).toFixed(2)).toBe("100.00");
    const [row] = await db.$queryRaw<{ feeStatus: string; differenceAmount: Prisma.Decimal }[]>`SELECT "feeStatus", "differenceAmount" FROM delivery_fee_report WHERE "orderId" = ${id}`;
    expect(row.feeStatus).toBe("DIFFERENT");
    expect(row.differenceAmount.toFixed(2)).toBe("100.00");
  });

  it("quote refusals: displayed fee mismatch, expiry (database clock), other cart, inputs changed — never re-priced", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    const f = (over: Partial<Parameters<typeof form>[0]> = {}) => form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount, ...over });

    expect(await createOrderFromCart({ cartId: cart.id, userId: null, form: f({ displayedDeliveryFee: "1.00" }) })).toMatchObject({ ok: false, code: "FEE_NOT_CONFIRMED" });
    const other = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    expect(await createOrderFromCart({ cartId: other.id, userId: null, form: f() })).toMatchObject({ ok: false, code: "QUOTE_MISMATCH" });
    expect(await createOrderFromCart({ cartId: cart.id, userId: "someone", form: f() })).toMatchObject({ ok: false, code: "QUOTE_MISMATCH" });

    // Cart changed after the quote (2 pairs now): the locked 1-pair quote no longer matches
    await db.cartItem.updateMany({ where: { cartId: cart.id }, data: { quantity: 2 } });
    expect(await createOrderFromCart({ cartId: cart.id, userId: null, form: f() })).toMatchObject({ ok: false, code: "QUOTE_MISMATCH" });
    await db.cartItem.updateMany({ where: { cartId: cart.id }, data: { quantity: 1 } });

    // Expired: a quote SwiftDrop answered 30 min 01 s ago (inserted directly; the trigger forbids editing times)
    const old = await db.deliveryQuote.findUniqueOrThrow({ where: { id: q.quoteId } });
    await db.deliveryQuote.update({ where: { id: old.id }, data: { status: "SUPERSEDED", activeForCartId: null } });
    const past = new Date(Date.now() - (30 * 60 + 1) * 1000);
    const expired = await db.deliveryQuote.create({ data: {
      cartId: cart.id, activeForCartId: cart.id, mode: old.mode, pickupZoneId: old.pickupZoneId, dropoffZoneId: old.dropoffZoneId, hubId: old.hubId,
      size: old.size, weightGrams: old.weightGrams, pairs: old.pairs, inputsHash: old.inputsHash, amount: old.amount, currency: "LKR",
      requestedAt: past, swiftdropQuotedAt: past, status: "ACTIVE",
    } });
    expect(await createOrderFromCart({ cartId: cart.id, userId: null, form: f({ quoteId: expired.id }) })).toMatchObject({ ok: false, code: "QUOTE_EXPIRED" });
    expect(await db.order.count()).toBe(0);
    expect(await db.cartItem.count({ where: { cartId: cart.id } })).toBe(1); // nothing written

    // A fresh quote (same amount) is accepted
    const fresh = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    expect(fresh.amount).toBe(q.amount);
    expect((await createOrderFromCart({ cartId: cart.id, userId: null, form: f({ quoteId: fresh.quoteId }) })).ok).toBe(true);
  });

  it("stale responses can't replace a newer quote; a cart change during the SwiftDrop call is discarded", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const newer = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    const base = {
      cartId: cart.id, userId: null, amount: new Prisma.Decimal("1.00"),
      quote: { amount: "1.00", currency: "LKR", pricingRuleId: null, breakdown: null },
      swiftdropQuotedAt: new Date(), pairsOf: async () => 1, sizeFor: () => "SMALL" as const, weightFor: () => 800,
      inputs: { mode: "mock", pickupZoneId: z.colomboZone, dropoffZoneId: z.colomboZone, hubId: z.colomboHub.id, size: "SMALL" as const, weightGrams: 800, pairs: 1 },
    };
    // Request started BEFORE the newer one: discarded
    expect(await lockQuote({ ...base, requestedAt: new Date(Date.now() - 60_000) })).toEqual({ ok: false, reason: "SUPERSEDED" });
    expect((await db.deliveryQuote.findUniqueOrThrow({ where: { activeForCartId: cart.id } })).id).toBe(newer.quoteId);
    // Cart now has 2 pairs but the quote was computed for 1
    expect(await lockQuote({ ...base, requestedAt: new Date(), pairsOf: async () => 2 })).toEqual({ ok: false, reason: "CART_CHANGED" });
  });

  it("two simultaneous submits create exactly one order and consume the quote once", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    const f = form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount });
    const results = await Promise.all([1, 2].map(() => createOrderFromCart({ cartId: cart.id, userId: null, form: f }).catch((e) => ({ ok: false, code: String(e) }))));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await db.order.count()).toBe(1);
    expect((await db.productVariant.findUniqueOrThrow({ where: { id: cat.v1.id } })).stock).toBe(49);
  });

  it("selection rules: zone of another hub, disabled zone and too many pairs are refused before SwiftDrop is asked", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    expect(await requestQuoteForCart({ cartId: cart.id, userId: null, hubId: z.kandyHub.id, zoneId: z.colomboZone })).toMatchObject({ ok: false });
    await db.swiftDropZone.update({ where: { id: z.kandyZone }, data: { enabled: false } });
    expect(await requestQuoteForCart({ cartId: cart.id, userId: null, hubId: z.kandyHub.id, zoneId: z.kandyZone })).toMatchObject({ ok: false });
    const heavy = await makeCart([{ variantId: cat.v1.id, quantity: 10 }, { variantId: cat.v2.id, quantity: 10 }]);
    await db.cartItem.updateMany({ where: { cartId: heavy.id }, data: { quantity: 19 } }); // 38 pairs
    expect(await requestQuoteForCart({ cartId: heavy.id, userId: null, hubId: z.colomboHub.id, zoneId: z.colomboZone })).toMatchObject({ ok: false, error: expect.stringMatching(/37 pairs/) });
  });

  it("guest → login merge retires the guest-era quote (both branches)", async () => {
    const user = await db.user.create({ data: { email: "u@x.lk", passwordHash: "x", name: "U" } });
    // Hand-over branch: the user has no cart yet
    const guest = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(guest.id, z.kandyHub.id, z.kandyZone);
    await mergeCarts(guest.id, user.id);
    expect((await db.cart.findUniqueOrThrow({ where: { id: guest.id } })).userId).toBe(user.id); // same cart ID
    expect(await db.deliveryQuote.findUniqueOrThrow({ where: { id: q.quoteId } })).toMatchObject({ status: "SUPERSEDED", activeForCartId: null });
    expect(await createOrderFromCart({ cartId: guest.id, userId: user.id, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) }))
      .toMatchObject({ ok: false, code: "QUOTE_MISMATCH" });

    // Merge branch: both carts exist; both carts' quotes retired, guest cart deleted
    const userQuote = await quote(guest.id, z.kandyHub.id, z.kandyZone, user.id);
    const guest2 = await makeCart([{ variantId: cat.v2.id, quantity: 1 }]);
    const gq = await quote(guest2.id, z.kandyHub.id, z.kandyZone);
    await mergeCarts(guest2.id, user.id);
    expect(await db.cart.findUnique({ where: { id: guest2.id } })).toBeNull();
    expect(await db.deliveryQuote.count({ where: { id: { in: [userQuote.quoteId, gq.quoteId] }, status: "ACTIVE" } })).toBe(0);
  });

  it("canonical body: retries send byte-identical requests even if order data changes; remap rebuilds it", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(cart.id, z.colomboHub.id, z.colomboUnserved);
    const placed = await createOrderFromCart({ cartId: cart.id, userId: null, form: form({ district: "Colombo", city: "Colombo", hubId: z.colomboHub.id, zoneId: z.colomboUnserved, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) });
    const id = (placed as Ok<typeof placed>).orderId;
    const client = new MockSwiftDropClient();
    const create = vi.spyOn(client, "createOrder");
    setSwiftDropClientForTests(client);

    // 409: the unserved zone is refused → conflict, zone REJECTED_409 and disabled
    expect(await sendOrderToSwiftDrop(id)).toMatchObject({ ok: false, kind: "conflict" });
    expect(await db.swiftDropZone.findUniqueOrThrow({ where: { id: z.colomboUnserved } })).toMatchObject({ bookingEvidence: "REJECTED_409", enabled: false });
    await db.order.update({ where: { id }, data: { line1: "CHANGED" } }); // must not leak into a resend
    await sendOrderToSwiftDrop(id, { force: true });
    expect(JSON.stringify(create.mock.calls[1][0])).toBe(JSON.stringify(create.mock.calls[0][0]));

    // Routing remap to the routable Colombo zone: fee unchanged, body rebuilt with the new zone, then booked
    expect(await remapOrderZone(id, z.colomboZone)).toMatchObject({ ok: true });
    expect((await db.order.findUniqueOrThrow({ where: { id } })).swiftdropBookingPayload).toBeNull();
    expect((await sendOrderToSwiftDrop(id)).ok).toBe(true);
    expect(create.mock.calls[2][0].dropoff.zoneId).toBe(z.colomboZone);
    const order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order.deliveryFeeAmount!.toFixed(2)).toBe(q.amount);
    expect(await remapOrderZone(id, z.colomboUnserved)).toMatchObject({ ok: false }); // booked: never remapped
  });

  it("guarded replay: refused without a parcel (no HTTP call); fetches the stored fee for an adopted parcel; 201 is critical", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    const placed = await createOrderFromCart({ cartId: cart.id, userId: null, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) });
    const id = (placed as Ok<typeof placed>).orderId;
    const client = new MockSwiftDropClient();
    const create = vi.spyOn(client, "createOrder");
    setSwiftDropClientForTests(client);

    expect(await replayForActualFee(id, "REPLAY_ADMIN", "admin")).toMatchObject({ ok: false, error: expect.stringMatching(/Refused/) });
    expect(create).not.toHaveBeenCalled();

    // A timeout after SwiftDrop created the parcel: our side never saw the response
    const real = MockSwiftDropClient.prototype.createOrder.bind(client); // the original, not the spy
    create.mockImplementationOnce(async (b) => { await real(b); throw new (await import("@/lib/swiftdrop/types")).SwiftDropError("timeout", { kind: "unavailable" }); });
    expect(await sendOrderToSwiftDrop(id)).toMatchObject({ ok: false, kind: "unavailable" });
    expect((await db.order.findUniqueOrThrow({ where: { id } })).swiftdropParcelId).toBeNull();

    // Reconcile adopts the parcel (GET has no fee) and runs one automatic guarded replay → fee recorded
    expect(await reconcileOrder(id)).toMatchObject({ ok: true, message: expect.stringMatching(/fee recorded/) });
    const order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order.carrierFeeSource).toBe("REPLAY_AUTO");
    expect(order.status).toBe("CONFIRMED");
    expect(create).toHaveBeenCalledTimes(2); // original + replay; never a second parcel (mock store keyed by reference)

    // A 201 from a replay is a critical anomaly; nothing applied
    const other = await makeCart([{ variantId: cat.v2.id, quantity: 1 }]);
    const q2 = await quote(other.id, z.kandyHub.id, z.kandyZone);
    const p2 = await createOrderFromCart({ cartId: other.id, userId: null, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q2.quoteId, displayedDeliveryFee: q2.amount }) });
    const id2 = (p2 as Ok<typeof p2>).orderId;
    await db.order.update({ where: { id: id2 }, data: { swiftdropParcelId: "known-parcel", swiftdropBookingPayload: { merchantOrderReference: "SLKTEST-x" } } });
    create.mockResolvedValueOnce({ id: "new", merchantOrderReference: "x", trackingNumber: "SD9", status: "CREATED", fee: { amount: "1.00", currency: "LKR" }, createdAt: "", httpStatus: 201 });
    expect(await replayForActualFee(id2, "REPLAY_AUTO")).toMatchObject({ ok: false, critical: true });
    expect((await db.order.findUniqueOrThrow({ where: { id: id2 } })).carrierFeeAmount).toBeNull();
  });

  it("retry-all books eligible pending orders with the same reference; reconcile 404 → not_found", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    const placed = await createOrderFromCart({ cartId: cart.id, userId: null, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) });
    const id = (placed as Ok<typeof placed>).orderId;
    expect(await reconcileOrder(id)).toMatchObject({ ok: true, message: expect.stringMatching(/no parcel/) });
    expect((await db.order.findUniqueOrThrow({ where: { id } })).lastSyncErrorKind).toBe("not_found");
    process.env.SWIFTDROP_MOCK_FAIL = "true";
    expect(await sendOrderToSwiftDrop(id, { force: true })).toMatchObject({ ok: false, kind: "unavailable" });
    delete process.env.SWIFTDROP_MOCK_FAIL;
    expect(await retryPendingOrders(10_000)).toMatchObject({ eligible: 1, sent: 1 });
    expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe("CONFIRMED");
  });

  it("mode stamp: a mock order is never sent in live mode; legacy orders are refused", async () => {
    const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
    const q = await quote(cart.id, z.kandyHub.id, z.kandyZone);
    const placed = await createOrderFromCart({ cartId: cart.id, userId: null, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) });
    const id = (placed as Ok<typeof placed>).orderId;
    process.env.SWIFTDROP_MODE = "live";
    try {
      expect(await sendOrderToSwiftDrop(id)).toMatchObject({ ok: false, kind: "mode_mismatch" });
    } finally {
      process.env.SWIFTDROP_MODE = "mock";
    }
    const legacy = await db.order.create({ data: { email: "a@b.c", customerName: "A", phone: "+94771234567", line1: "x", city: "y", district: "Kandy", deliveryType: "EXPRESS", parcelSize: "SMALL", weightKg: 0.8, subtotal: 1, deliveryFee: 1, total: 2 } });
    expect(await sendOrderToSwiftDrop(legacy.id)).toMatchObject({ ok: false, kind: "config" });
  });
});
