import { afterEach, describe, expect, it, vi } from "vitest";
import { LiveSwiftDropClient } from "@/lib/swiftdrop/live";
import { SwiftDropError, type MerchantOrderRequest } from "@/lib/swiftdrop/types";

const client = new LiveSwiftDropClient({ baseUrl: "https://swiftdrop.example/", apiKey: "sdk_test_key" });
const body: MerchantOrderRequest = {
  merchantOrderReference: "SLK-10045",
  pickup: { contactName: "StrideLK Warehouse", phone: "+94110000000", line1: "12 Warehouse Rd", city: "Colombo 10", zoneId: "z1" },
  dropoff: { contactName: "Nimal", phone: "+94771234567", line1: "5 Hill Rd", city: "Kandy", zoneId: "z2" },
  size: "MEDIUM", weightGrams: 1600, description: "Shoes x2 (StrideLK order #10045)",
};

function respond(status: number, json: unknown) {
  const fn = vi.fn(async () => new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fn);
  return fn;
}
afterEach(() => vi.unstubAllGlobals());

describe("live client contract (SwiftDrop merchant API)", () => {
  it("POST /api/v1/merchant-orders with X-Api-Key only, exact body, 201 vs 200", async () => {
    const created = { id: "p1", merchantOrderReference: "SLK-10045", trackingNumber: "SD1234567890", status: "CREATED", fee: { amount: "650.00", currency: "LKR" }, createdAt: "2026-11-21T00:00:00Z" };
    const fetchMock = respond(201, created);
    const r = await client.createOrder(body);
    expect(r).toEqual({ ...created, httpStatus: 201 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://swiftdrop.example/api/v1/merchant-orders");
    const headers = init.headers as Record<string, string>;
    expect(headers["X-Api-Key"]).toBe("sdk_test_key");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("idempotency-key");
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("authorization");
    expect(JSON.parse(init.body as string)).toEqual(body);
    expect(Object.keys(JSON.parse(init.body as string)).sort()).toEqual(["description", "dropoff", "merchantOrderReference", "pickup", "size", "weightGrams"]);

    respond(200, created);
    expect((await client.createOrder(body)).httpStatus).toBe(200);
  });

  it.each([
    [400, "invalid"], [401, "auth"], [404, "not_found"], [409, "conflict"], [408, "unavailable"], [429, "unavailable"], [500, "unavailable"], [503, "unavailable"],
  ])("HTTP %i → kind %s", async (status, kind) => {
    respond(status, { title: "x", detail: "The dropoff zone is not served by a hub", invalidFields: ["dropoff.zoneId"] });
    const err = await client.createOrder(body).catch((e) => e);
    expect(err).toBeInstanceOf(SwiftDropError);
    expect(err.kind).toBe(kind);
    if (status === 400) expect(err.invalidFields).toEqual(["dropoff.zoneId"]);
  });

  it("network failure and timeout → unavailable (the parcel may exist)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }));
    expect((await client.createOrder(body).catch((e) => e)).kind).toBe("unavailable");
  });

  it("GET reference is URL-encoded; quote and zones parse SwiftDrop's shapes", async () => {
    const fetchMock = respond(200, { id: "p1", merchantOrderReference: "SLK:1", trackingNumber: "SD1", status: "AT_HUB", size: "SMALL", weightGrams: 800, createdAt: "x" });
    await client.getOrder("SLK:1/../x");
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("https://swiftdrop.example/api/v1/merchant-orders/SLK%3A1%2F..%2Fx");

    respond(200, { amount: "652.37", currency: "LKR", pricingRuleId: "r1", breakdown: { baseFee: "500.00", weightFee: "102.37", sizeSurcharge: "50.00" } });
    expect((await client.quote({ pickupZoneId: "a", dropoffZoneId: "b", size: "SMALL", weightGrams: 800 })).amount).toBe("652.37");

    respond(200, [{ id: "z1", code: "CMB", name: "Colombo" }, { bogus: true }]);
    expect(await client.listZones()).toEqual([{ id: "z1", code: "CMB", name: "Colombo" }]);
  });
});
