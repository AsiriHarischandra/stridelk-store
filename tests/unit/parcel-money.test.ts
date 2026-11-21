import { describe, expect, it } from "vitest";
import { GRAMS_PER_PAIR, MAX_PAIRS, sizeFor, weightGramsFor } from "@/lib/swiftdrop/parcel";
import { formatLKRAmount } from "@/lib/money";
import { addAmounts, parseAmount } from "@/lib/decimal";
import { mockFee } from "@/lib/swiftdrop/fees";

describe("weight (Q1: 800 g per pair)", () => {
  it.each([[1, 800], [2, 1600], [3, 2400], [5, 4000], [10, 8000], [37, 29600]])("%i pairs → %i g", (pairs, g) => {
    expect(weightGramsFor(pairs)).toBe(g);
    expect(Number.isInteger(weightGramsFor(pairs))).toBe(true);
  });
  it("37 pairs is the maximum under SwiftDrop's 30,000 g", () => {
    expect(GRAMS_PER_PAIR).toBe(800);
    expect(MAX_PAIRS).toBe(37);
    expect(weightGramsFor(38)).toBeGreaterThan(30_000);
  });
  it("existing (unconfirmed, Q2) size mapping", () => {
    expect([1, 2, 3, 4, 10].map(sizeFor)).toEqual(["SMALL", "MEDIUM", "MEDIUM", "LARGE", "LARGE"]);
  });
});

describe("exact money", () => {
  it("formats SwiftDrop amounts exactly, without rounding", () => {
    expect(formatLKRAmount("652.37")).toBe("Rs. 652.37");
    expect(formatLKRAmount("1650")).toBe("Rs. 1,650.00");
    expect(formatLKRAmount("12345.5")).toBe("Rs. 12,345.50");
    expect(formatLKRAmount("-50.00")).toBe("-Rs. 50.00");
  });
  it("adds with Decimal, never floating point", () => {
    expect(parseAmount("0.10")!.plus(parseAmount("0.20")!).toFixed(2)).toBe("0.30");
    expect(addAmounts(12999, parseAmount("652.37")!).toFixed(2)).toBe("13651.37");
  });
  it("parseAmount accepts only non-negative 2-decimal amounts", () => {
    expect(parseAmount("650.00")?.toFixed(2)).toBe("650.00");
    for (const bad of ["-1", "1.234", "abc", "", "1e3", null, 650]) expect(parseAmount(bad as unknown)).toBeNull();
  });
  it("mock pricer returns SwiftDrop-shaped 2-decimal strings", () => {
    expect(mockFee("CMB", "CMB", "SMALL", 800).amount).toBe("400.00");
    expect(mockFee("CMB", "KDY", "MEDIUM", 1600).amount).toBe("750.00");
  });
});
