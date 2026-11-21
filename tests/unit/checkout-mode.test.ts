import { describe, expect, it } from "vitest";
import { configuredCheckoutMode, effectiveCheckoutMode } from "@/lib/checkout-mode";
import { LIVE_BOOKING_ALLOWED, liveBookingPermitted } from "@/lib/swiftdrop/client";

const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
const admin = { role: "ADMIN" };
const customer = { role: "CUSTOMER" };

describe("checkout mode (D5)", () => {
  it.each(["open", "admin_only", "closed", ""])("production + mock is closed for everyone (CHECKOUT_MODE=%s)", (m) => {
    const e = env({ VERCEL_ENV: "production", SWIFTDROP_MODE: "mock", CHECKOUT_MODE: m });
    expect(configuredCheckoutMode(e)).toBe("closed");
    expect(effectiveCheckoutMode(admin, e)).toBe("closed");
    expect(effectiveCheckoutMode(customer, e)).toBe("closed");
  });
  it("admin_only lets only admins through", () => {
    const e = env({ VERCEL_ENV: "production", SWIFTDROP_MODE: "live", CHECKOUT_MODE: "admin_only" });
    expect(effectiveCheckoutMode(admin, e)).toBe("open");
    expect(effectiveCheckoutMode(customer, e)).toBe("closed");
    expect(effectiveCheckoutMode(null, e)).toBe("closed");
  });
  it("preview + mock + open is open; closed is closed", () => {
    expect(effectiveCheckoutMode(null, env({ VERCEL_ENV: "preview", SWIFTDROP_MODE: "mock", CHECKOUT_MODE: "open" }))).toBe("open");
    expect(effectiveCheckoutMode(admin, env({ VERCEL_ENV: "preview", CHECKOUT_MODE: "closed" }))).toBe("closed");
  });
});


describe("live-booking gate", () => {
  it("is closed in code; only a SwiftDrop on this machine (outside Vercel) may be booked", () => {
    expect(LIVE_BOOKING_ALLOWED).toBe(false);
    expect(liveBookingPermitted(env({ SWIFTDROP_API_URL: "http://localhost:8080" }))).toBe(true);
    expect(liveBookingPermitted(env({ SWIFTDROP_API_URL: "http://127.0.0.1:8080/" }))).toBe(true);
    expect(liveBookingPermitted(env({ SWIFTDROP_API_URL: "http://localhost:8080", VERCEL_ENV: "preview" }))).toBe(false);
    expect(liveBookingPermitted(env({ SWIFTDROP_API_URL: "https://api.swiftdrop.lk" }))).toBe(false);
    expect(liveBookingPermitted(env({ SWIFTDROP_API_URL: "http://localhost.evil.com" }))).toBe(false);
  });
});
