import {
  SwiftDropError,
  type CreateOrderRequest, type CreateOrderResult, type QuoteRequest, type QuoteResult, type SwiftDropClient,
} from "./types";

type Config = { baseUrl: string; apiKey: string; timeoutMs?: number };
type ErrorBody = { error?: { message?: string }; message?: string } | null;

export class LiveSwiftDropClient implements SwiftDropClient {
  readonly mode = "live" as const;
  constructor(private cfg: Config) {}

  private async request<T>(path: string, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, "")}${path}`, {
        method,
        headers: { "Content-Type": "application/json", "X-API-Key": this.cfg.apiKey, ...headers },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 8000),
        cache: "no-store",
      });
    } catch (e) {
      throw new SwiftDropError(`SwiftDrop unreachable: ${(e as Error).message}`, { retryable: true });
    }

    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }

    if (!res.ok) {
      const b = json as ErrorBody;
      const msg = b?.error?.message ?? b?.message ?? (text.slice(0, 200) || res.statusText);
      throw new SwiftDropError(`SwiftDrop ${res.status}: ${msg}`, {
        status: res.status,
        retryable: res.status >= 500 || res.status === 429, // 4xx = our request is wrong, don't retry
      });
    }
    return json as T;
  }

  async quote(req: QuoteRequest): Promise<QuoteResult> {
    // ⚠️ Response shape not fixed in the design doc yet: confirm with the SwiftDrop team
    const json = await this.request<{ data: { totalFee?: number; fee?: number; amount?: number } }>(
      "/api/v1/pricing/quote", "POST", req,
    );
    const fee = json.data.totalFee ?? json.data.fee ?? json.data.amount;
    if (typeof fee !== "number") throw new SwiftDropError("Unexpected quote response", { retryable: false });
    return { fee, currency: "LKR", source: "swiftdrop" };
  }

  async createOrder(req: CreateOrderRequest, idempotencyKey: string): Promise<CreateOrderResult> {
    const json = await this.request<{ data: CreateOrderResult }>(
      "/api/v1/integrations/orders", "POST", req, { "Idempotency-Key": idempotencyKey },
    );
    return json.data; // 201 = created, 200 = same key replayed
  }
}