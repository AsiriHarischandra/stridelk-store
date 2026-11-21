/**
 * Best-effort, per-instance throttle for quote requests (plan 5.7). NOT a security control: serverless
 * instances don't share it. There is deliberately no quote cache (D8: every quote is fresh).
 */
const WINDOW_MS = 60_000;
export const MAX_QUOTES_PER_WINDOW = 20;

const hits = new Map<string, number[]>();

export function allowQuote(key: string, now = Date.now()): boolean {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_QUOTES_PER_WINDOW) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5_000) hits.clear(); // bound memory
  return true;
}

export function resetQuoteThrottle() {
  hits.clear();
}
