import { createHash } from "crypto";
import { DISTRICTS } from "@/lib/districts";
import { mockFee } from "./fees";
import {
  SwiftDropError,
  type CreateResult, type MerchantOrder, type MerchantOrderCreated, type MerchantOrderRequest,
  type PriceQuote, type PriceQuoteRequest, type SwiftDropClient, type SwiftDropZoneDTO,
} from "./types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Deterministic UUID-shaped ID from a seed (mock zones and parcels stay stable across restarts). */
export function mockUuid(seed: string) {
  const h = createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Mock zones: one routing zone per district (code = SwiftDrop district code, like SwiftDrop's seed data),
 * plus one extra Colombo zone "CMB-02" that the mock refuses to book with 409, imitating SwiftDrop's
 * one-bookable-zone-per-hub limitation (plan 8.2, B1).
 */
export const MOCK_ZONES: SwiftDropZoneDTO[] = [
  ...DISTRICTS.map((d) => ({ id: mockUuid(`zone:${d.code}`), code: d.code, name: d.name })),
  { id: mockUuid("zone:CMB-02"), code: "CMB-02", name: "Colombo (not hub-served)" },
];
const UNSERVED = new Set(["CMB-02"]);
const zoneById = (id: string) => MOCK_ZONES.find((z) => z.id === id);

type Stored = MerchantOrderCreated & { size: string; weightGrams: number };
// In-process store; the IDs are deterministic, so a restart still returns the same parcel for a reference.
const globalStore = globalThis as unknown as { __swiftdropMockOrders?: Map<string, Stored> };
const orders = (globalStore.__swiftdropMockOrders ??= new Map<string, Stored>());

/** Mock SwiftDrop with the real contract: same shapes, idempotent references, 409 for an unserved zone. */
export class MockSwiftDropClient implements SwiftDropClient {
  readonly mode = "mock" as const;

  async quote(req: PriceQuoteRequest): Promise<PriceQuote> {
    await sleep(100);
    const from = zoneById(req.pickupZoneId);
    const to = zoneById(req.dropoffZoneId);
    if (!from || !to) throw new SwiftDropError("SwiftDrop 409: No pricing for this route", { kind: "conflict", status: 409 });
    const f = mockFee(from.code, to.code, req.size, req.weightGrams);
    return {
      amount: f.amount, currency: "LKR", pricingRuleId: mockUuid(`DYNAMIC:${from.id}:${to.id}`),
      breakdown: { baseFee: f.baseFee, weightFee: f.weightFee, sizeSurcharge: f.sizeSurcharge },
    };
  }

  async createOrder(req: MerchantOrderRequest): Promise<CreateResult> {
    await sleep(300);
    if (process.env.SWIFTDROP_MOCK_FAIL === "true") {
      throw new SwiftDropError("SwiftDrop 503: Mock unavailable (SWIFTDROP_MOCK_FAIL=true)", { kind: "unavailable", status: 503 });
    }
    // Same reference → the existing parcel and its stored fee; the new payload is not compared (as in SwiftDrop)
    const existing = orders.get(req.merchantOrderReference);
    if (existing) return { ...pick(existing), httpStatus: 200 };

    if (!(req.weightGrams >= 1 && req.weightGrams <= 30_000)) {
      throw new SwiftDropError("SwiftDrop 400: Invalid request content", { kind: "invalid", status: 400, invalidFields: ["weightGrams"] });
    }
    const from = zoneById(req.pickup.zoneId);
    const to = zoneById(req.dropoff.zoneId);
    if (!from) throw new SwiftDropError("SwiftDrop 409: The pickup zone is not served by a hub", { kind: "conflict", status: 409 });
    if (!to || UNSERVED.has(to.code)) {
      throw new SwiftDropError("SwiftDrop 409: The dropoff zone is not served by a hub", { kind: "conflict", status: 409 });
    }
    // Optional mock knob: price change between quote and booking (shows the D9 fee difference)
    const extra = Number(process.env.SWIFTDROP_MOCK_BOOKING_EXTRA ?? "0") || 0;
    const fee = (Number(mockFee(from.code, to.code, req.size, req.weightGrams).amount) + extra).toFixed(2);
    const hash = createHash("sha256").update(`parcel:${req.merchantOrderReference}`).digest("hex").toUpperCase();
    const stored: Stored = {
      id: mockUuid(`parcel:${req.merchantOrderReference}`),
      merchantOrderReference: req.merchantOrderReference,
      trackingNumber: `SD${hash.replace(/[^A-Z0-9]/g, "").slice(0, 10)}`,
      status: "CREATED",
      fee: { amount: fee, currency: "LKR" },
      createdAt: new Date().toISOString(),
      size: req.size,
      weightGrams: req.weightGrams,
    };
    orders.set(req.merchantOrderReference, stored);
    return { ...pick(stored), httpStatus: 201 };
  }

  async getOrder(merchantOrderReference: string): Promise<MerchantOrder> {
    await sleep(100);
    const o = orders.get(merchantOrderReference);
    if (!o) throw new SwiftDropError("SwiftDrop 404: Order not found", { kind: "not_found", status: 404 });
    return {
      id: o.id, merchantOrderReference: o.merchantOrderReference, trackingNumber: o.trackingNumber,
      status: o.status, size: o.size, weightGrams: o.weightGrams, createdAt: o.createdAt,
    };
  }

  async listZones(): Promise<SwiftDropZoneDTO[]> {
    await sleep(50);
    return MOCK_ZONES;
  }
}

function pick(s: Stored): MerchantOrderCreated {
  return {
    id: s.id, merchantOrderReference: s.merchantOrderReference, trackingNumber: s.trackingNumber,
    status: s.status, fee: s.fee, createdAt: s.createdAt,
  };
}

/** Test helper: forget all mock parcels. */
export function resetMockSwiftDrop() {
  orders.clear();
}
