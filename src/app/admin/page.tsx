import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { formatLKR } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { nextMockStatus } from "@/lib/swiftdrop/simulator";
import {
  advanceMockStatus, failMockDelivery, reattemptMockDelivery, resendToSwiftDrop, retryAllPending,
} from "@/app/actions/admin";
import StatusBadge from "@/components/StatusBadge";
import Notice from "@/components/admin/Notice";
import Pager from "@/components/admin/Pager";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const PAGE_SIZE = 20;
const STATUSES = ["DELIVERY_PENDING", "CONFIRMED", "DELIVERED", "FAILED"] as const;

function startOfTodayColombo() {
  const offset = 330 * 60_000;
  const d = new Date(Date.now() + offset);
  d.setUTCHours(0, 0, 0, 0);
  return new Date(d.getTime() - offset);
}

function ActionButton({ action, orderId, returnTo, label, cls }: {
  action: (fd: FormData) => Promise<void>; orderId: string; returnTo: string; label: string; cls: string;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <button className={`whitespace-nowrap rounded px-2 py-1 text-xs ${cls}`}>{label}</button>
    </form>
  );
}

export default async function AdminOrdersPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const status = STATUSES.find((s) => s === one(sp.status));
  const q = (one(sp.q) ?? "").trim();
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const isMock = (process.env.SWIFTDROP_MODE ?? "mock").toLowerCase() === "mock";

  // Filters
  const where: Prisma.OrderWhereInput = {};
  if (status) where.status = status;
  if (q) {
    const digits = q.replace(/^#/, "");
    const n = /^\d{1,9}$/.test(digits) ? Number(digits) : null;
    where.OR = [
      ...(n ? [{ orderNumber: n }] : []),
      { email: { contains: q, mode: "insensitive" } },
      { customerName: { contains: q, mode: "insensitive" } },
      { trackingNumber: { contains: q, mode: "insensitive" } },
    ];
  }

  const [orders, filteredCount, groups, todayCount, cod] = await Promise.all([
    db.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { items: { select: { quantity: true } } },
    }),
    db.order.count({ where }),
    db.order.groupBy({ by: ["status"], _count: { _all: true } }),
    db.order.count({ where: { createdAt: { gte: startOfTodayColombo() } } }),
    db.order.aggregate({ where: { status: "DELIVERED" }, _sum: { total: true } }),
  ]);

  const count = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
  const total = groups.reduce((sum, g) => sum + g._count._all, 0);
  const pending = count("DELIVERY_PENDING");

  // Current URL, so actions can send you back to the same filters
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (q) params.set("q", q);
  if (page > 1) params.set("page", String(page));
  const returnTo = params.toString() ? `/admin?${params}` : "/admin";

  const cards = [
    { label: "All orders", value: total, href: "/admin", active: !status, color: "text-gray-900" },
    { label: "Pending send", value: pending, href: "/admin?status=DELIVERY_PENDING", active: status === "DELIVERY_PENDING", color: "text-red-600" },
    { label: "In delivery", value: count("CONFIRMED"), href: "/admin?status=CONFIRMED", active: status === "CONFIRMED", color: "text-blue-700" },
    { label: "Delivered", value: count("DELIVERED"), href: "/admin?status=DELIVERED", active: status === "DELIVERED", color: "text-green-700" },
    { label: "Failed", value: count("FAILED"), href: "/admin?status=FAILED", active: status === "FAILED", color: "text-gray-700" },
  ];

  return (
    <div>
      <Notice notice={one(sp.notice)} tone={one(sp.tone)} />

      {/* Stat cards = quick filters */}
      <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-6">
        {cards.map((c) => (
          <Link key={c.label} href={c.href}
            className={`rounded-lg bg-white p-4 shadow-sm transition hover:shadow-md ${c.active ? "ring-2 ring-accent" : ""}`}>
            <p className="text-xs text-gray-500">{c.label}</p>
            <p className={`text-2xl font-bold ${c.color}`}>{c.value}</p>
          </Link>
        ))}
        <div className="rounded-lg bg-white p-4 shadow-sm">
          <p className="text-xs text-gray-500">COD collected</p>
          <p className="text-lg font-bold text-green-700">{formatLKR(cod._sum.total ?? 0)}</p>
          <p className="text-xs text-gray-400">{todayCount} order{todayCount === 1 ? "" : "s"} today</p>
        </div>
      </div>

      {/* Search + bulk retry */}
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <form action="/admin" className="flex flex-wrap items-end gap-2 text-sm">
          {status && <input type="hidden" name="status" value={status} />}
          <input name="q" defaultValue={q} placeholder="Order #, name, email or tracking no."
            className="w-72 rounded-md border border-gray-300 bg-white px-3 py-2" />
          <button className="rounded-md bg-brand px-4 py-2 text-white hover:bg-brand-dark">Search</button>
          {(q || status) && <Link href="/admin" className="px-2 py-2 text-gray-500 underline">Clear</Link>}
        </form>

        {pending > 0 && (
          <form action={retryAllPending}>
            <input type="hidden" name="returnTo" value={returnTo} />
            <button className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">
              Retry all pending ({pending})
            </button>
          </form>
        )}
      </div>

      {/* Orders table */}
      <div className="mt-4 overflow-x-auto rounded-lg bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-100 text-xs uppercase text-gray-600">
            <tr>
              <th className="px-4 py-3">Order</th>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3">District</th>
              <th className="px-4 py-3">Total</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Tracking</th>
              <th className="px-4 py-3">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {orders.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-500">No orders match.</td></tr>
            )}
            {orders.map((o) => {
              const pairs = o.items.reduce((s, i) => s + i.quantity, 0);
              const next = nextMockStatus(o.deliveryStatus);
              const inDelivery = o.status === "CONFIRMED";
              return (
                <tr key={o.id} className="align-top hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <p className="font-semibold">#{o.orderNumber}</p>
                    <p className="text-xs text-gray-500">{formatDateTime(o.createdAt)}</p>
                  </td>
                  <td className="px-4 py-3">
                    <p>{o.customerName}</p>
                    <p className="text-xs text-gray-500">{o.email}</p>
                    <p className="text-xs text-gray-400">{o.userId ? "Account" : "Guest"}</p>
                  </td>
                  <td className="px-4 py-3">
                    {o.district}
                    <p className="text-xs text-gray-500">{o.deliveryType.toLowerCase()} · {pairs} pair{pairs > 1 ? "s" : ""}</p>
                  </td>
                  <td className="px-4 py-3 whitespace-nowrap">{formatLKR(o.total)}</td>
                  <td className="px-4 py-3">
                    <StatusBadge status={o.status} deliveryStatus={o.deliveryStatus} />
                    {o.status === "DELIVERY_PENDING" && (
                      <p className="mt-1 max-w-[200px] text-xs text-red-600" title={o.lastSyncError ?? ""}>
                        {o.syncAttempts} attempt(s): {o.lastSyncError?.slice(0, 60) ?? "not sent yet"}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{o.trackingNumber ?? <span className="text-gray-400">—</span>}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {o.status === "DELIVERY_PENDING" && (
                        <ActionButton action={resendToSwiftDrop} orderId={o.id} returnTo={returnTo}
                          label="Resend to SwiftDrop" cls="bg-red-600 text-white hover:bg-red-700" />
                      )}
                      {isMock && inDelivery && next && (
                        <ActionButton action={advanceMockStatus} orderId={o.id} returnTo={returnTo}
                          label={`${next.replaceAll("_", " ")} ▶`} cls="bg-brand text-white hover:bg-brand-dark" />
                      )}
                      {isMock && inDelivery && (
                        <ActionButton action={failMockDelivery} orderId={o.id} returnTo={returnTo}
                          label="Fail" cls="border border-red-300 text-red-700 hover:bg-red-50" />
                      )}
                      {isMock && o.status === "FAILED" && (
                        <ActionButton action={reattemptMockDelivery} orderId={o.id} returnTo={returnTo}
                          label="Re-attempt ↻" cls="border border-brand text-brand hover:bg-blue-50" />
                      )}
                      <Link href={`/orders/${o.orderNumber}`} className="rounded border px-2 py-1 text-xs hover:bg-gray-100">View</Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Pager page={page} pages={Math.ceil(filteredCount / PAGE_SIZE)} base="/admin"
        params={{ status, q: q || undefined }} />
    </div>
  );
}