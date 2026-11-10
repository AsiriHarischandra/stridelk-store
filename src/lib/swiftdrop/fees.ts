import { provinceOf } from "@/lib/districts";
import type { QuoteRequest } from "./types";

/**
 * Mock delivery fee (LKR):
 *  same district 350 · same province 450 · other province 600
 *  +100 per kg above 2 kg · EXPRESS +300
 */
export function mockQuote({ fromDistrict, toDistrict, weightKg, deliveryType }: QuoteRequest): number {
  let fee =
    fromDistrict === toDistrict ? 350
    : provinceOf(fromDistrict) === provinceOf(toDistrict) ? 450
    : 600;
  if (weightKg > 2) fee += Math.ceil(weightKg - 2) * 100;
  if (deliveryType === "EXPRESS") fee += 300;
  return fee;
}