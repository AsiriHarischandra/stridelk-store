export type ParcelSize = "SMALL" | "MEDIUM" | "LARGE";
export type DeliveryType = "STANDARD" | "EXPRESS";

export const DELIVERY_STATUSES = [
  "CREATED", "ASSIGNED", "PICKED_UP", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERED", "FAILED",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export type SwiftDropAddress = {
  contactName: string;
  contactPhone: string; // +94...
  line1: string;
  city: string;
  district: string;
};

export type CreateOrderRequest = {
  externalOrderRef: string; // store order number, e.g. "10045"
  pickup: SwiftDropAddress;
  dropoff: SwiftDropAddress;
  parcel: { weightKg: number; size: ParcelSize; deliveryType: DeliveryType; description: string };
};

export type CreateOrderResult = {
  parcelId: string;
  trackingNumber: string;
  status: DeliveryStatus;
  quotedFee: number;
  currency: "LKR";
  trackingUrl: string;
};

export type QuoteRequest = {
  fromDistrict: string;
  toDistrict: string;
  weightKg: number;
  size: ParcelSize;
  deliveryType: DeliveryType;
};

export type QuoteResult = { fee: number; currency: "LKR"; source: "mock" | "swiftdrop" | "fallback" };

export interface SwiftDropClient {
  readonly mode: "mock" | "live";
  quote(req: QuoteRequest): Promise<QuoteResult>;
  createOrder(req: CreateOrderRequest, idempotencyKey: string): Promise<CreateOrderResult>;
}

export class SwiftDropError extends Error {
  status?: number;
  retryable: boolean;
  constructor(message: string, opts: { status?: number; retryable: boolean }) {
    super(message);
    this.name = "SwiftDropError";
    this.status = opts.status;
    this.retryable = opts.retryable;
  }
}