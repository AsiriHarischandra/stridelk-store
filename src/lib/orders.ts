import { Prisma, type Order, type OrderItem } from "@prisma/client";
import { db } from "@/lib/db";
import { applyCreateResponse, applyReconcileResult, type FeeSource } from "./swiftdrop/apply";
import {
  currentMode, getSwiftDropClient, liveBookingPermitted, liveConfigIssues,
} from "./swiftdrop/client";
import { pickupZone, recordBookingEvidence } from "./swiftdrop/zones";
import { SwiftDropError, type MerchantOrderRequest, type OrderAddress } from "./swiftdrop/types";

/** Orders whose latest attempt started less than this long ago (and has no result) are "in flight". */
export const IN_FLIGHT_MS = 60_000;

export type BookingKind =
  | "unavailable" | "auth" | "invalid" | "conflict" | "not_found" | "paused" | "config" | "anomaly" | "mode_mismatch";

export type SendResult =
  | { ok: true; order: Order; feeRecorded: boolean; skipped?: "already_booked" }
  | { ok: false; kind: BookingKind | "in_flight"; error: string };

/** The store's pickup contact (plan 4.6). The phone must be E.164; the zone comes from pickupZone(). */
export function storePickup(zoneId: string): OrderAddress {
  return {
    contactName: (process.env.STORE_PICKUP_NAME ?? "StrideLK Warehouse").slice(0, 200),
    phone: process.env.STORE_PICKUP_PHONE ?? "+94110000000",
    line1: (process.env.STORE_PICKUP_LINE1 ?? "12 Warehouse Rd").slice(0, 200),
    city: (process.env.STORE_PICKUP_CITY ?? "Colombo 10").slice(0, 100),
    zoneId,
  };
}

/**
 * Builds the SwiftDrop request body (MerchantOrderRequest.java): exactly these keys, no fee, no personal data
 * in the description. Called only when no canonical body is stored yet (first send, or after a remap).
 */
export function buildCreateOrderRequest(
  order: Pick<Order, "orderNumber" | "merchantOrderReference" | "customerName" | "phone" | "line1" | "line2" | "city" | "swiftdropZoneId" | "parcelSize" | "weightGrams" | "weightKg">
    & { items: Pick<OrderItem, "quantity">[] },
  pickupZoneId: string,
): MerchantOrderRequest {
  if (!order.merchantOrderReference) throw new Error("Order has no merchantOrderReference");
  if (!order.swiftdropZoneId) throw new Error("Order has no SwiftDrop zone");
  const pairs = order.items.reduce((s, i) => s + i.quantity, 0);
  const dropoff: OrderAddress = {
    contactName: order.customerName.slice(0, 200),
    phone: order.phone,
    line1: order.line1.slice(0, 200),
    city: order.city.slice(0, 100),
    zoneId: order.swiftdropZoneId,
  };
  if (order.line2) dropoff.line2 = order.line2.slice(0, 200);
  return {
    merchantOrderReference: order.merchantOrderReference,
    pickup: storePickup(pickupZoneId),
    dropoff,
    size: order.parcelSize,
    weightGrams: order.weightGrams ?? Math.round(order.weightKg * 1000),
    description: `Shoes x${pairs} (StrideLK order #${order.orderNumber})`.slice(0, 200),
  };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 500);

async function recordFailure(orderId: string, kind: BookingKind, error: string) {
  await db.order.update({ where: { id: orderId }, data: { lastSyncErrorKind: kind, lastSyncError: error.slice(0, 500) } });
}

/**
 * Books an order with SwiftDrop (plan 4.3 step 5, 4.6). Safe to call many times and concurrently:
 * the merchant reference is idempotent in SwiftDrop, the stored canonical body is sent byte-for-byte, and the
 * response is applied fill-empty under the order row lock. Never throws for SwiftDrop errors; the order stays
 * DELIVERY_PENDING with an error kind.
 */
export async function sendOrderToSwiftDrop(orderId: string, opts: { force?: boolean } = {}): Promise<SendResult> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) throw new Error(`Order ${orderId} not found`);
  if (order.swiftdropParcelId || order.trackingNumber) return { ok: true, order, feeRecorded: false, skipped: "already_booked" };

  const mode = currentMode();
  const orderMode = order.swiftdropMode ?? "mock"; // legacy NULL = mock (decision 3)
  if (orderMode !== mode) {
    const err = `Order is a ${orderMode} order; the running mode is ${mode}`;
    await recordFailure(order.id, "mode_mismatch", err);
    return { ok: false, kind: "mode_mismatch", error: err };
  }
  if (!order.merchantOrderReference || !order.swiftdropZoneId) {
    const err = "Pre-integration order (no SwiftDrop reference or zone); it can't be booked with the new contract";
    await recordFailure(order.id, "config", err);
    return { ok: false, kind: "config", error: err };
  }
  if (process.env.SWIFTDROP_BOOKING_PAUSED === "true") {
    await recordFailure(order.id, "paused", "Booking is paused (SWIFTDROP_BOOKING_PAUSED)");
    return { ok: false, kind: "paused", error: "Booking is paused" };
  }
  if (mode === "live") {
    const issues = liveConfigIssues();
    if (!liveBookingPermitted()) issues.push("live booking not enabled in this build (LIVE_BOOKING_ALLOWED)");
    if (issues.length) {
      await recordFailure(order.id, "config", issues.join("; "));
      return { ok: false, kind: "config", error: issues.join("; ") };
    }
  }
  // In flight: another attempt started < 60 s ago and has no result yet
  if (!opts.force && order.lastSyncAt && order.lastSyncErrorKind === null
    && Date.now() - order.lastSyncAt.getTime() < IN_FLIGHT_MS && order.syncAttempts > 0) {
    return { ok: false, kind: "in_flight", error: "A booking attempt is already in progress" };
  }

  const zone = await db.swiftDropZone.findUnique({ where: { id: order.swiftdropZoneId } });
  if (!zone || zone.source !== mode || zone.hubId !== order.swiftdropHubId) {
    const err = "The order's zone is not a zone of its hub in the running mode";
    await recordFailure(order.id, "config", err);
    return { ok: false, kind: "config", error: err };
  }

  let body = order.swiftdropBookingPayload as MerchantOrderRequest | null;
  if (!body) {
    const pickup = await pickupZone();
    if (!pickup.ok) {
      await recordFailure(order.id, "config", pickup.error);
      return { ok: false, kind: "config", error: pickup.error };
    }
    body = buildCreateOrderRequest(order, pickup.zone.id);
  }

  // Mark the attempt start (and freeze the canonical body) BEFORE the HTTP call; never inside a transaction with it
  const marked = await db.order.update({
    where: { id: order.id },
    data: {
      lastSyncAt: new Date(),
      syncAttempts: { increment: 1 },
      lastSyncErrorKind: null,
      ...(order.swiftdropBookingPayload ? {} : { swiftdropBookingPayload: body as unknown as Prisma.InputJsonValue }),
    },
    select: { swiftdropBookingPayload: true },
  });
  // Send what was STORED (jsonb normalises key order), so the first send and every later one are identical
  const canonical = marked.swiftdropBookingPayload as unknown as MerchantOrderRequest;

  try {
    const res = await getSwiftDropClient().createOrder(canonical);
    const applied = await applyCreateResponse(order.id, res, res.httpStatus === 201 ? "CREATE_201" : "CREATE_200_REPLAY");
    await recordBookingEvidence(order.swiftdropZoneId, "BOOKED");
    if (!applied.ok) return { ok: false, kind: "anomaly", error: applied.anomaly };
    return { ok: true, order: applied.order, feeRecorded: applied.feeRecorded };
  } catch (e) {
    const kind: BookingKind = e instanceof SwiftDropError
      ? (e.kind === "not_found" ? "invalid" : e.kind) as BookingKind
      : "unavailable";
    let err = message(e);
    if (e instanceof SwiftDropError && e.invalidFields?.length) err += ` [invalidFields: ${e.invalidFields.join(", ")}]`;
    if (e instanceof SwiftDropError && e.kind === "conflict" && /drop-?off/i.test(e.message)) {
      await recordBookingEvidence(order.swiftdropZoneId, "REJECTED_409");
    }
    console.error(`[swiftdrop] booking failed for #${order.orderNumber} (${kind}): ${err}`);
    await recordFailure(order.id, kind, err);
    return { ok: false, kind, error: err };
  }
}

/**
 * The guarded replay (plan 9.5.5): re-sends EXACTLY the stored body for an order whose parcel is known, to
 * read the fee SwiftDrop stored at creation. Refused without a stored parcel ID, which is the guard against
 * booking a real delivery by accident. A 201 here is a critical anomaly.
 */
export async function replayForActualFee(orderId: string, source: Extract<FeeSource, "REPLAY_AUTO" | "REPLAY_ADMIN">, adminUserId?: string)
  : Promise<{ ok: true; feeRecorded: boolean } | { ok: false; error: string; critical?: boolean }> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return { ok: false, error: "Order not found" };
  if (order.carrierFeeAmount !== null) return { ok: true, feeRecorded: false };
  if (!order.swiftdropParcelId) return { ok: false, error: "Refused: no SwiftDrop parcel is known for this order (a replay could book a new delivery)" };
  if (!order.swiftdropBookingPayload) return { ok: false, error: "Refused: no stored booking request for this order" };
  const mode = currentMode();
  if ((order.swiftdropMode ?? "mock") !== mode) return { ok: false, error: `Refused: ${order.swiftdropMode ?? "legacy"} order in ${mode} mode` };
  if (mode === "live" && !liveBookingPermitted()) return { ok: false, error: "Refused: live booking is not enabled in this build" };

  try {
    const res = await getSwiftDropClient().createOrder(order.swiftdropBookingPayload as unknown as MerchantOrderRequest);
    if (res.httpStatus === 201) {
      const err = `CRITICAL: replay for #${order.orderNumber} created a NEW SwiftDrop parcel ${res.id}; nothing applied`;
      console.error(`[swiftdrop] CRITICAL replay-created ${err}`);
      await recordFailure(order.id, "anomaly", err);
      return { ok: false, error: err, critical: true };
    }
    const applied = await applyCreateResponse(order.id, res, source, adminUserId);
    if (!applied.ok) return { ok: false, error: applied.anomaly };
    return { ok: true, feeRecorded: applied.feeRecorded };
  } catch (e) {
    return { ok: false, error: `Fee not retrieved: ${message(e)}` };
  }
}

/**
 * Reconcile (plan 4.6): GET by reference. 200 → IDs and status applied (no fee), then one automatic guarded
 * replay if the fee is unknown. 404 → kind not_found (certainly no parcel; eligible for resend or remap).
 */
export async function reconcileOrder(orderId: string): Promise<{ ok: boolean; message: string }> {
  const order = await db.order.findUnique({ where: { id: orderId } });
  if (!order) return { ok: false, message: "Order not found" };
  if (!order.merchantOrderReference) return { ok: false, message: "Pre-integration order: nothing to reconcile" };
  if ((order.swiftdropMode ?? "mock") !== currentMode()) return { ok: false, message: "Order belongs to the other mode" };
  try {
    const found = await getSwiftDropClient().getOrder(order.merchantOrderReference);
    const applied = await applyReconcileResult(order.id, found);
    if (!applied.ok) return { ok: false, message: applied.anomaly };
    if (applied.order.carrierFeeAmount === null) {
      const fee = await replayForActualFee(order.id, "REPLAY_AUTO");
      return { ok: true, message: fee.ok ? "Parcel found in SwiftDrop; fee recorded" : `Parcel found in SwiftDrop; ${fee.error}` };
    }
    return { ok: true, message: "Parcel found in SwiftDrop" };
  } catch (e) {
    if (e instanceof SwiftDropError && e.kind === "not_found") {
      await recordFailure(order.id, "not_found", "SwiftDrop has no parcel for this reference");
      return { ok: true, message: "SwiftDrop has no parcel for this order (safe to resend or remap)" };
    }
    return { ok: false, message: `Reconcile failed: ${message(e)}` };
  }
}

/** Derived booking state (plan 4.3.2, 12.2). */
export type BookingState = "booked" | "in_flight" | "ambiguous" | "not_attempted" | BookingKind;

export function bookingState(o: Pick<Order, "swiftdropParcelId" | "trackingNumber" | "lastSyncAt" | "lastSyncErrorKind" | "syncAttempts">, now = Date.now()): BookingState {
  if (o.swiftdropParcelId || o.trackingNumber) return "booked";
  if (o.lastSyncErrorKind) return o.lastSyncErrorKind as BookingKind;
  if (!o.lastSyncAt || o.syncAttempts === 0) return "not_attempted";
  return now - o.lastSyncAt.getTime() < IN_FLIGHT_MS ? "in_flight" : "ambiguous";
}

/** Retry-all and resend eligibility (plan 12.2). */
export function canAutoRetry(state: BookingState): boolean {
  return ["not_attempted", "ambiguous", "unavailable", "not_found", "paused"].includes(state);
}

/** Manual resend additionally allows the states an admin has fixed (credentials, data, zone, configuration). */
export function canResend(state: BookingState): boolean {
  return canAutoRetry(state) || ["auth", "invalid", "conflict", "config"].includes(state);
}

/** Remap safety (plan 12.3): only states where SwiftDrop certainly has no parcel. */
export function canRemap(state: BookingState, invalidOnZone = false): boolean {
  if (["not_attempted", "paused", "conflict", "not_found", "auth", "config"].includes(state)) return true;
  return state === "invalid" && invalidOnZone;
}

export const RETRY_BATCH = 5;
export const RETRY_CONCURRENCY = 2;

/** Retry-all (plan 12.2): current mode, oldest first, ≤ 5 per run, ≤ 2 concurrent, within a time budget. */
export async function retryPendingOrders(budgetMs = Number(process.env.RETRY_TIME_BUDGET_MS ?? 20_000)) {
  const started = Date.now();
  const mode = currentMode();
  const candidates = await db.order.findMany({
    where: {
      status: "DELIVERY_PENDING",
      swiftdropParcelId: null,
      merchantOrderReference: { not: null },
      swiftdropMode: mode,
    },
    orderBy: { createdAt: "asc" },
    take: 50,
  });
  const eligible = candidates.filter((o) => canAutoRetry(bookingState(o))).slice(0, RETRY_BATCH);
  let sent = 0, failed = 0;
  let stop = false;
  const queue = [...eligible];
  const worker = async () => {
    while (!stop && queue.length && Date.now() - started < budgetMs) {
      const o = queue.shift()!;
      const r = await sendOrderToSwiftDrop(o.id, { force: true });
      if (r.ok) sent++;
      else {
        failed++;
        if (r.kind === "auth" || r.kind === "config") stop = true; // fixing these needs an admin
      }
    }
  };
  await Promise.all(Array.from({ length: RETRY_CONCURRENCY }, worker));
  return { eligible: eligible.length, sent, failed, stopped: stop };
}

/**
 * Routing remap (plan 12.3, D11): moves an unbooked order to another customer-selectable zone of the SAME hub.
 * The address, district and confirmed customer fee never change. Clears the stored body (none can exist with a
 * parcel; the trigger enforces it), so the next send uses the new zone.
 */
export async function remapOrderZone(orderId: string, zoneId: string): Promise<{ ok: boolean; message: string }> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order) return { ok: false, message: "Order not found" };
    const state = bookingState(order);
    const invalidOnZone = /zoneId/.test(order.lastSyncError ?? "");
    if (!canRemap(state, invalidOnZone)) {
      return { ok: false, message: state === "ambiguous" || state === "unavailable" || state === "in_flight"
        ? "A parcel may exist: reconcile first" : `Remap not allowed in state ${state}` };
    }
    const zone = await tx.swiftDropZone.findFirst({
      where: { id: zoneId, active: true, enabled: true, source: order.swiftdropMode ?? "mock", bookingEvidence: { not: "REJECTED_409" } },
    });
    if (!zone || zone.hubId !== order.swiftdropHubId) return { ok: false, message: "Target zone must be a selectable zone of the same hub" };
    if (zone.id === order.swiftdropZoneId) return { ok: false, message: "The order already uses this zone" };
    await tx.order.update({
      where: { id: orderId },
      data: {
        swiftdropZoneId: zone.id,
        swiftdropBookingPayload: Prisma.DbNull,
        // conflict / invalid-on-zone: the cause was the zone, so the order becomes eligible again ("not attempted")
        ...(state === "conflict" || state === "invalid" || state === "not_found"
          ? { lastSyncErrorKind: null, lastSyncAt: null, lastSyncError: `Remapped to zone ${zone.code}; ready to send` }
          : {}),
      },
    });
    return { ok: true, message: `Order #${order.orderNumber} moved to zone ${zone.code}` };
  });
}
