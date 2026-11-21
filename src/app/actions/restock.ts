"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";

export type RestockState = { ok: boolean; message: string } | undefined;

/**
 * Manual, audited, duplicate-proof restock (plan 11.2) for RETURNED or CANCELLED orders. One StockRestock row
 * per order line (unique orderItemId): a second restock of any line rolls the whole action back.
 */
export async function restockOrder(_prev: RestockState, formData: FormData): Promise<RestockState> {
  const session = await requireAdmin({ fresh: true });
  const orderId = String(formData.get("orderId") ?? "").slice(0, 60);
  const note = String(formData.get("note") ?? "").trim().slice(0, 200) || null;
  try {
    const n = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
      if (!order) throw new Error("Order not found");
      if (order.status !== "RETURNED" && order.status !== "CANCELLED") throw new Error("Only returned or cancelled orders can be restocked");
      let lines = 0;
      for (const item of order.items) {
        const raw = formData.get(`qty_${item.id}`);
        const qty = raw === null ? item.quantity : Number(raw);
        if (!Number.isInteger(qty) || qty < 0 || qty > item.quantity) throw new Error(`Invalid quantity for ${item.productName}`);
        if (qty === 0) continue;
        await tx.stockRestock.create({
          data: { orderId, orderItemId: item.id, variantId: item.variantId, quantity: qty, reason: order.status, note, createdByUserId: session.userId },
        });
        await tx.productVariant.update({ where: { id: item.variantId }, data: { stock: { increment: qty } } });
        lines++;
      }
      return lines;
    });
    revalidatePath("/orders/[orderNumber]", "page");
    return { ok: true, message: n ? `Restocked ${n} line(s)` : "Nothing to restock" };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { ok: false, message: "Already restocked" };
    }
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
