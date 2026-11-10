import type { ParcelSize } from "./types";

export const KG_PER_PAIR = 0.8; // shoe + box

export function parcelFor(pairs: number): { weightKg: number; size: ParcelSize } {
  const weightKg = Math.round(pairs * KG_PER_PAIR * 10) / 10;
  const size: ParcelSize = pairs <= 1 ? "SMALL" : pairs <= 3 ? "MEDIUM" : "LARGE";
  return { weightKg, size };
}