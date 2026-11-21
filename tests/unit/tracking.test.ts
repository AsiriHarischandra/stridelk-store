import { describe, expect, it } from "vitest";
import { buildMilestones, eventLabel, isFinal, toStatusDTO } from "@/lib/tracking";
import { simulatedStatus } from "@/lib/swiftdrop/simulator";
import { bookingState, canAutoRetry, canRemap, canResend, type BookingState } from "@/lib/orders";

const baseOrder = {
  id: "o1", orderNumber: 10001, status: "CONFIRMED", deliveryStatus: "AT_HUB", deliveryStatusRaw: "AT_HUB",
  trackingNumber: "SD1", trackingUrl: null, updatedAt: new Date(), phone: "+94771234567", line1: "secret street",
  carrierFeeAmount: "999.00", swiftdropBookingPayload: { x: 1 }, lastSyncError: "err",
} as never;

describe("status DTO (privacy) and timeline", () => {
  it("contains no address, phone, carrier fee, payload or internals; hides AFTER_FINAL", () => {
    const ev = (status: string, sequence: number, disposition: string | null) => ({
      id: `e${sequence}`, orderId: "o1", status, statusRaw: status, sequence, eventId: null, hubCode: null, attempt: null,
      failureReasonCode: null, disposition, note: null, failureReason: null, occurredAt: new Date(2026, 0, sequence), createdAt: new Date(),
    });
    const dto = toStatusDTO({ ...(baseOrder as object), events: [ev("CREATED", 1, "APPLIED"), ev("PICKED_UP", 2, null), ev("IN_TRANSIT", 9, "AFTER_FINAL")] } as never);
    const json = JSON.stringify(dto);
    for (const secret of ["secret street", "+9477", "999.00", "carrierFee", "swiftdropBookingPayload", "lastSyncError"]) expect(json).not.toContain(secret);
    expect(dto.events.map((e) => e.status)).toEqual(["CREATED", "PICKED_UP"]);
  });

  it("final statuses are exactly SwiftDrop's four", () => {
    for (const s of ["DELIVERED", "RETURNED", "CANCELLED", "FAILED"]) expect(isFinal({ deliveryStatus: s })).toBe(true);
    for (const s of [null, "CREATED", "DELIVERY_ATTEMPT_FAILED", "RETURNING", "UNKNOWN"]) expect(isFinal({ deliveryStatus: s })).toBe(false);
  });

  it("labels unknown statuses from the raw value; milestones end in Returned/Cancelled", () => {
    expect(eventLabel({ status: "UNKNOWN", statusRaw: "PARKED", hubCode: null, attempt: null })).toBe("Update from SwiftDrop: Parked");
    const dto = { orderNumber: 1, status: "RETURNED", deliveryStatus: "RETURNED", deliveryStatusRaw: "RETURNED", trackingNumber: "x", trackingUrl: null, updatedAt: "", events: [] };
    expect(buildMilestones(dto).at(-1)).toMatchObject({ label: "Returned", state: "failed" });
  });

  it("simulator follows SwiftDrop's lifecycle", () => {
    expect(simulatedStatus("next", "CREATED")).toBe("PICKED_UP");
    expect(simulatedStatus("cancel", "CREATED")).toBe("CANCELLED");
    expect(simulatedStatus("cancel", "PICKED_UP")).toBeNull();
    expect(simulatedStatus("fail_attempt", "OUT_FOR_DELIVERY")).toBe("DELIVERY_ATTEMPT_FAILED");
    expect(simulatedStatus("next", "DELIVERED")).toBeNull();
  });
});

describe("booking states and retry/remap eligibility (plan 12.2, 12.3)", () => {
  const o = (x: object) => ({ swiftdropParcelId: null, trackingNumber: null, lastSyncAt: null, lastSyncErrorKind: null, syncAttempts: 0, ...x });
  const now = Date.now();
  it("derives states", () => {
    expect(bookingState(o({}), now)).toBe("not_attempted");
    expect(bookingState(o({ syncAttempts: 1, lastSyncAt: new Date(now - 10_000) }), now)).toBe("in_flight");
    expect(bookingState(o({ syncAttempts: 1, lastSyncAt: new Date(now - 120_000) }), now)).toBe("ambiguous");
    expect(bookingState(o({ syncAttempts: 1, lastSyncErrorKind: "conflict" }), now)).toBe("conflict");
    expect(bookingState(o({ swiftdropParcelId: "p" }), now)).toBe("booked");
  });
  it("retry-all picks only safe states; remap only where no parcel can exist", () => {
    const states = (s: string[]) => s as BookingState[];
    expect(states(["not_attempted", "ambiguous", "unavailable", "not_found", "paused"]).every((s) => canAutoRetry(s))).toBe(true);
    expect(states(["in_flight", "auth", "config", "invalid", "conflict", "anomaly", "mode_mismatch", "booked"]).some((s) => canAutoRetry(s))).toBe(false);
    expect(canResend("anomaly")).toBe(false);
    expect(canRemap("conflict")).toBe(true);
    expect(canRemap("ambiguous")).toBe(false);
    expect(canRemap("unavailable")).toBe(false);
    expect(canRemap("invalid")).toBe(false);
    expect(canRemap("invalid", true)).toBe(true);
  });
});
