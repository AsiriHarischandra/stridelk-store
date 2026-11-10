import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { canViewOrder } from "@/lib/order-access";
import { getSession } from "@/lib/session";
import { formatLKR } from "@/lib/money";
import { resendToSwiftDrop } from "@/app/actions/admin";

export default async function OrderPage({ params }: { params: Promise<{ orderNumber: string }> }) {
  const num = Number((await params).orderNumber);
  if (!Number.isInteger(num)) notFound();

  const order = await db.order.findUnique({ where: { orderNumber: num }, include: { items: true } });
  if (!order || !(await canViewOrder(order))) notFound(); // 404, not 403: don't reveal it exists

  const isAdmin = (await getSession())?.role === "ADMIN";
  const pending = order.status === "DELIVERY_PENDING";

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      {pending ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-800">
          ⏳ <b>Order #{order.orderNumber} placed.</b> We&apos;re booking your delivery with SwiftDrop.
          Your tracking number will appear here shortly.
        </div>
      ) : (
        <div className="rounded-lg border border-green-200 bg-green-50 p-4 text-green-800">
          ✅ <b>Order #{order.orderNumber} placed!</b> Delivery booked with SwiftDrop.
        </div>
      )}

      {isAdmin && pending && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          <p><b>Admin:</b> {order.syncAttempts} attempt(s). Last error: {order.lastSyncError ?? "n/a"}</p>
          <form action={resendToSwiftDrop} className="mt-2">
            <input type="hidden" name="orderId" value={order.id} />
            <button className="rounded bg-red-600 px-3 py-1.5 text-white hover:bg-red-700">Retry sending to SwiftDrop</button>
          </form>
        </div>
      )}

      <div className="mt-6 grid gap-6 md:grid-cols-3">
        <div className="rounded-lg bg-white p-5 shadow-sm md:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="text-sm text-gray-500">Tracking number</p>
              <p className="font-mono text-xl font-bold text-brand">{order.trackingNumber ?? "Pending..."}</p>
            </div>
            {order.deliveryStatus && (
              <span className="rounded-full bg-blue-100 px-3 py-1 text-sm font-semibold text-blue-800">
                {order.deliveryStatus.replaceAll("_", " ")}
              </span>
            )}
          </div>
          <p className="mt-6 text-sm text-gray-500">The delivery timeline is added in Module 6.</p>
          {order.trackingUrl && (
            <a href={order.trackingUrl} target="_blank" rel="noreferrer" className="mt-4 inline-block text-sm font-semibold text-accent hover:underline">
              View on SwiftDrop tracking page ↗
            </a>
          )}
        </div>

        <aside className="h-fit rounded-lg bg-white p-5 text-sm shadow-sm">
          <h2 className="font-semibold">Delivering to</h2>
          <p className="mt-2 text-gray-700">
            {order.customerName}<br />{order.line1}{order.line2 && <>, {order.line2}</>}<br />
            {order.city}, {order.district}<br />{order.phone}
          </p>
          <h2 className="mt-4 font-semibold">Items</h2>
          <div className="mt-2 space-y-1 text-gray-700">
            {order.items.map((i) => (
              <p key={i.id}>{i.productName} · UK {i.sizeUk} × {i.quantity}</p>
            ))}
          </div>
          <div className="mt-3 space-y-1 border-t pt-2">
            <div className="flex justify-between"><span>Subtotal</span><span>{formatLKR(order.subtotal)}</span></div>
            <div className="flex justify-between"><span>Delivery ({order.deliveryType.toLowerCase()})</span><span>{formatLKR(order.deliveryFee)}</span></div>
            <div className="flex justify-between font-bold"><span>Total (COD)</span><span>{formatLKR(order.total)}</span></div>
          </div>
        </aside>
      </div>

      <Link href="/products" className="mt-6 inline-block text-sm text-gray-500 underline">Continue shopping</Link>
    </div>
  );
}