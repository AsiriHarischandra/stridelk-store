import { districtByCode } from "@/lib/districts";
import type { ParcelSize } from "./types";

/**
 * MOCK pricer only (live mode always uses SwiftDrop's own quote). Imitates the shape of SwiftDrop's
 * distance pricing by zone code: same district 350, same province 450, otherwise 600; plus 50 per
 * started kg and a size surcharge (0 / 50 / 150). Returns a 2-decimal string, like SwiftDrop.
 */
export function mockFee(pickupCode: string, dropoffCode: string, size: ParcelSize, weightGrams: number): {
  amount: string; baseFee: string; weightFee: string; sizeSurcharge: string;
} {
  const from = districtByCode(pickupCode.split("-")[0]);
  const to = districtByCode(dropoffCode.split("-")[0]);
  const base = from && to && from.code === to.code ? 350 : from && to && from.province === to.province ? 450 : 600;
  const weight = 50 * Math.ceil(weightGrams / 1000);
  const surcharge = size === "LARGE" ? 150 : size === "MEDIUM" ? 50 : 0;
  const f = (n: number) => n.toFixed(2);
  return { amount: f(base + weight + surcharge), baseFee: f(base), weightFee: f(weight), sizeSurcharge: f(surcharge) };
}
