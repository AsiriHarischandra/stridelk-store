"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import {
  bookingState, canResend, reconcileOrder, remapOrderZone, replayForActualFee, retryPendingOrders, sendOrderToSwiftDrop,
} from "@/lib/orders";
import { currentMode } from "@/lib/swiftdrop/client";
import { districtByCode } from "@/lib/districts";
import { sendMockWebhook, simulatedStatus, type SimAction } from "@/lib/swiftdrop/simulator";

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

const orderIdOf = (fd: FormData) => String(fd.get("orderId") ?? "").slice(0, 60);

export async function resendToSwiftDrop(formData: FormData) {
  await requireAdmin({ fresh: true });
  const orderId = orderIdOf(formData);
  const order = orderId ? await db.order.findUnique({ where: { id: orderId } }) : null;
  if (!order) return finish(formData, false, "Order not found");
  const state = bookingState(order);
  if (!canResend(state)) {
    return finish(formData, false, state === "in_flight" ? "A booking attempt is in progress; try again in a minute"
      : state === "booked" ? "Already booked" : `Resend not allowed (${state}): reconcile or fix first`);
  }
  const res = await sendOrderToSwiftDrop(orderId, { force: true });
  finish(formData, res.ok, res.ok
    ? `Order #${res.order.orderNumber} booked with SwiftDrop (${res.order.trackingNumber})`
    : `Still pending (${res.kind}): ${res.error}`);
}

export async function retryAllPending(formData: FormData) {
  await requireAdmin({ fresh: true });
  const r = await retryPendingOrders();
  finish(formData, r.failed === 0, r.eligible === 0
    ? "No eligible pending orders"
    : `Retried ${r.eligible}: ${r.sent} booked, ${r.failed} still pending${r.stopped ? " (stopped: fix credentials/configuration first)" : ""}`);
}

export async function reconcileOrderAction(formData: FormData) {
  await requireAdmin({ fresh: true });
  const r = await reconcileOrder(orderIdOf(formData));
  finish(formData, r.ok, r.message);
}

/** Guarded fallback for the automatic replay (plan 9.5.5): refused without a stored parcel ID. */
export async function fetchSwiftDropFee(formData: FormData) {
  const session = await requireAdmin({ fresh: true });
  const r = await replayForActualFee(orderIdOf(formData), "REPLAY_ADMIN", session.userId);
  finish(formData, r.ok, r.ok ? (r.feeRecorded ? "SwiftDrop fee recorded" : "Fee already known") : r.error);
}

/** Routing remap to another zone of the SAME hub (plan 12.3, D11). Customer fee and address never change. */
export async function remapOrderAction(formData: FormData) {
  await requireAdmin({ fresh: true });
  const zoneId = String(formData.get("zoneId") ?? "").slice(0, 60);
  const r = await remapOrderZone(orderIdOf(formData), zoneId);
  finish(formData, r.ok, r.message);
}

/** Mock courier simulator: sends a real signed webhook through the normal webhook path. */
export async function simulateDelivery(formData: FormData) {
  await requireAdmin({ fresh: true });
  if (currentMode() !== "mock") return finish(formData, false, "The simulator only works in MOCK mode");
  const action = String(formData.get("sim") ?? "") as SimAction;
  const order = await db.order.findUnique({ where: { id: orderIdOf(formData) }, include: { swiftdropHub: true } });
  if (!order?.swiftdropParcelId || !order.trackingNumber || !order.merchantOrderReference || order.swiftdropMode !== "mock") {
    return finish(formData, false, "Only booked mock orders can be simulated");
  }
  const status = simulatedStatus(action, order.deliveryStatus);
  if (!status) return finish(formData, false, `Not possible from ${order.deliveryStatus ?? "no status"}`);
  try {
    await sendMockWebhook({
      merchantOrderReference: order.merchantOrderReference, parcelId: order.swiftdropParcelId, trackingNumber: order.trackingNumber,
      deliveryStatus: order.deliveryStatus, deliverySequence: order.deliverySequence, deliveryAttempt: order.deliveryAttempt,
      districtCode: order.swiftdropHub?.districtCode ?? districtByCode("CMB")!.code,
    }, status);
  } catch (e) {
    console.error("[simulator]", e);
    return finish(formData, false, `Simulator failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  finish(formData, true, `#${order.orderNumber} → ${status.replaceAll("_", " ")} (signed webhook sent)`);
}
