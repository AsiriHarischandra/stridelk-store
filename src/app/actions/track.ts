"use server";

import { redirect } from "next/navigation";
import { findByTrackingNumber, normalizeTrackingNumber } from "@/lib/tracking-lookup";

export type TrackState = { error?: string; values?: { ref: string } } | undefined;

/** Tracking number only: opens the public tracking page (delivery status, no personal details). */
export async function trackOrder(_prev: TrackState, formData: FormData): Promise<TrackState> {
  const ref = String(formData.get("ref") ?? "").slice(0, 60);
  const tn = normalizeTrackingNumber(ref);
  if (!tn) {
    return { error: "Enter your SwiftDrop tracking number. It starts with SD, for example SD7K3M9Q2XWB.", values: { ref } };
  }
  const order = await findByTrackingNumber(tn);
  if (!order) {
    return { error: "We couldn't find a delivery with that tracking number. Please check it and try again.", values: { ref } };
  }
  redirect(`/track/${encodeURIComponent(tn)}`);
}
