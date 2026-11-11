"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { sendOrderToSwiftDrop } from "@/lib/orders";
import { db } from "@/lib/db";
import { nextMockStatus, sendMockWebhook } from "@/lib/swiftdrop/simulator";


export async function resendToSwiftDrop(formData: FormData) {
  await requireAdmin();
  const orderId = String(formData.get("orderId") ?? "");
  if (!orderId) return;
  await sendOrderToSwiftDrop(orderId);
  revalidatePath("/admin");
  revalidatePath("/orders/[orderNumber]", "page");
}

async function loadSimOrder(formData: FormData) {
  await requireAdmin();
  if ((process.env.SWIFTDROP_MODE ?? "mock") !== "mock") return null; // LIVE: real SwiftDrop sends webhooks
  const orderId = String(formData.get("orderId") ?? "");
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { orderNumber: true, trackingNumber: true, deliveryStatus: true, district: true },
  });
  if (!order?.trackingNumber) return null;
  return { ...order, trackingNumber: order.trackingNumber };
}

export async function advanceMockStatus(formData: FormData) {
  const order = await loadSimOrder(formData);
  if (!order) return;
  const next = nextMockStatus(order.deliveryStatus);
  if (!next) return;
  try {
    await sendMockWebhook(order, next);
  } catch (e) {
    console.error("[simulator] advance failed:", e);
  }
  revalidatePath("/admin");
  revalidatePath("/orders/[orderNumber]", "page");
}

export async function failMockDelivery(formData: FormData) {
  const order = await loadSimOrder(formData);
  if (!order) return;
  try {
    await sendMockWebhook(order, "FAILED", "Customer not available");
  } catch (e) {
    console.error("[simulator] fail failed:", e);
  }
  revalidatePath("/admin");
  revalidatePath("/orders/[orderNumber]", "page");
}