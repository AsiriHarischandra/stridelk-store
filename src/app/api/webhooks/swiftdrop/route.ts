import { NextResponse } from "next/server";
import { processWebhook } from "@/lib/swiftdrop/webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // Node's crypto; raw body bytes
export const maxDuration = 30;

/** SwiftDrop webhook receiver (plan 5). All logic lives in processWebhook; this only adapts it to HTTP. */
export async function POST(req: Request) {
  // The RAW bytes: the signature is over exactly these bytes, never over re-serialised JSON
  const rawBody = Buffer.from(await req.arrayBuffer());
  const result = await processWebhook(rawBody, (name) => req.headers.get(name));
  return NextResponse.json(result.body, { status: result.status, headers: result.headers });
}
