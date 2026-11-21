import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { lockCart } from "./cart";
import { addAmounts } from "./decimal";
import { districtByCode } from "./districts";
import { currentMode, getSwiftDropClient, orderRefPrefix } from "./swiftdrop/client";
import { MAX_PAIRS, sizeFor, weightGramsFor } from "./swiftdrop/parcel";
import { allowQuote } from "./swiftdrop/quote-throttle";
import {
  acceptableQuote, consumeQuote, dbNow, lockQuote, validateLockedQuote, type QuoteInputs, type QuoteRefusal,
} from "./swiftdrop/quotes";
import { pickupZone, validateSelection } from "./swiftdrop/zones";
import type { CheckoutInput } from "./validation";

type Tx = Prisma.TransactionClient;

/** Snapshot of the priced cart (plan 4.3): any difference at commit time means the cart changed. */
export type CartSnapshot = { cartItemId: string; variantId: string; productId: string; quantity: number; unitPrice: number; active: boolean }[];

async function readCart(tx: Tx | typeof db, cartId: string) {
  return tx.cartItem.findMany({
    where: { cartId },
    include: { variant: { include: { product: true } } },
    orderBy: { id: "asc" },
  });
}

export function snapshotOf(items: Awaited<ReturnType<typeof readCart>>): CartSnapshot {
  return items.map((i) => ({
    cartItemId: i.id, variantId: i.variantId, productId: i.variant.productId, quantity: i.quantity,
    unitPrice: i.variant.product.price, active: i.variant.product.isActive,
  }));
}

const pairsIn = (s: { quantity: number }[]) => s.reduce((n, i) => n + i.quantity, 0);

// ---------------------------------------------------------------------------------------------------------
// Quote (plan 9.5.2)

export type QuoteResponse =
  | { ok: true; quoteId: string; amount: string; currency: string; quotedAt: string; size: string; weightGrams: number; pairs: number; testPrice: boolean }
  | { ok: false; error: string; retry?: boolean };

/**
 * Obtains a FRESH SwiftDrop quote for the server-side cart and the selected hub/zone, and locks it against the
 * cart. Inputs are computed here, never taken from the browser. No cache (D8).
 */
export async function requestQuoteForCart(args: { cartId: string | null; userId: string | null; hubId: string; zoneId: string }): Promise<QuoteResponse> {
  if (!args.cartId) return { ok: false, error: "Your cart is empty." };
  if (!allowQuote(args.cartId)) return { ok: false, error: "Too many delivery quotes. Please wait a minute.", retry: true };

  const items = await readCart(db, args.cartId);
  const pairs = pairsIn(items);
  if (pairs === 0) return { ok: false, error: "Your cart is empty." };
  if (pairs > MAX_PAIRS) return { ok: false, error: `SwiftDrop carries at most ${MAX_PAIRS} pairs per order. Please reduce your cart.` };

  const sel = await validateSelection(args.hubId, args.zoneId);
  if (!sel.ok) return { ok: false, error: sel.error };
  const pickup = await pickupZone();
  if (!pickup.ok) {
    console.error("[checkout] pickup zone:", pickup.error);
    return { ok: false, error: "Delivery is temporarily unavailable. Please try again later." };
  }

  const inputs: QuoteInputs = {
    mode: currentMode(), pickupZoneId: pickup.zone.id, dropoffZoneId: sel.zone.id, hubId: sel.hub.id,
    size: sizeFor(pairs), weightGrams: weightGramsFor(pairs), pairs,
  };

  const requestedAt = await dbNow();
  let q;
  try {
    q = await getSwiftDropClient().quote({
      pickupZoneId: inputs.pickupZoneId, dropoffZoneId: inputs.dropoffZoneId, size: inputs.size, weightGrams: inputs.weightGrams,
    });
  } catch (e) {
    console.error("[checkout] SwiftDrop quote failed:", e instanceof Error ? e.message : e);
    return { ok: false, error: "We couldn't get a delivery fee from SwiftDrop. Please try again.", retry: true };
  }
  const amount = acceptableQuote(q);
  if (!amount) {
    console.error(`[checkout] unusable SwiftDrop quote: amount=${q.amount} currency=${q.currency}`);
    return { ok: false, error: "We couldn't get a valid delivery fee. Please try again later.", retry: true };
  }
  const swiftdropQuotedAt = await dbNow();

  const locked = await lockQuote({
    cartId: args.cartId, userId: args.userId, inputs, amount, quote: q, requestedAt, swiftdropQuotedAt,
    pairsOf: async (tx, cartId) => {
      const cart = await tx.cart.findUnique({ where: { id: cartId }, select: { id: true } });
      if (!cart) return null;
      return pairsIn(await tx.cartItem.findMany({ where: { cartId }, select: { quantity: true } }));
    },
    sizeFor, weightFor: weightGramsFor,
  });
  if (!locked.ok) {
    return locked.reason === "SUPERSEDED"
      ? { ok: false, error: "superseded" }
      : { ok: false, error: "Your cart changed. Updating the delivery fee...", retry: true };
  }
  return {
    ok: true, quoteId: locked.quote.id, amount: locked.quote.amount.toFixed(2), currency: locked.quote.currency,
    quotedAt: locked.quote.swiftdropQuotedAt.toISOString(), size: inputs.size, weightGrams: inputs.weightGrams, pairs,
    testPrice: inputs.mode === "mock",
  };
}

// ---------------------------------------------------------------------------------------------------------
// Order creation (plan 4.3 steps 1–3, 9.5.3)

export type PlaceResult =
  | { ok: true; orderId: string; orderNumber: number }
  | { ok: false; code: "EMPTY" | "STOCK" | "TOO_HEAVY" | "SELECTION" | "CART_CHANGED" | "OUT_OF_STOCK" | QuoteRefusal | "UNAVAILABLE"; message: string; field?: string };

class CheckoutAbort extends Error {
  constructor(readonly result: Extract<PlaceResult, { ok: false }>) { super(result.message); }
}

const QUOTE_MESSAGES: Record<QuoteRefusal, string> = {
  QUOTE_MISMATCH: "Please review your delivery fee: it was updated.",
  QUOTE_EXPIRED: "Your delivery fee quote expired (30 minutes). Getting a new one...",
  FEE_NOT_CONFIRMED: "Please confirm the delivery fee shown before placing your order.",
};

/**
 * Creates the order in ONE short transaction with no network call inside: cart lock, snapshot comparison,
 * locked-quote validation (age, displayed fee, inputs), stock decrement, order insert with the locked fee,
 * quote consumption, reference, delete-by-ID. Booking happens afterwards (after() / cron), never here.
 */
export async function createOrderFromCart(args: { cartId: string | null; userId: string | null; form: CheckoutInput }): Promise<PlaceResult> {
  const { form } = args;
  if (!args.cartId) return { ok: false, code: "EMPTY", message: "Your cart is empty." };

  // 1. Pre-validation (fast feedback; re-checked inside the transaction)
  const items = await readCart(db, args.cartId);
  if (items.length === 0) return { ok: false, code: "EMPTY", message: "Your cart is empty." };
  if (items.some((i) => !i.variant.product.isActive || i.quantity > i.variant.stock)) {
    return { ok: false, code: "STOCK", message: "Some items are no longer available. Please review your cart." };
  }
  const S = snapshotOf(items);
  const pairs = pairsIn(S);
  if (pairs > MAX_PAIRS) return { ok: false, code: "TOO_HEAVY", message: `SwiftDrop carries at most ${MAX_PAIRS} pairs per order.` };

  const sel = await validateSelection(form.hubId, form.zoneId, form.district);
  if (!sel.ok) return { ok: false, code: "SELECTION", message: sel.error, field: "zoneId" };
  if (districtByCode(sel.hub.districtCode)?.name !== form.district) {
    return { ok: false, code: "SELECTION", message: "The delivery district doesn't match your address.", field: "district" };
  }
  const pickup = await pickupZone();
  if (!pickup.ok) return { ok: false, code: "UNAVAILABLE", message: "Delivery is temporarily unavailable. Please try again later." };

  const mode = currentMode();
  const expected: QuoteInputs = {
    mode, pickupZoneId: pickup.zone.id, dropoffZoneId: sel.zone.id, hubId: sel.hub.id,
    size: sizeFor(pairs), weightGrams: weightGramsFor(pairs), pairs,
  };
  const prefix = orderRefPrefix();
  const subtotal = S.reduce((n, i) => n + i.unitPrice * i.quantity, 0);

  // 2. One short transaction (no network call inside)
  try {
    return await db.$transaction(async (tx) => {
      await lockCart(tx, args.cartId!);
      const now = snapshotOf(await readCart(tx, args.cartId!));
      if (JSON.stringify(now) !== JSON.stringify(S)) {
        throw new CheckoutAbort({ ok: false, code: "CART_CHANGED", message: "Your cart changed. Please review it." });
      }

      const v = await validateLockedQuote(tx, {
        quoteId: form.quoteId, cartId: args.cartId!, userId: args.userId, displayedDeliveryFee: form.displayedDeliveryFee, expected,
      });
      if (!v.ok) throw new CheckoutAbort({ ok: false, code: v.code, message: QUOTE_MESSAGES[v.code] });
      const fee = v.quote.amount;

      for (const item of items) {
        const res = await tx.productVariant.updateMany({
          where: { id: item.variantId, stock: { gte: item.quantity } },
          data: { stock: { decrement: item.quantity } },
        });
        if (res.count !== 1) {
          throw new CheckoutAbort({ ok: false, code: "OUT_OF_STOCK", message: `Sorry, ${item.variant.product.name} (UK ${item.variant.sizeUk}) just sold out. Please update your cart.` });
        }
      }

      const created = await tx.order.create({
        data: {
          userId: args.userId,
          email: form.email,
          customerName: form.customerName,
          phone: form.phone,
          line1: form.line1,
          line2: form.line2 ?? null,
          city: form.city,
          district: form.district,
          notes: form.notes ?? null,
          deliveryType: "STANDARD",
          parcelSize: expected.size,
          weightKg: expected.weightGrams / 1000,
          weightGrams: expected.weightGrams,
          subtotal,
          deliveryFeeAmount: fee,                  // customerDeliveryFee = the locked quote, exactly
          totalAmount: addAmounts(subtotal, fee),  // Decimal arithmetic
          deliveryQuoteId: v.quote.id,
          swiftdropMode: mode,
          swiftdropHubId: sel.hub.id,
          swiftdropZoneId: sel.zone.id,
          status: "DELIVERY_PENDING",
          items: {
            create: items.map((i) => ({
              variantId: i.variantId, productName: i.variant.product.name, sizeUk: i.variant.sizeUk,
              unitPrice: i.variant.product.price, quantity: i.quantity,
            })),
          },
        },
        select: { id: true, orderNumber: true },
      });
      await consumeQuote(tx, v.quote.id);
      await tx.order.update({ where: { id: created.id }, data: { merchantOrderReference: `${prefix}${created.orderNumber}` } });

      const del = await tx.cartItem.deleteMany({ where: { id: { in: S.map((i) => i.cartItemId) }, cartId: args.cartId! } });
      if (del.count !== S.length) {
        throw new CheckoutAbort({ ok: false, code: "CART_CHANGED", message: "Your cart changed. Please review it." });
      }
      return { ok: true as const, orderId: created.id, orderNumber: created.orderNumber };
    }, { timeout: 5000, maxWait: 2000 });
  } catch (e) {
    if (e instanceof CheckoutAbort) return e.result;
    throw e;
  }
}
