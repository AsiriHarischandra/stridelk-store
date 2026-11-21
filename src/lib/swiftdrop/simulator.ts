import { randomUUID } from "crypto";
import { signWebhook } from "./signature";
import type { SwiftDropStatus } from "./types";

/** Mock courier: the normal next step after each status (SwiftDrop's lifecycle, plan 6). */
const NEXT: Partial<Record<string, SwiftDropStatus>> = {
  CREATED: "PICKED_UP",
  PICKED_UP: "AT_HUB",
  AT_HUB: "IN_TRANSIT",
  IN_TRANSIT: "OUT_FOR_DELIVERY",
  OUT_FOR_DELIVERY: "DELIVERED",
  DELIVERY_ATTEMPT_FAILED: "OUT_FOR_DELIVERY",
  RETURNING: "RETURNED",
};

export function nextMockStatus(current: string | null): SwiftDropStatus | null {
  return current ? NEXT[current] ?? null : null;
}

export type SimAction = "next" | "fail_attempt" | "return" | "cancel" | "lost";

/** Which status an admin simulator action produces from the current one (null = not possible). */
export function simulatedStatus(action: SimAction, current: string | null): SwiftDropStatus | null {
  switch (action) {
    case "next": return nextMockStatus(current);
    case "fail_attempt": return current === "OUT_FOR_DELIVERY" ? "DELIVERY_ATTEMPT_FAILED" : null;
    case "return": return current === "DELIVERY_ATTEMPT_FAILED" || current === "AT_HUB" ? "RETURNING" : null;
    case "cancel": return current === "CREATED" ? "CANCELLED" : null;
    case "lost": return current && !["CREATED", "DELIVERED", "RETURNED", "CANCELLED", "FAILED"].includes(current) ? "FAILED" : null;
  }
}

export function mockWebhookUrl() {
  return process.env.MOCK_WEBHOOK_URL
    ?? `${process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"}/api/webhooks/swiftdrop`;
}

type SimOrder = {
  merchantOrderReference: string; parcelId: string; trackingNumber: string;
  deliveryStatus: string | null; deliverySequence: number; deliveryAttempt: number | null; districtCode: string;
};

/** Builds a parcel.status-changed event exactly like SwiftDrop (ParcelStatusChanged.java, schema version 1). */
export function buildParcelEvent(order: SimOrder, status: string, sequence: number) {
  const attempt = status === "OUT_FOR_DELIVERY" ? (order.deliveryAttempt ?? 0) + 1
    : status === "DELIVERY_ATTEMPT_FAILED" ? order.deliveryAttempt ?? 1
    : null;
  return {
    eventId: randomUUID(),
    eventType: "parcel.status-changed",
    schemaVersion: 1,
    occurredAt: new Date().toISOString(),
    producer: "delivery",
    data: {
      parcelId: order.parcelId,
      trackingNumber: order.trackingNumber,
      previousStatus: order.deliveryStatus,
      newStatus: status,
      sequence,
      source: "MERCHANT",
      ownerCustomerId: null,
      ownerMerchantId: "00000000-0000-0000-0000-000000000000",
      merchantOrderReference: order.merchantOrderReference,
      failureReasonCode: status === "DELIVERY_ATTEMPT_FAILED" ? "RECIPIENT_UNAVAILABLE" : status === "FAILED" ? "DAMAGED" : null,
      hubCode: status === "AT_HUB" || status === "IN_TRANSIT" ? order.districtCode : null,
      attempt,
    },
  };
}

/** Signs and POSTs an event to our own webhook endpoint, exactly like SwiftDrop's WebhookSender. */
export async function postSignedEvent(event: { eventId: string; eventType: string }, opts: { url?: string; secret?: string; badSignature?: boolean } = {}) {
  const secret = opts.secret ?? process.env.SWIFTDROP_WEBHOOK_SECRET;
  if (!secret) throw new Error("SWIFTDROP_WEBHOOK_SECRET is not set");
  const body = Buffer.from(JSON.stringify(event), "utf8");
  const ts = Math.floor(Date.now() / 1000);
  const res = await fetch(opts.url ?? mockWebhookUrl(), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-SwiftDrop-Event-Id": event.eventId,
      "X-SwiftDrop-Event-Type": event.eventType,
      "X-SwiftDrop-Timestamp": String(ts),
      "X-SwiftDrop-Signature": opts.badSignature ? "v1=" + "0".repeat(64) : signWebhook(body, ts, secret),
    },
    body,
    cache: "no-store",
  });
  return { status: res.status, text: await res.text() };
}

export async function sendMockWebhook(order: SimOrder, status: SwiftDropStatus) {
  const res = await postSignedEvent(buildParcelEvent(order, status, order.deliverySequence + 1));
  if (res.status < 200 || res.status >= 300) throw new Error(`Webhook returned ${res.status}: ${res.text.slice(0, 200)}`);
}
