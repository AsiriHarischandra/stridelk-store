import { NextResponse } from "next/server";
import { toStatusDTO } from "@/lib/tracking";
import { findByTrackingNumber } from "@/lib/tracking-lookup";

export const dynamic = "force-dynamic";

/** Public status by tracking number: the same customer status DTO (no personal details), for polling. */
export async function GET(_req: Request, { params }: { params: Promise<{ trackingNumber: string }> }) {
  const order = await findByTrackingNumber(decodeURIComponent((await params).trackingNumber));
  if (!order?.trackingNumber) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(toStatusDTO(order), { headers: { "Cache-Control": "no-store" } });
}
