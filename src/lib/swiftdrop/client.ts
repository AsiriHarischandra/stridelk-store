import { LiveSwiftDropClient } from "./live";
import { MockSwiftDropClient } from "./mock";
import type { SwiftDropClient } from "./types";

export type SwiftDropMode = "mock" | "live";

/**
 * Code-level live-booking gate (plan 15). While false, StrideLK never POSTs a booking to the live
 * SwiftDrop API, whatever SWIFTDROP_MODE says (quotes and zone sync still work, for verification).
 * Flip to true only in its own reviewed PR, after webhook security, status processing and recovery
 * have passed their tests (plan Phase 8).
 */
export const LIVE_BOOKING_ALLOWED = false;

/**
 * Whether this process may POST a live booking. Besides the code-level gate, a SwiftDrop running on THIS
 * machine (http://localhost or 127.0.0.1, outside Vercel) is allowed, so the integration can be tested end to
 * end against a local SwiftDrop without opening live booking for any deployed environment.
 */
export function liveBookingPermitted(env: NodeJS.ProcessEnv = process.env): boolean {
  if (LIVE_BOOKING_ALLOWED) return true;
  const url = env.SWIFTDROP_API_URL ?? "";
  return !env.VERCEL_ENV && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(url);
}

export function currentMode(): SwiftDropMode {
  return (process.env.SWIFTDROP_MODE ?? "mock").trim().toLowerCase() === "live" ? "live" : "mock";
}

/** Live-mode configuration problems (names only, never values). Empty in mock mode. */
export function liveConfigIssues(): string[] {
  if (currentMode() !== "live") return [];
  const issues: string[] = [];
  const url = process.env.SWIFTDROP_API_URL ?? "";
  if (!url) issues.push("SWIFTDROP_API_URL is not set");
  else if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?/.test(url)) {
    issues.push("SWIFTDROP_API_URL must be https (or http://localhost for local testing)");
  }
  if (!process.env.SWIFTDROP_API_KEY) issues.push("SWIFTDROP_API_KEY is not set");
  if (!process.env.SWIFTDROP_ORDER_REF_PREFIX) issues.push("SWIFTDROP_ORDER_REF_PREFIX is not set");
  if (!process.env.STORE_PICKUP_ZONE_ID) issues.push("STORE_PICKUP_ZONE_ID is not set");
  return issues;
}

const cache: Partial<Record<SwiftDropMode, SwiftDropClient>> = {};
let override: SwiftDropClient | null = null;

export function getSwiftDropClient(): SwiftDropClient {
  if (override) return override;
  const mode = currentMode();
  const hit = cache[mode];
  if (hit) return hit;
  if (mode === "live") {
    const baseUrl = process.env.SWIFTDROP_API_URL;
    const apiKey = process.env.SWIFTDROP_API_KEY;
    if (!baseUrl || !apiKey) throw new Error("SWIFTDROP_MODE=live needs SWIFTDROP_API_URL and SWIFTDROP_API_KEY");
    return (cache.live = new LiveSwiftDropClient({ baseUrl, apiKey }));
  }
  return (cache.mock = new MockSwiftDropClient());
}

/** Tests only: replace the client (pass null to restore). */
export function setSwiftDropClientForTests(client: SwiftDropClient | null) {
  override = client;
}

/** Reference prefix: required in live mode (config check); mock defaults to "SLKMOCK-". */
export function orderRefPrefix(): string {
  return process.env.SWIFTDROP_ORDER_REF_PREFIX || (currentMode() === "mock" ? "SLKMOCK-" : "");
}
