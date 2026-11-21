import type { DeliveryEvent, Order } from "@prisma/client";

export const POLL_MS = 10_000;

/** What the status API returns to customers: no fees beyond their own, no address, phone or internals. */
export type OrderStatusDTO = {
  orderNumber: number;
  status: string;
  deliveryStatus: string | null;
  deliveryStatusRaw: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  events: {
    id: string; status: string; statusRaw: string | null; hubCode: string | null; attempt: number | null;
    failureReasonCode: string | null; note: string | null; failureReason: string | null; occurredAt: string;
  }[];
  updatedAt: string;
};

export const FINAL_DELIVERY_STATUSES = ["DELIVERED", "RETURNED", "CANCELLED", "FAILED"];

export const isFinal = (d: { deliveryStatus: string | null }) =>
  d.deliveryStatus !== null && FINAL_DELIVERY_STATUSES.includes(d.deliveryStatus);

export function toStatusDTO(order: Order & { events: DeliveryEvent[] }): OrderStatusDTO {
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    deliveryStatus: order.deliveryStatus,
    deliveryStatusRaw: order.deliveryStatusRaw,
    trackingNumber: order.trackingNumber,
    trackingUrl: order.trackingUrl,
    events: order.events
      // AFTER_FINAL events are admin-only (plan 5.3, C); STALE ones are history and stay visible
      .filter((e) => e.disposition !== "AFTER_FINAL")
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.occurredAt.getTime() - b.occurredAt.getTime())
      .map((e) => ({
        id: e.id, status: e.status, statusRaw: e.statusRaw, hubCode: e.hubCode, attempt: e.attempt,
        failureReasonCode: e.failureReasonCode, note: e.note, failureReason: e.failureReason,
        occurredAt: e.occurredAt.toISOString(),
      })),
    updatedAt: order.updatedAt.toISOString(),
  };
}

const FAILURE_REASONS: Record<string, string> = {
  RECIPIENT_UNAVAILABLE: "Recipient not available",
  ADDRESS_NOT_FOUND: "Address not found",
  REFUSED: "Delivery refused",
  DAMAGED: "Parcel damaged",
  OTHER: "Other reason",
};
export const failureReasonText = (code: string | null) => (code ? FAILURE_REASONS[code] ?? code.replaceAll("_", " ").toLowerCase() : null);

const titleCase = (s: string) => s.toLowerCase().replaceAll("_", " ").replace(/^\w/, (c) => c.toUpperCase());

/** Customer-facing label for one event. */
export function eventLabel(e: { status: string; statusRaw: string | null; hubCode: string | null; attempt: number | null }): string {
  switch (e.status) {
    case "CREATED": return "Delivery booked with SwiftDrop";
    case "ASSIGNED": return "Courier assigned";
    case "PICKED_UP": return "Picked up from the StrideLK warehouse";
    case "AT_HUB": return e.hubCode ? `Arrived at the ${e.hubCode} hub` : "Arrived at a SwiftDrop hub";
    case "IN_TRANSIT": return e.hubCode ? `Left the ${e.hubCode} hub, in transit` : "In transit";
    case "OUT_FOR_DELIVERY": return e.attempt && e.attempt > 1 ? `Out for delivery (attempt ${e.attempt})` : "Out for delivery. Keep your phone nearby!";
    case "DELIVERY_ATTEMPT_FAILED": return e.attempt ? `Delivery attempt ${e.attempt} failed` : "Delivery attempt failed";
    case "DELIVERED": return "Delivered. Enjoy your new shoes!";
    case "RETURNING": return "Returning to the StrideLK warehouse";
    case "RETURNED": return "Returned to the StrideLK warehouse";
    case "CANCELLED": return "Delivery cancelled";
    case "FAILED": return "Delivery could not be completed";
    case "UNKNOWN": return `Update from SwiftDrop: ${titleCase(e.statusRaw ?? "unknown")}`;
    default: return titleCase(e.status);
  }
}

export type Milestone = { key: string; label: string; state: "done" | "current" | "upcoming" | "failed" };

/** Milestones of the normal journey; hub and attempt detail lives in the event list (repeats allowed). */
export function buildMilestones(d: OrderStatusDTO): Milestone[] {
  const order = ["BOOKED", "PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED"];
  const labels: Record<string, string> = {
    BOOKED: "Booked", PICKED_UP: "Picked up", IN_TRANSIT: "On the way", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered",
  };
  const stepOf = (s: string | null): number => {
    switch (s) {
      case "CREATED": case "ASSIGNED": return 0;
      case "PICKED_UP": return 1;
      case "AT_HUB": case "IN_TRANSIT": case "RETURNING": return 2;
      case "OUT_FOR_DELIVERY": case "DELIVERY_ATTEMPT_FAILED": return 3;
      case "DELIVERED": return 4;
      default: return -1;
    }
  };
  const reachedFromEvents = Math.max(-1, ...d.events.map((e) => stepOf(e.status)));
  const reached = d.status === "DELIVERY_PENDING" ? -1 : Math.max(reachedFromEvents, stepOf(d.deliveryStatus), 0);
  const ended = ["RETURNED", "CANCELLED", "FAILED"].includes(d.deliveryStatus ?? "");
  const out: Milestone[] = order.map((key, i) => ({
    key,
    label: labels[key],
    state: i < reached || (i === reached && d.deliveryStatus === "DELIVERED") ? "done" : i === reached && !ended ? "current" : "upcoming",
  }));
  if (ended) {
    out.splice(Math.max(reached + 1, 1), out.length, {
      key: d.deliveryStatus!, label: d.deliveryStatus === "RETURNED" ? "Returned" : d.deliveryStatus === "CANCELLED" ? "Cancelled" : "Not delivered", state: "failed",
    });
    if (reached >= 0 && out[reached]) out[reached].state = "done";
  }
  return out;
}

export function statusBadge(status: string, deliveryStatus: string | null) {
  if (status === "DELIVERY_PENDING") return { label: "Booking delivery", cls: "bg-amber-100 text-amber-800" };
  switch (deliveryStatus) {
    case "DELIVERED": return { label: "Delivered", cls: "bg-green-100 text-green-800" };
    case "FAILED": return { label: "Not delivered", cls: "bg-red-100 text-red-700" };
    case "RETURNED": return { label: "Returned", cls: "bg-gray-200 text-gray-800" };
    case "CANCELLED": return { label: "Cancelled", cls: "bg-gray-200 text-gray-800" };
    case "DELIVERY_ATTEMPT_FAILED": return { label: "Attempt failed", cls: "bg-red-100 text-red-700" };
    case "OUT_FOR_DELIVERY": return { label: "Out for delivery", cls: "bg-orange-100 text-orange-800" };
    case "UNKNOWN": return { label: "Update from SwiftDrop", cls: "bg-blue-100 text-blue-800" };
    default: return { label: titleCase(deliveryStatus ?? "Confirmed"), cls: "bg-blue-100 text-blue-800" };
  }
}
