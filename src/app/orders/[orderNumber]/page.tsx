import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { canViewOrder } from "@/lib/order-access";
import { getSession } from "@/lib/session";
import { formatLKR } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { isFinal ,toStatusDTO } from "@/lib/tracking";
import { advanceMockStatus,failMockDelivery, resendToSwiftDrop } from "@/app/actions/admin";
import LiveOrderStatus from "@/components/LiveOrderStatus";

import { nextMockStatus } from "@/lib/swiftdrop/simulator";


export default async function OrderPage({ params }: { params: Promise<{ orderNumber: string }> }) {
  const num = Number((await params).orderNumber);
  if (!Number.isInteger(num) || num <= 0 || num > 2_147_483_647) notFound();

  const order = await db.order.findUnique({ where: { orderNumber: num }, include: { items: true, events: true } });
  if (!order || !(await canViewOrder(order))) notFound();

  const isAdmin = (await getSession())?.role === "ADMIN";
  const isMock = (process.env.SWIFTDROP_MODE ?? "mock") === "mock";
  const next = nextMockStatus(order.deliveryStatus);


  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h1 className="text-2xl font-bold">Order #{order.orderNumber}</h1>
        <p className="text-sm text-gray-500">Placed {formatDateTime(order.createdAt)}</p>
      </div>

      {isAdmin && order.status === "DELIVERY_PENDING" && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p><b>Admin:</b> {order.syncAttempts} attempt(s). Last error: {order.lastSyncError ?? "n/a"}</p>
          <form action={resendToSwiftDrop} className="mt-2">
            <input type="hidden" name="orderId" value={order.id} />
            <button className="rounded bg-red-600 px-3 py-1.5 text-white hover:bg-red-700">Retry sending to SwiftDrop</button>
          </form>
        </div>
      )}

      {isAdmin && isMock && order.trackingNumber && !isFinal(order) && (
  <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900">
    <p><b>Admin · Mock courier simulator.</b> Sends a real signed webhook to <code>/api/webhooks/swiftdrop</code>.</p>
    <div className="mt-2 flex flex-wrap gap-2">
      {next && (
        <form action={advanceMockStatus}>
          <input type="hidden" name="orderId" value={order.id} />
          <button className="rounded bg-brand px-3 py-1.5 text-white hover:bg-brand-dark">
            Advance to {next.replaceAll("_", " ")} ▶
          </button>
        </form>
      )}
      <form action={failMockDelivery}>
        <input type="hidden" name="orderId" value={order.id} />
        <button className="rounded border border-red-300 bg-white px-3 py-1.5 text-red-700 hover:bg-red-50">
          Mark delivery FAILED
        </button>
      </form>
    </div>
  </div>
)}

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
            <div className="flex justify-between"><span>Delivery ({order.deliveryType.toLowerCase()})</span><span>{formatLKR(order.deliveryFee)}</span></div>
            <div className="flex justify-between font-bold"><span>Total (COD)</span><span>{formatLKR(order.total)}</span></div>
          </div>
          <p className="mt-3 text-xs text-gray-400">Parcel: {order.parcelSize} · {order.weightKg} kg</p>
        </aside>
      </div>

      <Link href="/products" className="mt-6 inline-block text-sm text-gray-500 underline">Continue shopping</Link>
    </div>
  );
}