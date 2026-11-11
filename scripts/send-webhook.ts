/**
 * Sends a signed test webhook to the store.
 * Usage: npm run webhook:test -- <orderNumber> <STATUS> [--bad-signature] [--old] [--twice]
 */
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { signWebhook } from "../src/lib/swiftdrop/signature";

async function main() {
  const [orderNumber, status = "ASSIGNED", ...flags] = process.argv.slice(2);
  if (!orderNumber) {
    console.log("Usage: npm run webhook:test -- <orderNumber> <STATUS> [--bad-signature] [--old] [--twice]");
    process.exit(1);
  }

  const secret = process.env.SWIFTDROP_WEBHOOK_SECRET;
  if (!secret) throw new Error("SWIFTDROP_WEBHOOK_SECRET missing from .env");
  const url = `${process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"}/api/webhooks/swiftdrop`;

  const db = new PrismaClient();
  const order = /^\d+$/.test(orderNumber)
    ? await db.order.findUnique({ where: { orderNumber: Number(orderNumber) } })
    : null;
  await db.$disconnect();

  const body = JSON.stringify({
    eventId: `evt_test_${randomUUID()}`,
    type: "parcel.status_changed",
    occurredAt: new Date().toISOString(),
    data: {
      trackingNumber: order?.trackingNumber ?? "SD-UNKNOWN",
      externalOrderRef: orderNumber,
      status,
      previousStatus: order?.deliveryStatus ?? null,
      note: `Test webhook: ${status}`,
      failureReason: status === "FAILED" ? "Customer not available" : null,
    },
  });

  const timestamp = String(Math.floor(Date.now() / 1000) - (flags.includes("--old") ? 10 * 60 : 0));
  const signature = flags.includes("--bad-signature") ? "sha256=" + "0".repeat(64) : signWebhook(body, timestamp, secret);

  const send = async (n: number) => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SwiftDrop-Event": "parcel.status_changed",
        "X-SwiftDrop-Delivery-Id": `dlv_test_${randomUUID()}`,
        "X-SwiftDrop-Timestamp": timestamp,
        "X-SwiftDrop-Signature": signature,
      },
      body,
    });
    console.log(`#${n} → ${res.status} ${await res.text()}`);
  };

  await send(1);
  if (flags.includes("--twice")) await send(2); // same eventId → must be ignored as duplicate
}

main().catch((e) => { console.error(e); process.exit(1); });