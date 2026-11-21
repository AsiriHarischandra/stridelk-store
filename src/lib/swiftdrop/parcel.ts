import type { ParcelSize } from "./types";

/** Confirmed business rule (Q1): every pair of shoes is declared as 800 g. No tare, no per-product weight. */
export const GRAMS_PER_PAIR = 800;
/** SwiftDrop accepts 1–30,000 g (Parcel.MAX_WEIGHT_GRAMS), so at most 37 pairs (29,600 g). */
export const SWIFTDROP_MAX_WEIGHT_GRAMS = 30_000;
export const MAX_PAIRS = Math.floor(SWIFTDROP_MAX_WEIGHT_GRAMS / GRAMS_PER_PAIR);

export function weightGramsFor(pairs: number): number {
  if (!Number.isInteger(pairs) || pairs < 1) throw new Error("pairs must be a positive integer");
  return pairs * GRAMS_PER_PAIR;
}

/**
 * Size category: the existing StrideLK mapping (1 pair SMALL, 2–3 MEDIUM, 4+ LARGE).
 * UNCONFIRMED convention (plan Q2): SwiftDrop sizes only select a surcharge and have no physical definition.
 */
export function sizeFor(pairs: number): ParcelSize {
  return pairs <= 1 ? "SMALL" : pairs <= 3 ? "MEDIUM" : "LARGE";
}

export function parcelFor(pairs: number): { weightGrams: number; size: ParcelSize } {
  return { weightGrams: weightGramsFor(pairs), size: sizeFor(pairs) };
}
