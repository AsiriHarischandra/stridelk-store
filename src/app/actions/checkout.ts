"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { findCartId } from "@/lib/cart";
import { createOrderFromCart, requestQuoteForCart, type QuoteResponse } from "@/lib/checkout-core";
import { effectiveCheckoutMode } from "@/lib/checkout-mode";
import { grantOrderAccess } from "@/lib/order-access";
import { sendOrderToSwiftDrop } from "@/lib/orders";
import { getSession } from "@/lib/session";
import { selectableZones } from "@/lib/swiftdrop/zones";
import { checkoutSchema, fieldErrors } from "@/lib/validation";

export type CheckoutState =
  | { errors?: Record<string, string>; values?: Record<string, string>; code?: string }
  | undefined;

export type ZoneOption = { id: string; code: string; name: string };

const FIELDS = ["customerName", "email", "phone", "line1", "line2", "city", "district", "notes", "hubId", "zoneId"];

/** Customer-selectable zones of one hub (never zones of other hubs, plan 8.4). */
export async function getEligibleZones(hubId: string): Promise<ZoneOption[]> {
  if (typeof hubId !== "string" || !hubId || hubId.length > 60) return [];
  const zones = await selectableZones(hubId);
  return zones.map((z) => ({ id: z.id, code: z.code, name: z.name }));
}

/** Fresh SwiftDrop quote for the server-side cart, locked against it (D7, D8). */
export async function getDeliveryQuote(hubId: string, zoneId: string): Promise<QuoteResponse> {
  const session = await getSession();
  if (effectiveCheckoutMode(session) !== "open") return { ok: false, error: "Checkout is closed at the moment." };
  if (typeof hubId !== "string" || typeof zoneId !== "string" || !hubId || !zoneId) return { ok: false, error: "Select a delivery zone." };
  return requestQuoteForCart({ cartId: await findCartId(), userId: session?.userId ?? null, hubId, zoneId });
}

export async function placeOrder(_prev: CheckoutState, formData: FormData): Promise<CheckoutState> {
  const raw = Object.fromEntries(formData) as Record<string, string>;
  const values = Object.fromEntries(FIELDS.map((f) => [f, raw[f] ?? ""]));

  const session = await getSession();
  if (effectiveCheckoutMode(session) !== "open") return { errors: { form: "Checkout is closed at the moment." }, values };

  const parsed = checkoutSchema.safeParse(raw);
  if (!parsed.success) return { errors: fieldErrors(parsed.error), values };

  const result = await createOrderFromCart({ cartId: await findCartId(), userId: session?.userId ?? null, form: parsed.data });
  if (!result.ok) return { errors: { [result.field ?? "form"]: result.message }, values, code: result.code };

  // Booking runs after the response: the customer never waits for SwiftDrop. If it is cut short, the order
  // stays DELIVERY_PENDING and is recovered with the same reference (retry-all, resend, cron).
  after(async () => {
    try {
      await sendOrderToSwiftDrop(result.orderId);
    } catch (e) {
      console.error("[checkout] booking after response failed:", e);
    }
  });

  await grantOrderAccess(result.orderId);
  revalidatePath("/", "layout");
  redirect(`/orders/${result.orderNumber}`); // outside try/catch
}
