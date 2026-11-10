"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getCart, summarizeCart } from "@/lib/cart";
import { isDistrict } from "@/lib/districts";
import { grantOrderAccess } from "@/lib/order-access";
import { quoteDelivery, sendOrderToSwiftDrop } from "@/lib/orders";
import { getSession } from "@/lib/session";
import { checkoutSchema, fieldErrors } from "@/lib/validation";

export type CheckoutState =
  | { errors?: Record<string, string>; values?: Record<string, string> }
  | undefined;

export type DeliveryQuote = { fee: number; source: string; weightKg: number; size: string } | null;

class OutOfStockError extends Error {}

const FIELDS = ["customerName", "email", "phone", "line1", "line2", "city", "district", "notes", "deliveryType"];

/** Called from the checkout form whenever district or delivery type changes. */
export async function getDeliveryQuote(district: string, deliveryType: string): Promise<DeliveryQuote> {
  if (!isDistrict(district)) return null;
  const { itemCount } = summarizeCart(await getCart()); // server counts the pairs, never trust the browser
  if (itemCount === 0) return null;
  const q = await quoteDelivery(district, deliveryType === "EXPRESS" ? "EXPRESS" : "STANDARD", itemCount);
  return { fee: q.fee, source: q.source, weightKg: q.weightKg, size: q.size };
}

export async function placeOrder(_prev: CheckoutState, formData: FormData): Promise<CheckoutState> {
  const raw = Object.fromEntries(formData) as Record<string, string>;
  const values = Object.fromEntries(FIELDS.map((f) => [f, raw[f] ?? ""]));

  // 1. Validate the form
  const parsed = checkoutSchema.safeParse(raw);
  if (!parsed.success) return { errors: fieldErrors(parsed.error), values };
  const data = parsed.data;

  // 2. Load the cart from the DB (real prices, real stock)
  const cart = await getCart();
  const { items, subtotal, itemCount, hasStockIssue } = summarizeCart(cart);
  if (!cart || items.length === 0) return { errors: { form: "Your cart is empty." }, values };
  if (hasStockIssue) return { errors: { form: "Some items are no longer available. Please review your cart." }, values };

  // 3. Delivery fee (re-calculated on the server)
  const quote = await quoteDelivery(data.district, data.deliveryType, itemCount);
  const session = await getSession();

  // 4. One transaction: reserve stock, create order, empty cart
  let order: { id: string; orderNumber: number };
  try {
    order = await db.$transaction(
      async (tx) => {
        for (const item of items) {
          // Only decrements if enough stock is left: safe when two people buy the last pair at once
          const res = await tx.productVariant.updateMany({
            where: { id: item.variantId, stock: { gte: item.quantity } },
            data: { stock: { decrement: item.quantity } },
          });
          if (res.count !== 1) throw new OutOfStockError(`${item.variant.product.name} (UK ${item.variant.sizeUk})`);
        }

        const created = await tx.order.create({
          data: {
            userId: session?.userId ?? null,
            email: data.email,
            customerName: data.customerName,
            phone: data.phone,
            line1: data.line1,
            line2: data.line2 ?? null,
            city: data.city,
            district: data.district,
            notes: data.notes ?? null,
            deliveryType: data.deliveryType,
            parcelSize: quote.size,
            weightKg: quote.weightKg,
            subtotal,
            deliveryFee: quote.fee,
            total: subtotal + quote.fee,
            items: {
              create: items.map((i) => ({
                variantId: i.variantId,
                productName: i.variant.product.name, // snapshot
                sizeUk: i.variant.sizeUk,
                unitPrice: i.variant.product.price,  // snapshot
                quantity: i.quantity,
              })),
            },
          },
          select: { id: true, orderNumber: true },
        });

        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        return created;
      },
      { timeout: 15000, maxWait: 10000 },
    );
  } catch (e) {
    if (e instanceof OutOfStockError) {
      return { errors: { form: `Sorry, ${e.message} just sold out. Please update your cart.` }, values };
    }
    throw e;
  }

  // 5. Book delivery with SwiftDrop (the order is already safe in our DB even if this fails)
  await sendOrderToSwiftDrop(order.id);

  // 6. Let this browser view the order, then show the confirmation
  await grantOrderAccess(order.id);
  revalidatePath("/", "layout");
  redirect(`/orders/${order.orderNumber}`); // must be outside try/catch
}