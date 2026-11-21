import { describe, expect, it } from "vitest";
import { normalizeTrackingNumber } from "@/lib/tracking-lookup";

describe("public tracking accepts SwiftDrop tracking numbers only", () => {
  it("normalises case and spaces", () => {
    expect(normalizeTrackingNumber(" sd7k3m9q2xwb ")).toBe("SD7K3M9Q2XWB");
    expect(normalizeTrackingNumber("SD-MOCK-1A2B3C4D")).toBe("SD-MOCK-1A2B3C4D"); // legacy mock numbers
  });
  it("never accepts sequential order numbers or junk", () => {
    for (const bad of ["10045", "#10045", "", "SD", "SD123", "ABC1234567", "SD7K3M9Q2XWB'; --", "sd 7k3m 9q2x wb x".repeat(5)]) {
      expect(normalizeTrackingNumber(bad)).toBeNull();
    }
  });
});
