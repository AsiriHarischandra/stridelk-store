import type { DeliveryEvent, Order } from "@prisma/client";

export const POLL_MS = 10_000;

/** What the status API returns (Dates as ISO strings, no address or phone) */
export type OrderStatusDTO = {
  orderNumber: number;
  status: string;               // DELIVERY_PENDING | CONFIRMED | DELIVERED | FAILED
  deliveryStatus: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  events: { id: string; status: string; note: string | null; failureReason: string | null; occurredAt: string }[];
  updatedAt: string;
};

export function toStatusDTO(order: Order & { events: DeliveryEvent[] }): OrderStatusDTO {
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    deliveryStatus: order.deliveryStatus,
    trackingNumber: order.trackingNumber,
    trackingUrl: order.trackingUrl,
    events: [...order.events]
      .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())
      .map((e) => ({
        id: e.id, status: e.status, note: e.note, failureReason: e.failureReason,
        occurredAt: e.occurredAt.toISOString(),
      })),
    updatedAt: order.updatedAt.toISOString(),
  };
}

export const isFinal = (d: { deliveryStatus: string | null }) =>
  d.deliveryStatus === "DELIVERED" || d.deliveryStatus === "FAILED";

const MAIN_STEPS = ["CREATED", "ASSIGNED", "PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY"];

const STEP_LABELS: Record<string, string> = {
  CREATED: "Order received by SwiftDrop",
  ASSIGNED: "Courier assigned",
  PICKED_UP: "Picked up from the StrideLK warehouse",
  IN_TRANSIT: "On the way to your district",
  OUT_FOR_DELIVERY: "Out for delivery. Keep your phone nearby!",
  DELIVERED: "Delivered. Enjoy your new shoes!",
  FAILED: "Delivery failed",
};

export type TimelineStep = {
  status: string;
  label: string;
  state: "done" | "current" | "upcoming" | "failed";
  at?: string;
  note?: string | null;
  failureReason?: string | null;
};

export function buildTimeline(d: OrderStatusDTO): TimelineStep[] {
  const failed = d.deliveryStatus === "FAILED";
  const delivered = d.deliveryStatus === "DELIVERED";
  const steps = [...MAIN_STEPS, failed ? "FAILED" : "DELIVERED"];

  const latest = new Map<string, OrderStatusDTO["events"][number]>();
  // keep the first event per status
  for (const e of d.events) if (!latest.has(e.status)) latest.set(e.status, e); 
  let reached = -1;
  steps.forEach((s, i) => {
    if (latest.has(s) || s === d.deliveryStatus) reached = Math.max(reached, i);
  });

  return steps.map((status, i) => {
    const ev = latest.get(status);
    let state: TimelineStep["state"];
    if (i < reached) state = failed && !ev ? "upcoming" : "done"; // if a webhook was missed, show the step as done anyway
    else if (i === reached) state = failed ? "failed" : delivered ? "done" : "current";
    else state = "upcoming";
    return { status, label: STEP_LABELS[status], state, at: ev?.occurredAt, note: ev?.note, failureReason: ev?.failureReason };
  });
}

export function statusBadge(status: string, deliveryStatus: string | null) {
  if (status === "DELIVERY_PENDING") return { label: "Booking delivery", cls: "bg-amber-100 text-amber-800" };
  switch (deliveryStatus) {
    case "DELIVERED": return { label: "Delivered", cls: "bg-green-100 text-green-800" };
    case "FAILED": return { label: "Delivery failed", cls: "bg-red-100 text-red-700" };
    case "OUT_FOR_DELIVERY": return { label: "Out for delivery", cls: "bg-orange-100 text-orange-800" };
    default: return { label: (deliveryStatus ?? "Confirmed").replaceAll("_", " "), cls: "bg-blue-100 text-blue-800" };
  }
}