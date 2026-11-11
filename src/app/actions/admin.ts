"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { sendOrderToSwiftDrop } from "@/lib/orders";
import { nextMockStatus, sendMockWebhook } from "@/lib/swiftdrop/simulator";
import type { DeliveryStatus } from "@/lib/swiftdrop/types";

const isMock = () => (process.env.SWIFTDROP_MODE ?? "mock").toLowerCase() === "mock";

/** Refresh pages; if the form came from /admin, go back there with a message. */
function finish(formData: FormData, ok: boolean, message: string) {
  revalidatePath("/admin", "layout");
  revalidatePath("/orders/[orderNumber]", "page");
  const back = formData.get("returnTo");
  if (typeof back === "string" && back.startsWith("/admin")) {
    const url = new URL(back, "http://localhost");
    url.searchParams.set("notice", message.slice(0, 200));
    url.searchParams.set("tone", ok ? "ok" : "error");
    redirect(url.pathname + url.search);
  }
}

export async function resendToSwiftDrop(formData: FormData) {
  await requireAdmin();
  const orderId = String(formData.get("orderId") ?? "");
  if (!orderId) return;
  const res = await sendOrderToSwiftDrop(orderId);
  finish(
    formData,
    res.ok,
    res.ok
      ? `Order #${res.order.orderNumber} sent to SwiftDrop (${res.order.trackingNumber})`
      : `Still pending: ${res.error}`,
  );
}

export async function retryAllPending(formData: FormData) {
  await requireAdmin();
  const pending = await db.order.findMany({
    where: { status: "DELIVERY_PENDING" },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  let sent = 0;
  for (const o of pending) if ((await sendOrderToSwiftDrop(o.id)).ok) sent++;
  finish(
    formData,
    sent === pending.length,
    pending.length === 0
      ? "No pending orders"
      : `Retried ${pending.length}: ${sent} sent, ${pending.length - sent} still pending`,
  );
}

async function simulate(
  formData: FormData,
  pick: (current: string | null) => DeliveryStatus | null,
  failureReason?: string,
) {
  await requireAdmin();
  if (!isMock()) return finish(formData, false, "The simulator only works in MOCK mode");

  const orderId = String(formData.get("orderId") ?? "");
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { orderNumber: true, trackingNumber: true, deliveryStatus: true, district: true },
  });
  if (!order?.trackingNumber) return finish(formData, false, "This order has no tracking number yet");

  const status = pick(order.deliveryStatus);
  if (!status) return finish(formData, false, `No next step after ${order.deliveryStatus}`);

  try {
    await sendMockWebhook({ ...order, trackingNumber: order.trackingNumber }, status, failureReason);
  } catch (e) {
    console.error("[simulator]", e);
    return finish(formData, false, `Simulator failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  finish(formData, true, `#${order.orderNumber} → ${status.replaceAll("_", " ")} (signed webhook sent)`);
}

export async function advanceMockStatus(formData: FormData) {
  return simulate(formData, nextMockStatus);
}

export async function failMockDelivery(formData: FormData) {
  return simulate(
    formData,
    (c) => (c && c !== "DELIVERED" && c !== "FAILED" ? "FAILED" : null),
    "Customer not available",
  );
}

/** After a FAILED attempt, the courier tries again */
export async function reattemptMockDelivery(formData: FormData) {
  return simulate(formData, (c) => (c === "FAILED" ? "OUT_FOR_DELIVERY" : null));
}