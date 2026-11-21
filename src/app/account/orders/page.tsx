import Link from "next/link";
import { db } from "@/lib/db";
import { requireUser } from "@/lib/session";
import { formatLKR, formatLKRAmount } from "@/lib/money";
import { formatDate } from "@/lib/dates";
import StatusBadge from "@/components/StatusBadge";

export const metadata = { title: "My Orders – StrideLK" };

export default async function MyOrdersPage() {
  const user = await requireUser("/account/orders");
  const orders = await db.order.findMany({
    where: { userId: user.userId },
    orderBy: { createdAt: "desc" },
    include: { items: { select: { quantity: true, productName: true } } },
  });

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <h1 className="text-2xl font-bold">My Orders</h1>
      <p className="mt-1 text-sm text-gray-500">Hi {user.name}, here are your StrideLK orders.</p>

      {orders.length === 0 ? (
        <div className="mt-10 text-center">
          <p className="text-gray-500">You haven&apos;t placed any orders yet.</p>
          <Link href="/products" className="mt-4 inline-block rounded-md bg-accent px-6 py-3 font-semibold text-white hover:bg-accent-dark">
            Start shopping
          </Link>
        </div>
      ) : (
        <div className="mt-6 space-y-3">
          {orders.map((o) => {
            const pairs = o.items.reduce((s, i) => s + i.quantity, 0);
            return (
              <Link key={o.id} href={`/orders/${o.orderNumber}`}
                className="flex flex-wrap items-center gap-4 rounded-lg bg-white p-4 shadow-sm transition hover:shadow-md">
                <div className="min-w-[110px]">
                  <p className="font-bold">#{o.orderNumber}</p>
                  <p className="text-xs text-gray-500">{formatDate(o.createdAt)}</p>
                </div>
                <div className="flex-1 text-sm text-gray-700">
                  <p className="line-clamp-1">{o.items.map((i) => i.productName).join(", ")}</p>
                  <p className="text-xs text-gray-500">
                    {pairs} pair{pairs > 1 ? "s" : ""} · {o.district}
                    {o.trackingNumber && <> · <span className="font-mono">{o.trackingNumber}</span></>}
                  </p>
                </div>
                <p className="font-semibold">{o.totalAmount ? formatLKRAmount(o.totalAmount) : formatLKR(o.total ?? 0)}</p>
                <StatusBadge status={o.status} deliveryStatus={o.deliveryStatus} />
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}