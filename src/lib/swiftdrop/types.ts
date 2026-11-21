// SwiftDrop merchant API contract, as implemented in the SwiftDrop source (plan v3.5, section 3).
// Field names follow the Java records exactly; nothing here is invented.

export type ParcelSize = "SMALL" | "MEDIUM" | "LARGE";

/** delivery/api/ParcelStatus.java, in lifecycle order. */
export const SWIFTDROP_STATUSES = [
  "CREATED", "PICKED_UP", "AT_HUB", "IN_TRANSIT", "OUT_FOR_DELIVERY", "DELIVERY_ATTEMPT_FAILED",
  "DELIVERED", "RETURNING", "RETURNED", "CANCELLED", "FAILED",
] as const;
export type SwiftDropStatus = (typeof SWIFTDROP_STATUSES)[number];

/** StrideLK's DeliveryStatus enum: SwiftDrop's statuses + legacy ASSIGNED + UNKNOWN. */
export type DeliveryStatus = SwiftDropStatus | "ASSIGNED" | "UNKNOWN";

export const FINAL_STATUSES: readonly string[] = ["DELIVERED", "RETURNED", "CANCELLED", "FAILED"];
export const isSwiftDropStatus = (s: unknown): s is SwiftDropStatus =>
  typeof s === "string" && (SWIFTDROP_STATUSES as readonly string[]).includes(s);

/** OrderAddressRequest.java */
export type OrderAddress = {
  contactName: string;
  phone: string; // E.164, e.g. +94771234567
  line1: string;
  line2?: string;
  city: string;
  zoneId: string;
  postalCode?: string;
};

/** MerchantOrderRequest.java (POST /api/v1/merchant-orders). No fee, merchant or status field exists. */
export type MerchantOrderRequest = {
  merchantOrderReference: string;
  pickup: OrderAddress;
  dropoff: OrderAddress;
  size: ParcelSize;
  weightGrams: number;
  description?: string;
};

/** MerchantOrderCreatedResponse.java: 201 (new) or 200 (existing parcel for a repeated reference). */
export type MerchantOrderCreated = {
  id: string; // parcel ID
  merchantOrderReference: string;
  trackingNumber: string;
  status: string;
  fee: { amount: string; currency: string };
  createdAt: string;
};
export type CreateResult = MerchantOrderCreated & { httpStatus: 200 | 201 };

/** MerchantOrderResponse.java (GET /api/v1/merchant-orders/{ref}): no fee. */
export type MerchantOrder = {
  id: string;
  merchantOrderReference: string;
  trackingNumber: string;
  status: string;
  size: string;
  weightGrams: number;
  createdAt: string;
};

/** PriceQuoteRequest.java / PriceQuoteResponse.java (POST /api/v1/price-quotes). */
export type PriceQuoteRequest = { pickupZoneId: string; dropoffZoneId: string; size: ParcelSize; weightGrams: number };
export type PriceQuote = {
  amount: string; // e.g. "650.00"
  currency: string;
  pricingRuleId: string | null;
  breakdown: { baseFee: string; weightFee: string; sizeSurcharge: string } | null;
};

/** ZoneResponse.java (GET /api/v1/zones): active zones, no hub or district field. */
export type SwiftDropZoneDTO = { id: string; code: string; name: string };

export interface SwiftDropClient {
  readonly mode: "mock" | "live";
  quote(req: PriceQuoteRequest): Promise<PriceQuote>;
  createOrder(req: MerchantOrderRequest): Promise<CreateResult>;
  getOrder(merchantOrderReference: string): Promise<MerchantOrder>;
  listZones(): Promise<SwiftDropZoneDTO[]>;
}

/**
 * Error kinds (plan 4.5). `unavailable` = the parcel MAY exist (timeout, network, 408, 429, 5xx);
 * every other kind means SwiftDrop certainly created nothing.
 */
export type SwiftDropErrorKind =
  | "unavailable" | "auth" | "invalid" | "conflict" | "not_found" | "config" | "anomaly";

export class SwiftDropError extends Error {
  readonly kind: SwiftDropErrorKind;
  readonly status?: number;
  readonly invalidFields?: string[];
  constructor(message: string, opts: { kind: SwiftDropErrorKind; status?: number; invalidFields?: string[] }) {
    super(message);
    this.name = "SwiftDropError";
    this.kind = opts.kind;
    this.status = opts.status;
    this.invalidFields = opts.invalidFields;
  }
}

/** Maps an HTTP status to an error kind (plan 4.5). */
export function kindForStatus(status: number): SwiftDropErrorKind {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 408 || status === 429 || status >= 500) return "unavailable";
  return "invalid";
}
