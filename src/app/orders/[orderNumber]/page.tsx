import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { canViewOrder } from "@/lib/order-access";
import { getSession } from "@/lib/session";
import { formatLKR, formatLKRAmount } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { isFinal, toStatusDTO } from "@/lib/tracking";
import { bookingState, canRemap, canResend } from "@/lib/orders";
import { currentMode } from "@/lib/swiftdrop/client";
import { simulatedStatus, type SimAction } from "@/lib/swiftdrop/simulator";
import {
  fetchSwiftDropFee, reconcileOrderAction, remapOrderAction, resendToSwiftDrop, simulateDelivery,
} from "@/app/actions/admin";
import LiveOrderStatus from "@/components/LiveOrderStatus";
import RestockForm from "@/components/admin/RestockForm";

export const dynamic = "force-dynamic";

const SIM_LABELS: Record<SimAction, string> = {
  next: "Advance", fail_attempt: "Fail attempt", return: "Return to sender", cancel: "Cancel", lost: "Mark lost/damaged",
};

export default async function OrderPage({ params }: { params: Promise<{ orderNumber: string }> }) {
  const num = Number((await params).orderNumber);
  if (!Number.isInteger(num) || num <= 0 || num > 2_147_483_647) notFound();

  const order = await db.order.findUnique({
    where: { orderNumber: num },
    include: { items: true, events: true, deliveryQuote: true, swiftdropZone: true, restocks: true },
  });
  if (!order || !(await canViewOrder(order))) notFound();

  const isAdmin = (await getSession())?.role === "ADMIN";
  const fee = order.deliveryFeeAmount ? formatLKRAmount(order.deliveryFeeAmount) : formatLKR(order.deliveryFee ?? 0);
  const total = order.totalAmount ? formatLKRAmount(order.totalAmount) : formatLKR(order.total ?? 0);
  const grams = order.weightGrams ?? Math.round(order.weightKg * 1000);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-bold">Order #{order.orderNumber}</h1>
        <p className="text-sm text-gray-500">Placed {formatDateTime(order.createdAt)}</p>
      </div>

      {isAdmin && <AdminPanel order={order} />}

      <div className="mt-6 grid gap-6 md:grid-cols-3">
        <div className="md:col-span-2">
          <LiveOrderStatus key={order.updatedAt.toISOString()} initial={toStatusDTO(order)} />
        </div>

        <aside className="h-fit rounded-lg bg-white p-5 text-sm shadow-sm">
          <h2 className="font-semibold">Delivering to</h2>
          <p className="mt-2 text-gray-700">
            {order.customerName}<br />{order.line1}{order.line2 && <>, {order.line2}</>}<br />
            {order.city}, {order.district}<br />{order.phone}
          </p>
          {order.notes && <p className="mt-2 text-xs text-gray-500">Note: {order.notes}</p>}

          <h2 className="mt-4 font-semibold">Items</h2>
          <div className="mt-2 space-y-1 text-gray-700">
            {order.items.map((i) => (
              <div key={i.id} className="flex justify-between gap-2">
                <span>{i.productName} · UK {i.sizeUk} × {i.quantity}</span>
                <span className="shrink-0">{formatLKR(i.unitPrice * i.quantity)}</span>
              </div>
            ))}
          </div>
          <div className="mt-3 space-y-1 border-t pt-2">
            <div className="flex justify-between"><span>Subtotal</span><span>{formatLKR(order.subtotal)}</span></div>
            <div className="flex justify-between">
              <span>Delivery{order.deliveryType === "EXPRESS" ? " (Express, legacy)" : ""}</span><span>{fee}</span>
            </div>
            <div className="flex justify-between font-bold"><span>Total</span><span>{total}</span></div>
          </div>
          <p className="mt-3 text-xs text-gray-400">Parcel: {order.parcelSize} · {(grams / 1000).toFixed(1)} kg</p>
        </aside>
      </div>

      <Link href="/products" className="mt-6 inline-block text-sm text-gray-500 underline">Continue shopping</Link>
    </div>
  );
}

type FullOrder = Prisma.OrderGetPayload<{
  include: { items: true; events: true; deliveryQuote: true; swiftdropZone: true; restocks: true };
}>;

/** Admin-only: booking state, both fees, recovery actions, simulator, restock (never shown to customers). */
async function AdminPanel({ order }: { order: FullOrder }) {
  const state = bookingState(order);
  const mode = currentMode();
  const isMockOrder = order.swiftdropMode === "mock" && mode === "mock";
  const remapTargets = canRemap(state, /zoneId/.test(order.lastSyncError ?? "")) && order.swiftdropHubId
    ? await db.swiftDropZone.findMany({
        where: { hubId: order.swiftdropHubId, source: order.swiftdropMode ?? "mock", active: true, enabled: true, bookingEvidence: { not: "REJECTED_409" }, id: { not: order.swiftdropZoneId ?? "" } },
        orderBy: { code: "asc" },
      })
    : [];
  const diff = order.carrierFeeAmount && order.deliveryFeeAmount && order.carrierFeeCurrency === "LKR"
    ? order.carrierFeeAmount.minus(order.deliveryFeeAmount) : null;
  const feeStatus = !order.carrierFeeAmount ? "CARRIER_FEE_UNKNOWN"
    : order.carrierFeeCurrency !== "LKR" ? "CURRENCY_MISMATCH"
    : diff?.isZero() ? "MATCHED" : "DIFFERENT";
  const remapped = order.deliveryQuote && order.swiftdropZoneId !== order.deliveryQuote.dropoffZoneId;
  const afterFinal = order.events.filter((e) => e.disposition === "AFTER_FINAL");
  const restockable = (order.status === "RETURNED" || order.status === "CANCELLED") && order.restocks.length === 0;

  const Btn = ({ action, label, cls, extra }: { action: (fd: FormData) => Promise<void>; label: string; cls: string; extra?: Record<string, string> }) => (
    <form action={action}>
      <input type="hidden" name="orderId" value={order.id} />
      {extra && Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <button className={`rounded px-3 py-1.5 text-xs ${cls}`}>{label}</button>
    </form>
  );

  return (
    <div className="mt-4 space-y-3 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-950">
      <p className="font-semibold">Admin · SwiftDrop</p>
      <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
        <p>Mode: <b>{order.swiftdropMode ?? "legacy (mock)"}</b> · booking: <b>{state.replaceAll("_", " ")}</b></p>
        <p>Reference: <span className="font-mono">{order.merchantOrderReference ?? "—"}</span></p>
        <p>Zone: {order.swiftdropZone ? `${order.swiftdropZone.name} (${order.swiftdropZone.code})` : "—"}{remapped && " · zone remapped"}</p>
        <p>Parcel: <span className="font-mono">{order.swiftdropParcelId ?? "—"}</span></p>
        <p>Attempts: {order.syncAttempts}{order.lastSyncAt && ` · last ${formatDateTime(order.lastSyncAt)}`}</p>
        {order.lastSyncError && <p className="text-red-700">Last error: {order.lastSyncError}</p>}
      </div>

      <div className="grid gap-x-6 gap-y-1 rounded bg-white/70 p-3 sm:grid-cols-2">
        <p>Customer delivery fee (locked): <b>{order.deliveryFeeAmount ? formatLKRAmount(order.deliveryFeeAmount) : "legacy"}</b></p>
        <p>SwiftDrop fee: <b>{order.carrierFeeAmount ? `${order.carrierFeeAmount.toFixed(2)} ${order.carrierFeeCurrency}` : "not yet known"}</b>
          {order.carrierFeeSource && <span className="text-xs text-gray-500"> ({order.carrierFeeSource})</span>}</p>
        <p>Difference: <b className={diff && !diff.isZero() ? (diff.isPositive() ? "text-red-700" : "text-green-700") : ""}>
          {diff ? `${diff.isPositive() && !diff.isZero() ? "+" : ""}${diff.toFixed(2)}` : "—"}</b> · {feeStatus.replaceAll("_", " ").toLowerCase()}</p>
        <p>Quote: <span className="font-mono text-xs">{order.deliveryQuoteId ?? "—"}</span>
          {order.deliveryQuote && ` · quoted ${formatDateTime(order.deliveryQuote.swiftdropQuotedAt)}`}
          {order.carrierFeeRecordedAt && ` · booked ${formatDateTime(order.carrierFeeRecordedAt)}`}</p>
      </div>

      <div className="flex flex-wrap gap-2">
        {canResend(state) && <Btn action={resendToSwiftDrop} label="Send to SwiftDrop" cls="bg-red-600 text-white hover:bg-red-700" />}
        {order.merchantOrderReference && !isFinal(order) && <Btn action={reconcileOrderAction} label="Reconcile with SwiftDrop" cls="border border-blue-300 bg-white hover:bg-blue-100" />}
        {order.swiftdropParcelId && !order.carrierFeeAmount && <Btn action={fetchSwiftDropFee} label="Fetch SwiftDrop fee" cls="border border-blue-300 bg-white hover:bg-blue-100" />}
      </div>

      {remapTargets.length > 0 && (
        <form action={remapOrderAction} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="orderId" value={order.id} />
          <span>Routing remap (same district; customer fee unchanged):</span>
          <select name="zoneId" className="rounded border bg-white px-2 py-1">
            {remapTargets.map((z) => <option key={z.id} value={z.id}>{z.name} ({z.code})</option>)}
          </select>
          <button className="rounded bg-brand px-3 py-1.5 text-xs text-white hover:bg-brand-dark">Move order</button>
        </form>
      )}

      {isMockOrder && order.swiftdropParcelId && !isFinal(order) && (
        <div>
          <p className="text-xs">Mock courier simulator (sends a real signed webhook to <code>/api/webhooks/swiftdrop</code>):</p>
          <div className="mt-1 flex flex-wrap gap-2">
            {(Object.keys(SIM_LABELS) as SimAction[]).map((a) => {
              const next = simulatedStatus(a, order.deliveryStatus);
              return next ? <Btn key={a} action={simulateDelivery} extra={{ sim: a }} label={`${SIM_LABELS[a]} → ${next.replaceAll("_", " ")}`}
                cls={a === "next" ? "bg-brand text-white hover:bg-brand-dark" : "border border-red-300 bg-white text-red-700 hover:bg-red-50"} /> : null;
            })}
          </div>
        </div>
      )}

      {afterFinal.length > 0 && (
        <p className="text-xs text-gray-600">Ignored after final status: {afterFinal.map((e) => `${e.statusRaw ?? e.status} (seq ${e.sequence})`).join(", ")}</p>
      )}

      {restockable && (
        <div>
          <p className="font-semibold">Restock returned goods</p>
          <RestockForm orderId={order.id} lines={order.items.map((i) => ({ id: i.id, productName: i.productName, sizeUk: i.sizeUk, quantity: i.quantity }))} />
        </div>
      )}
      {order.restocks.length > 0 && (
        <p className="text-xs">Restocked: {order.restocks.map((r) => `${r.quantity} on ${formatDateTime(r.createdAt)}${r.note ? ` (${r.note})` : ""}`).join("; ")}</p>
      )}
    </div>
  );
}
