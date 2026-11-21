import { describe, expect, it } from "vitest";
import { inRotationWindow, signWebhook, verifyWebhook } from "@/lib/swiftdrop/signature";

// Generated once with SwiftDrop's own WebhookSignature.sign (merchant/infrastructure/webhook), compiled standalone.
const VECTORS = [
  { secret: "whsec_test_secret", ts: 1795000000, body: '{"eventId":"0f4b2e9a-1","eventType":"parcel.status-changed"}', sig: "v1=14bb150a9cdc6959595d63c51dec8015a7e9e90c50e1fb73e4654ef4b1979f1a" },
  { secret: "whsec_k7m2q9xw4ht1abc", ts: 1795001234, body: "{}", sig: "v1=3e485a9e65d884d14e4188d2fdcea92268b14e7433d2bcdf9a609cbae9265346" },
  { secret: "whsec_unicode_ü", ts: 1700000000, body: '{"note":"Colombo – කොළඹ"}', sig: "v1=0ffcd7b0feeb37cea0e476ed7f4fa31b5eabe2d3fc1c7affc185c0725c57316a" },
];

describe("webhook signature (v1=, SwiftDrop's scheme)", () => {
  it.each(VECTORS)("matches SwiftDrop's WebhookSignature.sign for $secret", (v) => {
    expect(signWebhook(Buffer.from(v.body, "utf8"), v.ts, v.secret)).toBe(v.sig);
    expect(verifyWebhook({ rawBody: Buffer.from(v.body, "utf8"), timestamp: String(v.ts), signature: v.sig, secrets: [v.secret], nowMs: v.ts * 1000 })).toEqual({ ok: true });
  });

  it("rejects a one-byte change, a wrong secret, the old sha256= scheme and stale timestamps", () => {
    const v = VECTORS[0];
    const now = v.ts * 1000;
    const body = Buffer.from(v.body + " ", "utf8");
    expect(verifyWebhook({ rawBody: body, timestamp: String(v.ts), signature: v.sig, secrets: [v.secret], nowMs: now }).ok).toBe(false);
    expect(verifyWebhook({ rawBody: Buffer.from(v.body), timestamp: String(v.ts), signature: v.sig, secrets: ["whsec_other"], nowMs: now }).ok).toBe(false);
    expect(verifyWebhook({ rawBody: Buffer.from(v.body), timestamp: String(v.ts), signature: v.sig.replace("v1=", "sha256="), secrets: [v.secret], nowMs: now }).ok).toBe(false);
    expect(verifyWebhook({ rawBody: Buffer.from(v.body), timestamp: String(v.ts), signature: v.sig, secrets: [v.secret], nowMs: (v.ts + 301) * 1000 }).ok).toBe(false);
    expect(verifyWebhook({ rawBody: Buffer.from(v.body), timestamp: String(v.ts * 1000), signature: v.sig, secrets: [v.secret], nowMs: now }).ok).toBe(false); // ms, not s
  });

  it("accepts the previous secret while it is configured (rotation)", () => {
    const v = VECTORS[1];
    expect(verifyWebhook({ rawBody: Buffer.from(v.body), timestamp: String(v.ts), signature: v.sig, secrets: ["whsec_new", v.secret], nowMs: v.ts * 1000 }).ok).toBe(true);
  });

  it("rotation window only before its end time", () => {
    expect(inRotationWindow({ SWIFTDROP_WEBHOOK_ROTATION_WINDOW_UNTIL: "2030-01-01T00:00:00Z" } as unknown as NodeJS.ProcessEnv, Date.parse("2029-12-31T00:00:00Z"))).toBe(true);
    expect(inRotationWindow({ SWIFTDROP_WEBHOOK_ROTATION_WINDOW_UNTIL: "2030-01-01T00:00:00Z" } as unknown as NodeJS.ProcessEnv, Date.parse("2030-01-02T00:00:00Z"))).toBe(false);
    expect(inRotationWindow({} as unknown as NodeJS.ProcessEnv)).toBe(false);
  });
});
