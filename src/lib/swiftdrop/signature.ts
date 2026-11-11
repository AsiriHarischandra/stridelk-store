import { createHmac, timingSafeEqual } from "crypto";

export const TOLERANCE_SECONDS = 5 * 60;

/** sha256=<hex> of HMAC-SHA256(`${timestamp}.${rawBody}`, secret) */
export function signWebhook(rawBody: string, timestamp: string, secret: string) {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

type VerifyInput = { rawBody: string; timestamp: string; signature: string; secret: string; now?: number };

export function verifyWebhook({ rawBody, timestamp, signature, secret, now = Date.now() }: VerifyInput):
  { ok: true } | { ok: false; reason: string } {
  if (!timestamp || !signature) return { ok: false, reason: "Missing signature headers" };

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: "Invalid timestamp" };
  const tsMs = ts > 1e12 ? ts : ts * 1000; // accept Unix seconds or milliseconds
  if (Math.abs(now - tsMs) > TOLERANCE_SECONDS * 1000) {
    return { ok: false, reason: "Timestamp outside the 5-minute window (possible replay)" };
  }

  const expected = Buffer.from(signWebhook(rawBody, timestamp, secret));
  const given = Buffer.from(signature.trim());
  // timingSafeEqual: comparison time doesn't leak how many characters matched
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "Invalid signature" };
  }
  return { ok: true };
}