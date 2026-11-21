import {
  kindForStatus, SwiftDropError,
  type CreateResult, type MerchantOrder, type MerchantOrderCreated, type MerchantOrderRequest,
  type PriceQuote, type PriceQuoteRequest, type SwiftDropClient, type SwiftDropZoneDTO,
} from "./types";

type Config = { baseUrl: string; apiKey: string };

/** RFC 9457 Problem Details, as SwiftDrop answers errors. */
type Problem = { title?: string; detail?: string; status?: number; invalidFields?: string[] } | null;

export const QUOTE_TIMEOUT_MS = 5_000;
export const CREATE_TIMEOUT_MS = 8_000;
export const READ_TIMEOUT_MS = 5_000;

/** The real SwiftDrop merchant API. The API key travels only in X-Api-Key, server to server. */
export class LiveSwiftDropClient implements SwiftDropClient {
  readonly mode = "live" as const;
  constructor(private cfg: Config) {}

  private async request(path: string, init: { method: string; body?: unknown; timeoutMs: number }) {
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, "")}${path}`, {
        method: init.method,
        headers: {
          Accept: "application/json",
          ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
          "X-Api-Key": this.cfg.apiKey,
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(init.timeoutMs),
        cache: "no-store",
        redirect: "error",
      });
    } catch (e) {
      // Timeout or network error: for a create, the parcel MAY exist (same reference is safe to resend)
      throw new SwiftDropError(`SwiftDrop unreachable: ${(e as Error).name}`, { kind: "unavailable" });
    }

    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }

    if (!res.ok) {
      const p = json as Problem;
      const detail = (p?.detail ?? p?.title ?? res.statusText ?? "").toString().slice(0, 200);
      throw new SwiftDropError(`SwiftDrop ${res.status}: ${detail}`, {
        kind: kindForStatus(res.status),
        status: res.status,
        invalidFields: Array.isArray(p?.invalidFields) ? p!.invalidFields.map(String) : undefined,
      });
    }
    return { status: res.status, json };
  }

  async quote(req: PriceQuoteRequest): Promise<PriceQuote> {
    const { json } = await this.request("/api/v1/price-quotes", { method: "POST", body: req, timeoutMs: QUOTE_TIMEOUT_MS });
    const q = json as PriceQuote | null;
    if (!q || typeof q.amount !== "string" || typeof q.currency !== "string") {
      throw new SwiftDropError("Unexpected quote response", { kind: "anomaly" });
    }
    return { amount: q.amount, currency: q.currency, pricingRuleId: q.pricingRuleId ?? null, breakdown: q.breakdown ?? null };
  }

  async createOrder(req: MerchantOrderRequest): Promise<CreateResult> {
    const { status, json } = await this.request("/api/v1/merchant-orders", {
      method: "POST", body: req, timeoutMs: CREATE_TIMEOUT_MS,
    });
    const c = json as MerchantOrderCreated | null;
    if (!c || typeof c.id !== "string" || typeof c.trackingNumber !== "string" || !c.fee
      || typeof c.fee.amount !== "string" || typeof c.fee.currency !== "string") {
      throw new SwiftDropError("Unexpected create response", { kind: "anomaly", status });
    }
    return { ...c, httpStatus: status === 201 ? 201 : 200 };
  }

  async getOrder(merchantOrderReference: string): Promise<MerchantOrder> {
    const { json } = await this.request(
      `/api/v1/merchant-orders/${encodeURIComponent(merchantOrderReference)}`,
      { method: "GET", timeoutMs: READ_TIMEOUT_MS },
    );
    const o = json as MerchantOrder | null;
    if (!o || typeof o.id !== "string" || typeof o.trackingNumber !== "string") {
      throw new SwiftDropError("Unexpected order response", { kind: "anomaly" });
    }
    return o;
  }

  async listZones(): Promise<SwiftDropZoneDTO[]> {
    const { json } = await this.request("/api/v1/zones", { method: "GET", timeoutMs: READ_TIMEOUT_MS });
    if (!Array.isArray(json)) throw new SwiftDropError("Unexpected zones response", { kind: "anomaly" });
    return (json as SwiftDropZoneDTO[]).filter((z) => typeof z?.id === "string" && typeof z?.code === "string")
      .map((z) => ({ id: z.id, code: z.code, name: String(z.name ?? z.code) }));
  }
}
