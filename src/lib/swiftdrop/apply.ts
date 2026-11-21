import { Prisma, type DeliveryStatus as DbDeliveryStatus, type Order, type OrderStatus } from "@prisma/client";
import { db } from "@/lib/db";
import { parseAmount } from "@/lib/decimal";
import { FINAL_STATUSES, isSwiftDropStatus, type CreateResult, type MerchantOrder } from "./types";

type Tx = Prisma.TransactionClient;

export type FeeSource = "CREATE_201" | "CREATE_200_REPLAY" | "REPLAY_AUTO" | "REPLAY_ADMIN";

/** Order.status that follows from a SwiftDrop delivery status (plan 6.1). */
export function orderStatusFor(delivery: string | null, current: OrderStatus): OrderStatus {
  switch (delivery) {
    case "DELIVERED": return "DELIVERED";
    case "RETURNED": return "RETURNED";
    case "CANCELLED": return "CANCELLED";
    case "FAILED": return "FAILED";
    default: return current === "DELIVERY_PENDING" || current === "CONFIRMED" ? "CONFIRMED" : current;
  }
}

/** Known status → the enum value; anything else → UNKNOWN (raw value kept separately). */
export function toDbStatus(raw: string): DbDeliveryStatus {
  return (isSwiftDropStatus(raw) ? raw : "UNKNOWN") as DbDeliveryStatus;
}

export const isFinalStatus = (s: string | null | undefined) => !!s && FINAL_STATUSES.includes(s);

/**
 * Runs fn in a short interactive transaction that first locks the order row (plan 4.4), with the same
 * lock and statement limits as the webhook path, so no apply can wait long on another.
 */
export async function withOrderLock<T>(orderId: string, fn: (tx: Tx, order: Order) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '1500ms'`);
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '2000ms'`);
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    return fn(tx, order);
  }, { timeout: 3500, maxWait: 1000 });
}

export type ApplyOutcome =
  | { ok: true; order: Order; feeRecorded: boolean }
  | { ok: false; anomaly: string; order: Order };

async function ensureBookedEvent(tx: Tx, orderId: string) {
  const has = await tx.deliveryEvent.findFirst({ where: { orderId, status: "CREATED" }, select: { id: true } });
  if (!has) {
    await tx.deliveryEvent.create({
      data: { orderId, status: "CREATED", sequence: null, disposition: "APPLIED", note: "Delivery booked with SwiftDrop", occurredAt: new Date() },
    });
  }
}

/** The fields a create response / reconcile may set. deliveryFeeAmount and totalAmount are NEVER among them. */
type Fill = Pick<Prisma.OrderUncheckedUpdateInput,
  "swiftdropParcelId" | "trackingNumber" | "trackingUrl" | "status" | "deliveryStatus" | "deliveryStatusRaw"
  | "carrierFeeAmount" | "carrierFeeCurrency" | "carrierFeeSource" | "carrierFeeRecordedAt" | "carrierFeeRecordedByUserId"
  | "lastSyncError" | "lastSyncErrorKind">;

function trackingUrlFor(trackingNumber: string) {
  const base = process.env.SWIFTDROP_TRACKING_PAGE_URL;
  return base ? `${base.replace(/\/$/, "")}/track?code=${encodeURIComponent(trackingNumber)}` : null;
}

/** IDs + status fill rules shared by the create response and the reconcile result (fill-empty only). */
function idsAndStatus(order: Order, parcelId: string, trackingNumber: string, rawStatus: string): { fill: Fill } | { anomaly: string } {
  if (order.swiftdropParcelId && order.swiftdropParcelId !== parcelId) return { anomaly: "SwiftDrop returned a different parcel ID" };
  if (order.trackingNumber && order.trackingNumber !== trackingNumber) return { anomaly: "SwiftDrop returned a different tracking number" };
  const fill: Fill = {};
  if (!order.swiftdropParcelId) fill.swiftdropParcelId = parcelId;
  if (!order.trackingNumber) {
    fill.trackingNumber = trackingNumber;
    if (!order.trackingUrl) fill.trackingUrl = trackingUrlFor(trackingNumber);
  }
  if (order.status === "DELIVERY_PENDING") fill.status = "CONFIRMED";
  // Status from the response only if no webhook has been applied yet, and never past a final status
  if (order.deliverySequence === 0 && order.deliveryStatus === null && !isFinalStatus(order.deliveryStatus)) {
    fill.deliveryStatus = toDbStatus(rawStatus);
    fill.deliveryStatusRaw = rawStatus;
  }
  return { fill };
}

/**
 * Applies a create response (201, 200 replay, or a guarded replay) under the order row lock (plan 4.4, 9.5.5).
 * Parcel check first; the carrier fee is filled only if empty (write-once, any currency); the customer fee and
 * total are never touched.
 */
export async function applyCreateResponse(orderId: string, res: CreateResult, source: FeeSource, adminUserId?: string): Promise<ApplyOutcome> {
  return withOrderLock(orderId, async (tx, order) => {
    const r = idsAndStatus(order, res.id, res.trackingNumber, res.status);
    if ("anomaly" in r) {
      const o = await tx.order.update({ where: { id: orderId }, data: { lastSyncErrorKind: "anomaly", lastSyncError: r.anomaly } });
      return { ok: false as const, anomaly: r.anomaly, order: o };
    }
    const fill = r.fill;
    let feeRecorded = false;
    let anomaly: string | null = null;
    const amount = parseAmount(res.fee.amount);
    if (!amount) {
      anomaly = `Unparsable SwiftDrop fee "${String(res.fee.amount).slice(0, 20)}"`;
    } else if (order.carrierFeeAmount === null) {
      fill.carrierFeeAmount = amount;
      fill.carrierFeeCurrency = String(res.fee.currency).slice(0, 10);
      fill.carrierFeeSource = source;
      fill.carrierFeeRecordedAt = new Date();
      fill.carrierFeeRecordedByUserId = adminUserId ?? null;
      feeRecorded = true;
    } else if (!order.carrierFeeAmount.equals(amount) || order.carrierFeeCurrency !== res.fee.currency) {
      anomaly = "SwiftDrop returned a different fee than the one recorded";
    }
    if (anomaly) { fill.lastSyncErrorKind = "anomaly"; fill.lastSyncError = anomaly; }
    else if (order.lastSyncErrorKind !== "anomaly") { fill.lastSyncErrorKind = null; fill.lastSyncError = null; }

    const updated = await tx.order.update({ where: { id: orderId }, data: fill });
    await ensureBookedEvent(tx, orderId);
    return anomaly ? { ok: false as const, anomaly, order: updated } : { ok: true as const, order: updated, feeRecorded };
  });
}

/** Applies a reconcile result (GET: IDs and status, no fee). */
export async function applyReconcileResult(orderId: string, o: MerchantOrder): Promise<ApplyOutcome> {
  return withOrderLock(orderId, async (tx, order) => {
    const r = idsAndStatus(order, o.id, o.trackingNumber, o.status);
    if ("anomaly" in r) {
      const u = await tx.order.update({ where: { id: orderId }, data: { lastSyncErrorKind: "anomaly", lastSyncError: r.anomaly } });
      return { ok: false as const, anomaly: r.anomaly, order: u };
    }
    const fill = r.fill;
    if (order.lastSyncErrorKind !== "anomaly") { fill.lastSyncErrorKind = null; fill.lastSyncError = null; }
    const updated = await tx.order.update({ where: { id: orderId }, data: fill });
    await ensureBookedEvent(tx, orderId);
    return { ok: true as const, order: updated, feeRecorded: false };
  });
}
