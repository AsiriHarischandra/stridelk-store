import { LiveSwiftDropClient } from "./live";
import { MockSwiftDropClient } from "./mock";
import type { SwiftDropClient } from "./types";

let cached: SwiftDropClient | null = null;

export function getSwiftDropClient(): SwiftDropClient {
  if (cached) return cached;

  const mode = (process.env.SWIFTDROP_MODE ?? "mock").toLowerCase();
  if (mode === "live") {
    const baseUrl = process.env.SWIFTDROP_API_URL;
    const apiKey = process.env.SWIFTDROP_API_KEY;
    if (!baseUrl || !apiKey) throw new Error("SWIFTDROP_MODE=live needs SWIFTDROP_API_URL and SWIFTDROP_API_KEY");
    cached = new LiveSwiftDropClient({ baseUrl, apiKey });
  } else {
    cached = new MockSwiftDropClient();
  }
  return cached;
}