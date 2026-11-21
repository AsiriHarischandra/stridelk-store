import { db } from "@/lib/db";

/**
 * Public tracking is by SwiftDrop tracking number ONLY (e.g. SD7K3M9Q2XWB). Tracking numbers are random, so
 * they can't be guessed; order numbers are sequential, so they are never accepted here.
 */
export function normalizeTrackingNumber(input: string): string | null {
  const s = input.trim().toUpperCase().replace(/\s+/g, "");
  return /^SD[A-Z0-9-]{6,38}$/.test(s) ? s : null;
}

/** The order behind a tracking number, with its events, or null. Callers expose only the status DTO. */
export async function findByTrackingNumber(trackingNumber: string) {
  const tn = normalizeTrackingNumber(trackingNumber);
  if (!tn) return null;
  return db.order.findUnique({ where: { trackingNumber: tn }, include: { events: true } });
}
