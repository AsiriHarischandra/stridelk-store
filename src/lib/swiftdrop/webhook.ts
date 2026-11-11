import { Prisma } from "@prisma/client";
import { z } from "zod";
import { db } from "@/lib/db";
import { DELIVERY_STATUSES, type DeliveryStatus } from "./types";

export const webhookSchema = z.object({
  eventId: z.string().min(1).max(100),
  type: z.string().min(1),
  occurredAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), { message: "Invalid occurredAt" }),
  data: z.object({
    trackingNumber: z.string().min(1).max(60),
    externalOrderRef: z.string().min(1).max(40),
    status: z.enum(DELIVERY_STATUSES),
    previousStatus: z.enum(DELIVERY_STATUSES).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
    failureReason: z.string().max(500).nullable().optional(),
  }),
});
export type WebhookPayload = z.infer<typeof webhookSchema>;

type LogInput = {
  eventId?: string | null;
  type?: string | null;
  deliveryId?: string | null;
  signatureValid: boolean;
  result: "PROCESSED" | "REJECTED" | "IGNORED" | "ORDER_NOT_FOUND" | "ERROR";
  error?: string | null;
  payload?: unknown;
};

/** Writes to the webhook log. Never throws: logging must not break the response. */
export async function logWebhook(input: LogInput) {
  try {
    await db.webhookEvent.create({
      data: {
        eventId: input.eventId ?? null, // only PROCESSED rows keep eventId (so failed events can be retried)
        type: input.type ?? null,
        deliveryId: input.deliveryId ?? null,
        signatureValid: input.signatureValid,
        result: input.result,
        error: input.error ?? null,
        payload: input.payload === undefined ? Prisma.JsonNull : (input.payload as Prisma.InputJsonValue),
      },
    });
  } catch (e) {
    console.error("[webhook] could not write log:", e);
  }
}

// Order of the normal journey; FAILED ranks with DELIVERED (both final)
const RANK: Record<DeliveryStatus, number> = {
  CREATED: 0, ASSIGNED: 1, PICKED_UP: 2, IN_TRANSIT: 3, OUT_FOR_DELIVERY: 4, DELIVERED: 5, FAILED: 5,
};

/** Don't let a late or retried old event move the order backwards. Allow re-attempts after FAILED. */
function shouldApply(current: DeliveryStatus | null, next: DeliveryStatus) {
  if (!current || current === "FAILED") return true;
  if (current === "DELIVERED") return false;
  return RANK[next] >= RANK[current];
}

const orderStatusFor = (s: DeliveryStatus) =>
  s === "DELIVERED" ? "DELIVERED" : s === "FAILED" ? "FAILED" : "CONFIRMED";

/** Applies a verified, validated event. Returns the HTTP status + body to send back. */
export async function applyStatusEvent(event: WebhookPayload, deliveryId: string | null) {
  const payload = JSON.parse(JSON.stringify(event)) as Prisma.InputJsonValue;

  // 1. Duplicate? (SwiftDrop retries, so the same eventId can arrive more than once)
  const seen = await db.webhookEvent.findUnique({ where: { eventId: event.eventId }, select: { id: true } });
  if (seen) return { httpStatus: 200, body: { ok: true, duplicate: true } };

  // 2. Find the order: externalOrderRef first (exists even before we saved the tracking number)
  const ref = event.data.externalOrderRef;
  const num = /^\d{1,9}$/.test(ref) ? Number(ref) : null;
  const order = await db.order.findFirst({
    where: { OR: [...(num ? [{ orderNumber: num }] : []), { trackingNumber: event.data.trackingNumber }] },
  });
  if (!order) {
    await logWebhook({ type: event.type, deliveryId, signatureValid: true, result: "ORDER_NOT_FOUND", payload,
      error: `No order for ref ${ref} / ${event.data.trackingNumber}` });
    return { httpStatus: 404, body: { error: "Order not found" } }; // non-2xx → SwiftDrop retries later
  }

  // 3. Apply: log (claims the eventId) + history row + maybe move the order forward, all-or-nothing
  const status = event.data.status;
  const apply = shouldApply(order.deliveryStatus, status);
  try {
    await db.$transaction([
      db.webhookEvent.create({
        data: { eventId: event.eventId, type: event.type, deliveryId, signatureValid: true, result: "PROCESSED", payload },
      }),
      db.deliveryEvent.create({
        data: {
          orderId: order.id,
          status,
          note: event.data.note ?? null,
          failureReason: event.data.failureReason ?? null,
          occurredAt: new Date(event.occurredAt),
        },
      }),
      ...(apply
        ? [db.order.update({
            where: { id: order.id },
            data: {
              deliveryStatus: status,
              status: orderStatusFor(status),
              trackingNumber: order.trackingNumber ?? event.data.trackingNumber,
            },
          })]
        : []),
    ]);
  } catch (e) {
    // Two copies of the same event arrived at the same moment: the unique eventId stopped the second
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      return { httpStatus: 200, body: { ok: true, duplicate: true } };
    }
    console.error("[webhook] apply failed:", e);
    await logWebhook({ type: event.type, deliveryId, signatureValid: true, result: "ERROR", payload, error: String(e).slice(0, 500) });
    return { httpStatus: 500, body: { error: "Internal error" } };
  }

  return { httpStatus: 200, body: { ok: true, applied: apply, orderNumber: order.orderNumber, status } };
}
