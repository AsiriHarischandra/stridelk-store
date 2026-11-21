import { Prisma } from "@prisma/client";

export type Decimal = Prisma.Decimal;

const AMOUNT = /^\d{1,10}(\.\d{1,2})?$/;

/** Parses a non-negative money string such as "650.00" exactly. Returns null if it isn't one. */
export function parseAmount(value: unknown): Prisma.Decimal | null {
  if (typeof value !== "string" || !AMOUNT.test(value.trim())) return null;
  return new Prisma.Decimal(value.trim());
}

/** Like parseAmount, but also accepts a negative amount (fee differences). */
export function toDecimal(value: string | number | Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

/** Whole-rupee Int subtotal + exact fee, without floating point. */
export function addAmounts(subtotalInt: number, fee: Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(subtotalInt).plus(fee);
}

export const amountString = (d: Prisma.Decimal | null | undefined) => (d == null ? null : d.toFixed(2));
