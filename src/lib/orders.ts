import type { Order, OrderItem } from "@prisma/client";
import { db } from "./db";
import { getSwiftDropClient } from "./swiftdrop/client"; 

import { mockQuote } from "./swiftdrop/fees";
import { parcelFor } from "./swiftdrop/parcel";
import {
  DELIVERY_STATUSES,
  type CreateOrderRequest, type DeliveryStatus, type DeliveryType, type SwiftDropAddress,
} from "./swiftdrop/types";

export function storePickup(): SwiftDropAddress {
  return {
    contactName: process.env.STORE_PICKUP_NAME ?? "StrideLK Warehouse",
    contactPhone: process.env.STORE_PICKUP_PHONE ?? "+94110000000",
    line1: process.env.STORE_PICKUP_LINE1 ?? "12 Warehouse Rd",
    city: process.env.STORE_PICKUP_CITY ?? "Colombo 10",
    district: process.env.STORE_PICKUP_DISTRICT ?? "Colombo",
  };
}

/** Delivery fee for N pairs to a district. Falls back to the fixed table if SwiftDrop's quote fails. */
export async function quoteDelivery(toDistrict: string, deliveryType: DeliveryType, pairs: number) {
  const { weightKg, size } = parcelFor(pairs);
  const req = { fromDistrict: storePickup().district, toDistrict, weightKg, size, deliveryType };
  try {
    const q = await getSwiftDropClient().quote(req);
    return { ...q, weightKg, size };
  } catch (e) {
    console.error("[swiftdrop] quote failed, using fallback table:", e);
    return { fee: mockQuote(req), currency: "LKR" as const, source: "fallback" as const, weightKg, size };
  }
}

export function buildCreateOrderRequest(order: Order & { items: OrderItem[] }): CreateOrderRequest {
  const pairs = order.items.reduce((s, i) => s + i.quantity, 0);
  return {
    externalOrderRef: String(order.orderNumber),
    pickup: storePickup(),
    dropoff: {
      contactName: order.customerName,
      contactPhone: order.phone,
      line1: [order.line1, order.line2].filter(Boolean).join(", "),
      city: order.city,
      district: order.district,
    },
    parcel: {
      weightKg: order.weightKg,
      size: order.parcelSize,
      deliveryType: order.deliveryType,
      description: `Shoes x${pairs} (StrideLK order #${order.orderNumber})`,
    },
  };
}

/**
 * Sends an order to SwiftDrop. Safe to call many times:
 * - already has a tracking number → does nothing
 * - Idempotency-Key = order.id → SwiftDrop never creates a duplicate parcel
 * Never throws for SwiftDrop errors: on failure the order stays DELIVERY_PENDING.
 */
export async function sendOrderToSwiftDrop(orderId: string) {
  const order = await db.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) throw new Error(`Order ${orderId} not found`);
  if (order.trackingNumber) return { ok: true as const, order };

  try {
    const res = await getSwiftDropClient().createOrder(buildCreateOrderRequest(order), order.id);
    const status: DeliveryStatus = (DELIVERY_STATUSES as readonly string[]).includes(res.status) ? res.status : "CREATED";

    const updated = await db.order.update({
      where: { id: order.id },
      data: {
        status: "CONFIRMED",
        deliveryStatus: status,
        trackingNumber: res.trackingNumber,
        trackingUrl: res.trackingUrl,
        parcelId: res.parcelId,
        syncAttempts: { increment: 1 },
        lastSyncError: null,
        events: { create: { status, note: "Delivery booked with SwiftDrop", occurredAt: new Date() } },
      },
    });
    return { ok: true as const, order: updated };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`[swiftdrop] createOrder failed for #${order.orderNumber}:`, message);
    await db.order.update({
      where: { id: order.id },
      data: { syncAttempts: { increment: 1 }, lastSyncError: message.slice(0, 500) },
    });
    return { ok: false as const, error: message };
  }
}