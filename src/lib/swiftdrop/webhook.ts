import { createHash, randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { orderStatusFor, toDbStatus, isFinalStatus } from "./apply";
import { orderRefPrefix } from "./client";
import { inRotationWindow, verifyWebhook, webhookSecrets } from "./signature";

export const MAX_BODY_BYTES = 64 * 1024;
export const PARCEL_EVENT = "parcel.status-changed";

/** Generic envelope (ParcelStatusChanged.java): every event type has these; unknown fields are ignored. */
const envelopeSchema = z.object({
  eventId: z.string().min(1).max(100),
  eventType: z.string().min(1).max(100),
  occurredAt: z.string().optional(),
});

/** data of parcel.status-changed (ParcelStatusChangedData.java). newStatus stays a string: new values may appear. */
const parcelDataSchema = z.object({
  parcelId: z.string().min(1).max(100),
  trackingNumber: z.string().min(1).max(60),
  previousStatus: z.string().max(60).nullable().optional(),
  newStatus: z.string().min(1).max(60),
  sequence: z.number().int().min(1),
  merchantOrderReference: z.string().max(100).nullable().optional(),
  failureReasonCode: z.string().max(60).nullable().optional(),
  hubCode: z.string().max(30).nullable().optional(),
  attempt: z.number().int().min(1).nullable().optional(),
});

export type WebhookResponse = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

type LogInput = {
  eventId?: string | null; type?: string | null; headerEventId?: string | null; signatureValid: boolean;
  result: string; error?: string | null; payload?: unknown; bodySha256?: string; bodyBytes?: number;
  sequence?: number | null; merchantOrderReference?: string | null;
};

/** Writes an unclaimed log row (eventId NULL). Never throws: logging must not break the response. */
export async function logWebhook(input: LogInput) {
  try {
    await db.webhookEvent.create({
      data: {
        eventId: null,
        type: input.type ?? null,
        headerEventId: input.headerEventId ?? null,
        signatureValid: input.signatureValid,
        result: input.result,
        error: input.error?.slice(0, 500) ?? null,
        payload: input.payload === undefined ? Prisma.JsonNull : (input.payload as Prisma.InputJsonValue),
        bodySha256: input.bodySha256 ?? null,
        bodyBytes: input.bodyBytes ?? null,
        sequence: input.sequence ?? null,
        merchantOrderReference: input.merchantOrderReference ?? null,
      },
    });
  } catch (e) {
    console.error("[webhook] could not write log:", e instanceof Error ? e.message : e);
  }
}

class OrderNotFound extends Error {}

const isBusy = (e: unknown) => {
  const s = String((e as { code?: string; message?: string })?.code ?? "") + " " + String((e as Error)?.message ?? "");
  return /55P03|57014|lock timeout|statement timeout|P2028|P2024|Transaction already closed|timed out/i.test(s);
};

/**
 * Processes one SwiftDrop webhook request (plan 5.2). Pure function of (raw body, headers): the route only
 * adapts it to HTTP. Response codes follow SwiftDrop's retry rules: 2xx done; 5xx retried; other 4xx final.
 */
export async function processWebhook(rawBody: Buffer, header: (name: string) => string | null, env: NodeJS.ProcessEnv = process.env): Promise<WebhookResponse> {
  const bodyBytes = rawBody.length;
  const bodySha256 = createHash("sha256").update(rawBody).digest("hex");
  const headerEventId = header("x-swiftdrop-event-id")?.slice(0, 100) ?? null;
  const headerType = header("x-swiftdrop-event-type")?.slice(0, 100) ?? null;

  if (bodyBytes > MAX_BODY_BYTES) {
    await logWebhook({ type: headerType, headerEventId, signatureValid: false, result: "REJECTED", error: "Body too large", bodySha256, bodyBytes });
    return { status: 413, body: { error: "Payload too large" } };
  }

  const secrets = webhookSecrets(env);
  if (secrets.length === 0) {
    console.error("[webhook] SWIFTDROP_WEBHOOK_SECRET is not set");
    await logWebhook({ type: headerType, headerEventId, signatureValid: false, result: "CONFIG_ERROR", error: "No webhook secret configured", bodySha256, bodyBytes });
    return { status: 500, body: { error: "Webhook not configured" } };
  }

  // 1. Signature over the RAW bytes. Rejected bodies are never stored (only size and hash).
  const check = verifyWebhook({
    rawBody, timestamp: header("x-swiftdrop-timestamp") ?? "", signature: header("x-swiftdrop-signature") ?? "", secrets,
  });
  if (!check.ok) {
    const rotating = check.reason === "Invalid signature" && inRotationWindow(env);
    await logWebhook({ type: headerType, headerEventId, signatureValid: false, result: "REJECTED", error: check.reason + (rotating ? " (rotation window: 503)" : ""), bodySha256, bodyBytes });
    return rotating
      ? { status: 503, body: { error: "Signature not verifiable yet" }, headers: { "Retry-After": "60" } }
      : { status: 401, body: { error: check.reason } };
  }

  // 2. Generic envelope. A signed but malformed event is a SwiftDrop/StrideLK mismatch: 500, so it is retried
  //    and can succeed after a fix, instead of being lost with a final 4xx.
  let json: unknown;
  try { json = JSON.parse(rawBody.toString("utf8")); } catch { json = undefined; }
  const env1 = envelopeSchema.safeParse(json);
  if (!env1.success) {
    await logWebhook({ type: headerType, headerEventId, signatureValid: true, result: "SCHEMA_ERROR", error: "eventId or eventType missing", bodySha256, bodyBytes });
    return { status: 500, body: { error: "Unrecognised event" } };
  }
  const { eventId, eventType } = env1.data;
  const headerNote = headerEventId && headerEventId !== eventId ? `header event ID ${headerEventId} differs from body` : null;

  // 3. Other event types: claimed as IGNORED (acknowledged once, deduplicated)
  if (eventType !== PARCEL_EVENT) {
    const claimed = await db.$executeRaw`
      INSERT INTO "WebhookEvent" ("id", "eventId", "type", "signatureValid", "result", "error", "headerEventId", "bodySha256", "bodyBytes", "receivedAt")
      VALUES (${randomUUID()}, ${eventId}, ${eventType}, true, 'IGNORED', ${headerNote}, ${headerEventId}, ${bodySha256}, ${bodyBytes}, now())
      ON CONFLICT ("eventId") DO NOTHING`;
    return { status: 200, body: { ok: true, ignored: true, duplicate: claimed === 0 } };
  }

  const data = parcelDataSchema.safeParse((json as { data?: unknown }).data);
  if (!data.success) {
    const msg = data.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    await logWebhook({ type: eventType, headerEventId, signatureValid: true, result: "SCHEMA_ERROR", error: msg, bodySha256, bodyBytes });
    return { status: 500, body: { error: "Invalid parcel event" } };
  }
  const d = data.data;
  const occurredAt = env1.data.occurredAt && !Number.isNaN(Date.parse(env1.data.occurredAt)) ? new Date(env1.data.occurredAt) : new Date();
  const payload = json as Prisma.InputJsonValue; // IDs and codes only (SwiftDrop sends no personal data)

  // 4. Claim + apply in ONE short transaction, with lock/statement limits (overall deadline ≈ 6 s, plan 5.2.1)
  try {
    const result = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '1500ms'`);
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '2000ms'`);

      const claimId = randomUUID();
      const claimed = await tx.$executeRaw`
        INSERT INTO "WebhookEvent" ("id", "eventId", "type", "signatureValid", "result", "error", "payload", "sequence", "merchantOrderReference", "headerEventId", "bodySha256", "bodyBytes", "receivedAt")
        VALUES (${claimId}, ${eventId}, ${eventType}, true, 'PROCESSING', ${headerNote}, ${JSON.stringify(payload)}::jsonb, ${d.sequence}, ${d.merchantOrderReference ?? null}, ${headerEventId}, ${bodySha256}, ${bodyBytes}, now())
        ON CONFLICT ("eventId") DO NOTHING`;
      if (claimed === 0) return { result: "DUPLICATE" as const };

      const finish = async (r: string, error?: string) => {
        await tx.webhookEvent.update({ where: { id: claimId }, data: { result: r, error: [headerNote, error].filter(Boolean).join("; ") || null } });
        return { result: r };
      };

      // Find the order: our reference first, then parcel ID, then tracking number
      const ref = d.merchantOrderReference ?? null;
      const ors: Prisma.OrderWhereInput[] = [{ swiftdropParcelId: d.parcelId }, { trackingNumber: d.trackingNumber }];
      if (ref) ors.unshift({ merchantOrderReference: ref });
      const found = await tx.order.findFirst({ where: { OR: ors }, select: { id: true } });
      if (!found) {
        const prefix = orderRefPrefix();
        if (!ref || !prefix || !ref.startsWith(prefix)) return finish("FOREIGN_REFERENCE", `reference ${ref ?? "none"}`);
        throw new OrderNotFound(`No order for reference ${ref}`); // rolls back the claim → 500 → SwiftDrop retries
      }

      await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${found.id} FOR UPDATE`;
      const order = await tx.order.findUniqueOrThrow({ where: { id: found.id } });

      if (order.swiftdropParcelId && order.swiftdropParcelId !== d.parcelId) return finish("ANOMALY", "parcel ID differs from the order's");
      const sameSeq = await tx.deliveryEvent.findUnique({ where: { orderId_sequence: { orderId: order.id, sequence: d.sequence } } });
      if (sameSeq) return finish("ANOMALY", `sequence ${d.sequence} already recorded with another event`);

      const status = toDbStatus(d.newStatus);
      const event = {
        orderId: order.id, status, statusRaw: d.newStatus, sequence: d.sequence, eventId, hubCode: d.hubCode ?? null,
        attempt: d.attempt ?? null, failureReasonCode: d.failureReasonCode ?? null, occurredAt,
      };

      // Final-status lock (explicit NULL handling: a NULL status is never "final")
      if (isFinalStatus(order.deliveryStatus)) {
        await tx.deliveryEvent.create({ data: { ...event, disposition: "AFTER_FINAL" } });
        return finish("AFTER_FINAL");
      }
      if (d.sequence <= order.deliverySequence) {
        await tx.deliveryEvent.create({ data: { ...event, disposition: "STALE" } });
        return finish("STALE");
      }

      // Apply. A CREATED placeholder written by the create response gets this event's sequence and ID.
      const placeholder = status === "CREATED"
        ? await tx.deliveryEvent.findFirst({ where: { orderId: order.id, status: "CREATED", sequence: null } })
        : null;
      if (placeholder) {
        await tx.deliveryEvent.update({ where: { id: placeholder.id }, data: { sequence: d.sequence, eventId, statusRaw: d.newStatus, occurredAt } });
      } else {
        await tx.deliveryEvent.create({ data: { ...event, disposition: "APPLIED" } });
      }
      await tx.order.update({
        where: { id: order.id },
        data: {
          deliveryStatus: status,
          deliveryStatusRaw: d.newStatus,
          deliverySequence: d.sequence,
          deliveryAttempt: d.attempt ?? order.deliveryAttempt,
          status: orderStatusFor(status === "UNKNOWN" ? null : status, order.status),
          ...(order.swiftdropParcelId ? {} : { swiftdropParcelId: d.parcelId }),
          ...(order.trackingNumber ? {} : { trackingNumber: d.trackingNumber }),
        },
      });
      return finish(status === "UNKNOWN" ? "UNKNOWN_STATUS" : "PROCESSED");
    }, { timeout: 3500, maxWait: 1000 });

    if (result.result === "DUPLICATE") return { status: 200, body: { ok: true, duplicate: true } };
    return { status: 200, body: { ok: true, result: result.result } };
  } catch (e) {
    if (e instanceof OrderNotFound) {
      await logWebhook({ type: eventType, headerEventId, signatureValid: true, result: "ORDER_NOT_FOUND", error: e.message, payload, bodySha256, bodyBytes, sequence: d.sequence, merchantOrderReference: d.merchantOrderReference });
      return { status: 500, body: { error: "Order not found yet" } };
    }
    if (isBusy(e)) {
      await logWebhook({ type: eventType, headerEventId, signatureValid: true, result: "BUSY", error: String((e as Error).message).slice(0, 200), bodySha256, bodyBytes, sequence: d.sequence });
      return { status: 503, body: { error: "Busy, retry later" }, headers: { "Retry-After": "5" } };
    }
    console.error("[webhook] apply failed:", e);
    await logWebhook({ type: eventType, headerEventId, signatureValid: true, result: "ERROR", error: String(e).slice(0, 500), bodySha256, bodyBytes, sequence: d.sequence });
    return { status: 500, body: { error: "Internal error" } };
  }
}
