import { createHmac, timingSafeEqual } from "crypto";

/** SwiftDrop's tolerance (WebhookSignature.DEFAULT_TOLERANCE): 5 minutes either way. */
export const TOLERANCE_SECONDS = 5 * 60;
const SCHEME = "v1=";

/**
 * X-SwiftDrop-Signature value: "v1=" + lowercase hex HMAC-SHA256 over "<timestamp>." + raw body bytes, keyed
 * with the UTF-8 bytes of the signing secret (whsec_…), timestamp in Unix SECONDS (WebhookSignature.java).
 */
export function signWebhook(rawBody: Buffer | string, timestampSeconds: string | number, secret: string) {
  return SCHEME + createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(`${timestampSeconds}.`)
    .update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody)
    .digest("hex");
}

type VerifyInput = { rawBody: Buffer; timestamp: string; signature: string; secrets: string[]; nowMs?: number };

export function verifyWebhook({ rawBody, timestamp, signature, secrets, nowMs = Date.now() }: VerifyInput):
  { ok: true } | { ok: false; reason: string } {
  if (!timestamp || !signature) return { ok: false, reason: "Missing signature headers" };
  if (!signature.startsWith(SCHEME)) return { ok: false, reason: "Unsupported signature scheme" };
  if (!/^\d{1,12}$/.test(timestamp.trim())) return { ok: false, reason: "Invalid timestamp" };
  const ts = Number(timestamp.trim());
  if (Math.abs(nowMs / 1000 - ts) > TOLERANCE_SECONDS) return { ok: false, reason: "Timestamp outside the 5-minute window" };

  const presentedHex = signature.slice(SCHEME.length).trim();
  if (!/^[0-9a-f]{64}$/i.test(presentedHex)) return { ok: false, reason: "Invalid signature" };
  const presented = Buffer.from(presentedHex, "hex");
  for (const secret of secrets) {
    if (!secret) continue;
    const expected = Buffer.from(signWebhook(rawBody, ts, secret).slice(SCHEME.length), "hex");
    if (expected.length === presented.length && timingSafeEqual(expected, presented)) return { ok: true };
  }
  return { ok: false, reason: "Invalid signature" };
}

/** Current secret first, then the previous one (rotation, plan 5.5). */
export function webhookSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  return [env.SWIFTDROP_WEBHOOK_SECRET ?? "", env.SWIFTDROP_WEBHOOK_SECRET_PREVIOUS ?? ""].filter(Boolean);
}

/**
 * SwiftDrop re-signs immediately after a secret rotation. Until the new secret is deployed here, a bad
 * signature is answered 503 (SwiftDrop retries) instead of 401 (final), but only inside an explicit window.
 */
export function inRotationWindow(env: NodeJS.ProcessEnv = process.env, nowMs = Date.now()): boolean {
  const until = env.SWIFTDROP_WEBHOOK_ROTATION_WINDOW_UNTIL;
  if (!until) return false;
  const t = Date.parse(until);
  return Number.isFinite(t) && nowMs < t;
}
