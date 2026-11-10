"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { sendOrderToSwiftDrop } from "@/lib/orders";

export async function resendToSwiftDrop(formData: FormData) {
  await requireAdmin();
  const orderId = String(formData.get("orderId") ?? "");
  if (!orderId) return;
  await sendOrderToSwiftDrop(orderId);
  revalidatePath("/admin");
  revalidatePath("/orders/[orderNumber]", "page");
}