import { createHash } from "crypto";
import { Prisma, type DeliveryQuote } from "@prisma/client";
import { db } from "@/lib/db";
import { lockCart, supersedeCartQuotes } from "@/lib/cart";
import { parseAmount } from "@/lib/decimal";
import type { ParcelSize, PriceQuote } from "./types";

type Tx = Prisma.TransactionClient;

/** StrideLK's own quote-validity policy (D8): not a SwiftDrop expiry (SwiftDrop has none). */
export const QUOTE_MAX_AGE_MINUTES = 30;

export type QuoteInputs = {
  mode: string;
  pickupZoneId: string;
  dropoffZoneId: string;
  hubId: string;
  size: ParcelSize;
  weightGrams: number;
  pairs: number;
};

export function inputsHash(i: QuoteInputs): string {
  const canonical = JSON.stringify([i.mode, i.pickupZoneId, i.dropoffZoneId, i.hubId, i.size, i.weightGrams, i.pairs]);
  return createHash("sha256").update(canonical).digest("hex");
}

/** The database clock (all quote ages use it, never a serverless instance's clock). */
export async function dbNow(tx: Tx | typeof db = db): Promise<Date> {
  const rows = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return new Date(rows[0].now);
}

/** Validates SwiftDrop's quote response before it may be locked: exact decimal ≥ 0, currency LKR. */
export function acceptableQuote(q: PriceQuote): Prisma.Decimal | null {
  if (q.currency !== "LKR") return null;
  return parseAmount(q.amount);
}

export type LockResult =
  | { ok: true; quote: DeliveryQuote }
  | { ok: false; reason: "CART_CHANGED" | "SUPERSEDED" | "CART_MISSING" };

/**
 * Locks a freshly obtained SwiftDrop quote against the cart (plan 9.5.2 step 4), in one short transaction:
 *  1. lock the cart row;
 *  2. re-compute the pairs from the locked cart: if the cart changed during the SwiftDrop call, discard;
 *  3. if the cart's ACTIVE quote was requested later than this one, a newer request already locked: discard;
 *  4. otherwise supersede the ACTIVE quote and insert this one as ACTIVE.
 */
export async function lockQuote(args: {
  cartId: string;
  userId: string | null;
  inputs: QuoteInputs;
  amount: Prisma.Decimal;
  quote: PriceQuote;
  requestedAt: Date;
  swiftdropQuotedAt: Date;
  pairsOf: (tx: Tx, cartId: string) => Promise<number | null>;
  sizeFor: (pairs: number) => ParcelSize;
  weightFor: (pairs: number) => number;
}): Promise<LockResult> {
  return db.$transaction(async (tx) => {
    await lockCart(tx, args.cartId);
    const pairs = await args.pairsOf(tx, args.cartId);
    if (pairs === null) return { ok: false as const, reason: "CART_MISSING" as const };
    if (pairs !== args.inputs.pairs || args.sizeFor(pairs) !== args.inputs.size || args.weightFor(pairs) !== args.inputs.weightGrams) {
      return { ok: false as const, reason: "CART_CHANGED" as const };
    }

    const active = await tx.deliveryQuote.findUnique({ where: { activeForCartId: args.cartId } });
    if (active && active.requestedAt > args.requestedAt) {
      return { ok: false as const, reason: "SUPERSEDED" as const };
    }
    await supersedeCartQuotes(tx, [args.cartId]);

    const quote = await tx.deliveryQuote.create({
      data: {
        cartId: args.cartId,
        activeForCartId: args.cartId,
        userId: args.userId,
        ...args.inputs,
        inputsHash: inputsHash(args.inputs),
        amount: args.amount,
        currency: "LKR",
        pricingRuleId: args.quote.pricingRuleId,
        breakdown: (args.quote.breakdown ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        requestedAt: args.requestedAt,
        swiftdropQuotedAt: args.swiftdropQuotedAt,
        status: "ACTIVE",
      },
    });
    return { ok: true as const, quote };
  }, { timeout: 5000, maxWait: 2000 });
}

export type QuoteRefusal = "QUOTE_MISMATCH" | "QUOTE_EXPIRED" | "FEE_NOT_CONFIRMED";

/**
 * Validates the posted quote inside the checkout transaction (plan 9.5.3), after the cart lock.
 * Loads it FOR UPDATE together with the database clock. Never re-prices: on success the order is charged
 * exactly quote.amount.
 */
export async function validateLockedQuote(tx: Tx, args: {
  quoteId: string;
  cartId: string;
  userId: string | null;
  displayedDeliveryFee: string;
  expected: QuoteInputs;
}): Promise<{ ok: true; quote: DeliveryQuote } | { ok: false; code: QuoteRefusal; reason: string }> {
  const rows = await tx.$queryRaw<{ id: string; now: Date }[]>`
    SELECT id, clock_timestamp() AS now FROM "DeliveryQuote" WHERE id = ${args.quoteId} FOR UPDATE`;
  if (rows.length === 0) return { ok: false, code: "QUOTE_MISMATCH", reason: "unknown quote" };
  const now = new Date(rows[0].now);
  const q = await tx.deliveryQuote.findUniqueOrThrow({ where: { id: args.quoteId } });

  const e = args.expected;
  if (q.cartId !== args.cartId) return { ok: false, code: "QUOTE_MISMATCH", reason: "other cart" };
  if ((q.userId ?? null) !== (args.userId ?? null)) return { ok: false, code: "QUOTE_MISMATCH", reason: "other user" };
  if (q.status !== "ACTIVE") return { ok: false, code: "QUOTE_MISMATCH", reason: q.status.toLowerCase() };
  if (now.getTime() - q.swiftdropQuotedAt.getTime() > QUOTE_MAX_AGE_MINUTES * 60_000) {
    return { ok: false, code: "QUOTE_EXPIRED", reason: "older than 30 minutes" };
  }
  const shown = parseAmount(args.displayedDeliveryFee);
  if (!shown || !shown.equals(q.amount)) return { ok: false, code: "FEE_NOT_CONFIRMED", reason: "displayed fee differs" };
  if (q.mode !== e.mode || q.pickupZoneId !== e.pickupZoneId || q.dropoffZoneId !== e.dropoffZoneId || q.hubId !== e.hubId
    || q.weightGrams !== e.weightGrams || q.size !== e.size || q.pairs !== e.pairs || q.currency !== "LKR") {
    return { ok: false, code: "QUOTE_MISMATCH", reason: "inputs changed" };
  }
  return { ok: true, quote: q };
}

export async function consumeQuote(tx: Tx, quoteId: string) {
  await tx.deliveryQuote.update({
    where: { id: quoteId },
    data: { status: "CONSUMED", consumedAt: new Date(), activeForCartId: null },
  });
}
