import { NextResponse } from "next/server";
import { verifyWebhook } from "@/lib/swiftdrop/signature";
import { applyStatusEvent, logWebhook, webhookSchema } from "@/lib/swiftdrop/webhook";

export const dynamic = "force-dynamic";
export const runtime = "nodejs"; // needs Node's crypto

function safeJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { return { raw: raw.slice(0, 2000) }; }
}

export async function POST(req: Request) {
  // Read the RAW body: the signature is over these exact bytes, not re-serialised JSON
  const rawBody = await req.text();
  const header = (name: string) => req.headers.get(name) ?? "";
  const deliveryId = header("x-swiftdrop-delivery-id") || null;
  const eventHeader = header("x-swiftdrop-event") || null;

  const secret = process.env.SWIFTDROP_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[webhook] SWIFTDROP_WEBHOOK_SECRET is not set");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 500 });
  }

  // 1. Signature + timestamp
  const check = verifyWebhook({
    rawBody,
    timestamp: header("x-swiftdrop-timestamp"),
    signature: header("x-swiftdrop-signature"),
    secret,
  });
  if (!check.ok) {
    await logWebhook({ type: eventHeader, deliveryId, signatureValid: false, result: "REJECTED", error: check.reason, payload: safeJson(rawBody) });
    return NextResponse.json({ error: check.reason }, { status: 401 });
  }

  // 2. Shape of the body
  const parsed = webhookSchema.safeParse(safeJson(rawBody));
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    await logWebhook({ type: eventHeader, deliveryId, signatureValid: true, result: "REJECTED", error: msg, payload: safeJson(rawBody) });
    return NextResponse.json({ error: "Invalid payload", details: msg }, { status: 400 });
  }

  // 3. Only one event type for now; acknowledge others so SwiftDrop doesn't keep retrying them
  if (parsed.data.type !== "parcel.status_changed") {
    await logWebhook({ type: parsed.data.type, deliveryId, signatureValid: true, result: "IGNORED", payload: parsed.data });
    return NextResponse.json({ ok: true, ignored: true });
  }

  // 4. Apply
  const result = await applyStatusEvent(parsed.data, deliveryId);
  return NextResponse.json(result.body, { status: result.httpStatus });
}