import { describe, expect, it } from "vitest";
import { cityNamesOtherDistrict } from "@/lib/districts";

describe("checkout city/district hint (advisory only)", () => {
  it("warns when the city is exactly another district's name", () => {
    expect(cityNamesOtherDistrict("Ampara", "Kandy")).toBe("Ampara");
    expect(cityNamesOtherDistrict("  nuwara   eliya ", "Badulla")).toBe("Nuwara Eliya");
  });
  it("is silent when the city matches the chosen district, or no district is chosen", () => {
    expect(cityNamesOtherDistrict("Ampara", "Ampara")).toBeNull();
    expect(cityNamesOtherDistrict("ampara", "Ampara")).toBeNull();
    expect(cityNamesOtherDistrict("Ampara", "")).toBeNull();
  });
  it("never guesses from town names or street names (towns repeat across districts)", () => {
    expect(cityNamesOtherDistrict("Makandura", "Kurunegala")).toBeNull();
    expect(cityNamesOtherDistrict("Makandura", "Matara")).toBeNull();
    expect(cityNamesOtherDistrict("Galle Road, Colombo 3", "Colombo")).toBeNull();
    expect(cityNamesOtherDistrict("Colombo 10", "Gampaha")).toBeNull();
  });
});
