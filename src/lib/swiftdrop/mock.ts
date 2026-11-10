import { createHash } from "crypto";
import { mockQuote } from "./fees";
import {
  SwiftDropError,
  type CreateOrderRequest, type CreateOrderResult, type QuoteRequest, type QuoteResult, type SwiftDropClient,
} from "./types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class MockSwiftDropClient implements SwiftDropClient {
  readonly mode = "mock" as const;

  async quote(req: QuoteRequest): Promise<QuoteResult> {
    await sleep(150); // feel like a network call
    return { fee: mockQuote(req), currency: "LKR", source: "mock" };
  }

  async createOrder(req: CreateOrderRequest, idempotencyKey: string): Promise<CreateOrderResult> {
    await sleep(400);

    if (process.env.SWIFTDROP_MOCK_FAIL === "true") {
      throw new SwiftDropError("Mock: SwiftDrop is unavailable (SWIFTDROP_MOCK_FAIL=true)", { status: 503, retryable: true });
    }

    // Same idempotency key → same tracking number, just like the real API
    const hash = createHash("sha256").update(idempotencyKey).digest("hex");
    const trackingNumber = `SD-MOCK-${hash.slice(0, 8).toUpperCase()}`;
    const site = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

    return {
      parcelId: `mock_${hash.slice(8, 24)}`,
      trackingNumber,
      status: "CREATED",
      quotedFee: mockQuote({
        fromDistrict: req.pickup.district,
        toDistrict: req.dropoff.district,
        weightKg: req.parcel.weightKg,
        size: req.parcel.size,
        deliveryType: req.parcel.deliveryType,
      }),
      currency: "LKR",
      trackingUrl: `${site}/track?tn=${trackingNumber}`,
    };
  }
}