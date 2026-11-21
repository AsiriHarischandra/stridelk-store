import { randomUUID } from "crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createOrderFromCart, requestQuoteForCart } from "@/lib/checkout-core";
import { sendOrderToSwiftDrop } from "@/lib/orders";
import { applyCreateResponse } from "@/lib/swiftdrop/apply";
import { processWebhook } from "@/lib/swiftdrop/webhook";
import { form, hasDb, makeCart, parcelEvent, resetDb, seedCatalog, seedZones, signedRequest } from "./helpers";

async function bookedOrder(book = true) {
  const cat = await seedCatalog();
  const z = await seedZones();
  const cart = await makeCart([{ variantId: cat.v1.id, quantity: 1 }]);
  const q = await requestQuoteForCart({ cartId: cart.id, userId: null, hubId: z.kandyHub.id, zoneId: z.kandyZone });
  if (!q.ok) throw new Error(q.error);
  const placed = await createOrderFromCart({ cartId: cart.id, userId: null, form: form({ hubId: z.kandyHub.id, zoneId: z.kandyZone, quoteId: q.quoteId, displayedDeliveryFee: q.amount }) });
  if (!placed.ok) throw new Error(placed.message);
  if (book) await sendOrderToSwiftDrop(placed.orderId);
  const o = await db.order.findUniqueOrThrow({ where: { id: placed.orderId } });
  return { order: o, ref: { ref: o.merchantOrderReference!, parcelId: o.swiftdropParcelId ?? "parcel-from-webhook", tracking: o.trackingNumber ?? "SD0000000001" } };
}

const send = async (ev: object, opts?: Parameters<typeof signedRequest>[1]) => {
  const r = signedRequest(ev, opts);
  return processWebhook(r.raw, r.header);
};

describe.skipIf(!hasDb)("webhook receiver (plan 5)", () => {
  beforeEach(resetDb);

  it("rejects bad signatures with 401 and never stores the body", async () => {
    const { ref } = await bookedOrder();
    const res = await send(parcelEvent(ref, "PICKED_UP", 2), { secret: "whsec_wrong" });
    expect(res.status).toBe(401);
    const row = await db.webhookEvent.findFirstOrThrow({ where: { result: "REJECTED" } });
    expect(row.payload).toBeNull();
    expect(row.bodySha256).toMatch(/^[0-9a-f]{64}$/);
    expect(row.eventId).toBeNull();
  });

  it("answers 503 (retryable) instead of 401 inside a rotation window", async () => {
    const { ref } = await bookedOrder();
    const r = signedRequest(parcelEvent(ref, "PICKED_UP", 2), { secret: "whsec_new_not_deployed" });
    const env = { ...process.env, SWIFTDROP_WEBHOOK_ROTATION_WINDOW_UNTIL: new Date(Date.now() + 60_000).toISOString() };
    expect((await processWebhook(r.raw, r.header, env)).status).toBe(503);
  });

  it("413 for oversized bodies; 500 (retried) for signed but malformed events; other event types acknowledged once", async () => {
    expect((await processWebhook(Buffer.alloc(70 * 1024, 32), () => null)).status).toBe(413);
    expect((await send({ hello: "world" })).status).toBe(500);
    const { ref } = await bookedOrder();
    const noSeq = parcelEvent(ref, "PICKED_UP", 2) as { data: Record<string, unknown> };
    delete noSeq.data.sequence;
    expect((await send(noSeq)).status).toBe(500);
    const other = { eventId: randomUUID(), eventType: "merchant.something-new", occurredAt: new Date().toISOString(), data: {} };
    expect((await send(other)).body).toMatchObject({ ignored: true, duplicate: false });
    expect((await send(other)).body).toMatchObject({ ignored: true, duplicate: true });
  });

  it("deduplicates by event ID (sequential and concurrent): one row, one event, one update", async () => {
    const { order, ref } = await bookedOrder();
    const ev = parcelEvent(ref, "PICKED_UP", 2);
    expect((await send(ev)).body).toMatchObject({ result: "PROCESSED" });
    expect((await send(ev)).body).toMatchObject({ duplicate: true });
    const ev2 = parcelEvent(ref, "AT_HUB", 3, { hubCode: "KDY" });
    const both = await Promise.all([send(ev2), send(ev2)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 200]);
    expect(await db.webhookEvent.count({ where: { eventId: { in: [ev.eventId, ev2.eventId] } } })).toBe(2);
    expect(await db.deliveryEvent.count({ where: { orderId: order.id, status: "AT_HUB" } })).toBe(1);
  });

  it("orders by sequence: an older event becomes history (STALE), never the current status", async () => {
    const { order, ref } = await bookedOrder();
    await send(parcelEvent(ref, "PICKED_UP", 2));
    await send(parcelEvent(ref, "IN_TRANSIT", 4));
    expect((await send(parcelEvent(ref, "AT_HUB", 3))).body).toMatchObject({ result: "STALE" });
    expect((await db.order.findUniqueOrThrow({ where: { id: order.id } })).deliveryStatus).toBe("IN_TRANSIT");
    // A different event ID claiming an already-recorded sequence is an anomaly
    expect((await send(parcelEvent(ref, "AT_HUB", 4))).body).toMatchObject({ result: "ANOMALY" });
  });

  it("unknown statuses are kept as UNKNOWN + raw value; failed attempt and return paths map correctly", async () => {
    const { order, ref } = await bookedOrder();
    expect((await send(parcelEvent(ref, "PARKED", 2))).body).toMatchObject({ result: "UNKNOWN_STATUS" });
    let o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o).toMatchObject({ deliveryStatus: "UNKNOWN", deliveryStatusRaw: "PARKED", status: "CONFIRMED" });
    await send(parcelEvent(ref, "OUT_FOR_DELIVERY", 3, { attempt: 1 }));
    await send(parcelEvent(ref, "DELIVERY_ATTEMPT_FAILED", 4, { attempt: 1, failureReasonCode: "RECIPIENT_UNAVAILABLE" }));
    o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o).toMatchObject({ deliveryStatus: "DELIVERY_ATTEMPT_FAILED", status: "CONFIRMED", deliveryAttempt: 1 });
    await send(parcelEvent(ref, "RETURNING", 5));
    await send(parcelEvent(ref, "RETURNED", 6));
    o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o).toMatchObject({ deliveryStatus: "RETURNED", status: "RETURNED" });
  });

  it("a webhook can arrive before the create response; the response then fills only what's empty", async () => {
    const { order, ref } = await bookedOrder(false);
    const parcelId = "11111111-2222-4333-8444-555555555555";
    const res = await send(parcelEvent({ ...ref, parcelId, tracking: "SDWEBHOOK001" }, "PICKED_UP", 2));
    expect(res.body).toMatchObject({ result: "PROCESSED" });
    const o = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(o).toMatchObject({ swiftdropParcelId: parcelId, trackingNumber: "SDWEBHOOK001", deliveryStatus: "PICKED_UP", status: "CONFIRMED" });
    // A later send is skipped (IDs present); a create response naming ANOTHER parcel is an anomaly, nothing applied
    expect(await sendOrderToSwiftDrop(order.id, { force: true })).toMatchObject({ ok: true, skipped: "already_booked" });
    const r = await applyCreateResponse(order.id, {
      id: "different-parcel", merchantOrderReference: ref.ref, trackingNumber: "SDOTHER00001", status: "CREATED",
      fee: { amount: "999.00", currency: "LKR" }, createdAt: "", httpStatus: 200,
    }, "CREATE_200_REPLAY");
    expect(r.ok).toBe(false);
    const after = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(after).toMatchObject({ swiftdropParcelId: parcelId, trackingNumber: "SDWEBHOOK001", deliveryStatus: "PICKED_UP", lastSyncErrorKind: "anomaly" });
    expect(after.carrierFeeAmount).toBeNull();
  });

  it("parcel ID mismatch → ANOMALY; foreign reference → 200 FOREIGN_REFERENCE; our prefix but unknown order → 500", async () => {
    const { ref } = await bookedOrder();
    expect((await send(parcelEvent({ ...ref, parcelId: "other-parcel" }, "PICKED_UP", 2))).body).toMatchObject({ result: "ANOMALY" });
    expect((await send(parcelEvent({ ref: "OTHERSHOP-1", parcelId: "p", tracking: "SDX" }, "PICKED_UP", 2))).body).toMatchObject({ result: "FOREIGN_REFERENCE" });
    expect((await send(parcelEvent({ ref: "SLKTEST-99999", parcelId: "p2", tracking: "SDY" }, "PICKED_UP", 2))).status).toBe(500);
    expect(await db.webhookEvent.count({ where: { result: "ORDER_NOT_FOUND", eventId: null } })).toBe(1);
  });

  it("a held order lock answers 503 within the deadline and nothing is claimed; the retry then applies", async () => {
    const { order, ref } = await bookedOrder();
    const ev = parcelEvent(ref, "PICKED_UP", 2);
    let release!: () => void;
    const held = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${order.id} FOR UPDATE`;
      await new Promise<void>((r) => { release = r; });
    }, { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 200));
    const started = Date.now();
    const res = await send(ev);
    expect(res.status).toBe(503);
    expect(Date.now() - started).toBeLessThan(6_500);
    expect(await db.webhookEvent.count({ where: { eventId: ev.eventId } })).toBe(0);
    release();
    await held;
    expect((await send(ev)).body).toMatchObject({ result: "PROCESSED" });
  });
});

describe.skipIf(!hasDb)("public tracking by tracking number", () => {
  beforeEach(resetDb);

  it("finds the order by tracking number only; the DTO carries no personal details", async () => {
    const { findByTrackingNumber } = await import("@/lib/tracking-lookup");
    const { toStatusDTO } = await import("@/lib/tracking");
    const { order } = await bookedOrder();
    const found = await findByTrackingNumber(order.trackingNumber!.toLowerCase());
    expect(found?.id).toBe(order.id);
    const json = JSON.stringify(toStatusDTO(found!));
    for (const pii of ["Nimal", "5 Hill Rd", "+94771234567", "nimal@example.com", "12999"]) expect(json).not.toContain(pii);
    expect(await findByTrackingNumber(String(order.orderNumber))).toBeNull();
  });
});
