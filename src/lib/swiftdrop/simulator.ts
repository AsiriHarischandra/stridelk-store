import { randomUUID } from "crypto";
import { signWebhook } from "./signature";
import type { DeliveryStatus } from "./types";

const NEXT: Partial<Record<DeliveryStatus, DeliveryStatus>> = {
  CREATED: "ASSIGNED",
  ASSIGNED: "PICKED_UP",
  PICKED_UP: "IN_TRANSIT",
  IN_TRANSIT: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED",
};

export function nextMockStatus(current: string | null): DeliveryStatus | null {
  return current ? NEXT[current as DeliveryStatus] ?? null : null;
}

const NOTES: Record<DeliveryStatus, (district: string) => string> = {
  CREATED: () => "Order received by SwiftDrop",
  ASSIGNED: () => "Courier assigned: Kasun Perera (Colombo hub)",
  PICKED_UP: () => "Picked up from StrideLK Warehouse",
  IN_TRANSIT: (d) => `In transit to the ${d} hub`,
  OUT_FOR_DELIVERY: () => "Out for delivery with courier Kasun",
  DELIVERED: () => "Delivered. Cash collected (COD)",
  FAILED: () => "Delivery attempt failed",
};

export function mockWebhookUrl() {
  return process.env.MOCK_WEBHOOK_URL
    ?? `${process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"}/api/webhooks/swiftdrop`;
}

type SimOrder = { orderNumber: number; trackingNumber: string; deliveryStatus: string | null; district: string };

/** Builds, signs and POSTs a webhook exactly like SwiftDrop would. */
export async function sendMockWebhook(order: SimOrder, status: DeliveryStatus, failureReason?: string) {
  const secret = process.env.SWIFTDROP_WEBHOOK_SECRET;
  if (!secret) throw new Error("SWIFTDROP_WEBHOOK_SECRET is not set");

  const body = JSON.stringify({
    eventId: `evt_mock_${randomUUID()}`,
    type: "parcel.status_changed",
    occurredAt: new Date().toISOString(),
    data: {
      trackingNumber: order.trackingNumber,
      externalOrderRef: String(order.orderNumber),
      status,
      previousStatus: order.deliveryStatus,
      note: NOTES[status](order.district),
      failureReason: status === "FAILED" ? failureReason ?? "Customer not available" : null,
    },
  });
  const timestamp = String(Math.floor(Date.now() / 1000));

  const res = await fetch(mockWebhookUrl(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-SwiftDrop-Event": "parcel.status_changed",
      "X-SwiftDrop-Delivery-Id": `dlv_mock_${randomUUID()}`,
      "X-SwiftDrop-Timestamp": timestamp,
      "X-SwiftDrop-Signature": signWebhook(body, timestamp, secret),
    },
    body,
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Webhook returned ${res.status}: ${await res.text()}`);
}