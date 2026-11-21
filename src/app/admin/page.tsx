import Link from "next/link";
import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { formatLKR, formatLKRAmount } from "@/lib/money";
import { formatDateTime } from "@/lib/dates";
import { bookingState, canResend } from "@/lib/orders";
import { currentMode } from "@/lib/swiftdrop/client";
import { simulatedStatus } from "@/lib/swiftdrop/simulator";
import { resendToSwiftDrop, retryAllPending, simulateDelivery } from "@/app/actions/admin";
import StatusBadge from "@/components/StatusBadge";
import Notice from "@/components/admin/Notice";
import Pager from "@/components/admin/Pager";

export const dynamic = "force-dynamic";
export const maxDuration = 30; // retry-all budget + one create (plan 12.4)

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const PAGE_SIZE = 20;
const STATUSES = ["DELIVERY_PENDING", "CONFIRMED", "DELIVERED", "RETURNED", "CANCELLED", "FAILED"] as const;
const ATTENTION_KINDS = ["auth", "invalid", "conflict", "anomaly", "config", "mode_mismatch"];

function ActionButton({ action, orderId, returnTo, label, cls, extra }: {
  action: (fd: FormData) => Promise<void>; orderId: string; returnTo: string; label: string; cls: string; extra?: Record<string, string>;
}) {
  return (
    <form action={action}>
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {extra && Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <button className={`whitespace-nowrap rounded px-2 py-1 text-xs ${cls}`}>{label}</button>
    </form>
  );
}

type FeeRow = {
  customer: Prisma.Decimal | null; carrier: Prisma.Decimal | null; net: Prisma.Decimal | null;
  positive: Prisma.Decimal | null; negative: Prisma.Decimal | null; different: bigint; mismatch: bigint;
  unknown: bigint; undelivered: Prisma.Decimal | null; booked: bigint;
};

export default async function AdminOrdersPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const status = STATUSES.find((s) => s === one(sp.status));
  const attention = one(sp.view) === "attention";
  const q = (one(sp.q) ?? "").trim();
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const mode = currentMode();

  const where: Prisma.OrderWhereInput = {};
  if (status) where.status = status;
  if (attention) Object.assign(where, { status: "DELIVERY_PENDING", lastSyncErrorKind: { in: ATTENTION_KINDS } });
  if (q) {
    const digits = q.replace(/^#/, "");
    const n = /^\d{1,9}$/.test(digits) ? Number(digits) : null;
    where.OR = [
      ...(n ? [{ orderNumber: n }] : []),
      { email: { contains: q, mode: "insensitive" } },
      { customerName: { contains: q, mode: "insensitive" } },
      { trackingNumber: { contains: q, mode: "insensitive" } },
      { merchantOrderReference: { contains: q, mode: "insensitive" } },
    ];
  }

  const since = new Date(Date.now() - 30 * 24 * 3600_000);
  const [orders, filteredCount, groups, attentionCount, delivered, feeRows] = await Promise.all([
    db.order.findMany({
      where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
      include: { items: { select: { quantity: true } }, swiftdropZone: { select: { code: true } } },
    }),
    db.order.count({ where }),
    db.order.groupBy({ by: ["status"], _count: { _all: true } }),
    db.order.count({ where: { status: "DELIVERY_PENDING", lastSyncErrorKind: { in: ATTENTION_KINDS } } }),
    db.order.aggregate({ where: { status: "DELIVERED" }, _sum: { totalAmount: true, total: true } }),
    // Fee reporting (plan 9.5.6): from the view; no thresholds, no workflow (D9)
    db.$queryRaw<FeeRow[]>`
      SELECT SUM("customerDeliveryFee") AS customer,
             SUM("carrierFeeAmount") FILTER (WHERE "carrierFeeCurrency" = 'LKR') AS carrier,
             SUM("differenceAmount") AS net,
             SUM("differenceAmount") FILTER (WHERE "differenceAmount" > 0) AS positive,
             SUM("differenceAmount") FILTER (WHERE "differenceAmount" < 0) AS negative,
             COUNT(*) FILTER (WHERE "feeStatus" = 'DIFFERENT') AS different,
             COUNT(*) FILTER (WHERE "feeStatus" = 'CURRENCY_MISMATCH') AS mismatch,
             COUNT(*) FILTER (WHERE "feeStatus" = 'CARRIER_FEE_UNKNOWN') AS unknown,
             SUM("carrierFeeAmount") FILTER (WHERE "undelivered" AND "carrierFeeCurrency" = 'LKR') AS undelivered,
             COUNT(*) AS booked
      FROM "delivery_fee_report"
      WHERE "createdAt" >= ${since} AND "swiftdropMode" = ${mode}`,
  ]);
  const fees = feeRows[0];
  const money = (d: Prisma.Decimal | null) => formatLKRAmount(d ?? new Prisma.Decimal(0));

  const count = (s: string) => groups.find((g) => g.status === s)?._count._all ?? 0;
  const total = groups.reduce((sum, g) => sum + g._count._all, 0);
  const pending = count("DELIVERY_PENDING");

  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (attention) params.set("view", "attention");
  if (q) params.set("q", q);
  if (page > 1) params.set("page", String(page));
  const returnTo = params.toString() ? `/admin?${params}` : "/admin";

  const cards = [
    { label: "All orders", value: total, href: "/admin", active: !status && !attention, color: "text-gray-900" },
    { label: "Pending send", value: pending, href: "/admin?status=DELIVERY_PENDING", active: status === "DELIVERY_PENDING", color: "text-amber-700" },
    { label: "Needs attention", value: attentionCount, href: "/admin?view=attention", active: attention, color: "text-red-600" },
    { label: "In delivery", value: count("CONFIRMED"), href: "/admin?status=CONFIRMED", active: status === "CONFIRMED", color: "text-blue-700" },
    { label: "Delivered", value: count("DELIVERED"), href: "/admin?status=DELIVERED", active: status === "DELIVERED", color: "text-green-700" },
    { label: "Returned", value: count("RETURNED"), href: "/admin?status=RETURNED", active: status === "RETURNED", color: "text-gray-700" },
    { label: "Cancelled", value: count("CANCELLED"), href: "/admin?status=CANCELLED", active: status === "CANCELLED", color: "text-gray-700" },
    { label: "Failed", value: count("FAILED"), href: "/admin?status=FAILED", active: status === "FAILED", color: "text-gray-700" },
  ];
  const deliveredValue = delivered._sum.totalAmount
    ? formatLKRAmount(delivered._sum.totalAmount.plus(delivered._sum.total ?? 0))
    : formatLKR(delivered._sum.total ?? 0);

  return (
    <div>
      <Notice notice={one(sp.notice)} tone={one(sp.tone)} />

      <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-8">
        {cards.map((c) => (
          <Link key={c.label} href={c.href}
            className={`rounded-lg bg-white p-4 shadow-sm transition hover:shadow-md ${c.active ? "ring-2 ring-accent" : ""}`}>
            <p className="text-xs text-gray-500">{c.label}</p>
            <p className={`text-2xl font-bold ${c.color}`}>{c.value}</p>
          </Link>
        ))}
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-3">
        <div className="rounded-lg bg-white p-4 text-sm shadow-sm">
          <p className="text-xs text-gray-500">Delivered order value (simulated payment)</p>
          <p className="text-lg font-bold text-green-700">{deliveredValue}</p>
          <p className="text-xs text-gray-400">No payment is collected in this demo store</p>
        </div>
        <div className="rounded-lg bg-white p-4 text-sm shadow-sm md:col-span-2">
          <p className="text-xs text-gray-500">Delivery fees · last 30 days · {mode} · {Number(fees?.booked ?? 0)} booked orders</p>
          <div className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
            <p>Customer fees: <b>{money(fees?.customer ?? null)}</b></p>
            <p>SwiftDrop fees (LKR): <b>{money(fees?.carrier ?? null)}</b></p>
            <p>Net difference: <b>{money(fees?.net ?? null)}</b></p>
            <p className="text-red-700">Absorbed (SwiftDrop higher): {money(fees?.positive ?? null)}</p>
            <p className="text-green-700">Kept (SwiftDrop lower): {money(fees?.negative ?? null)}</p>
            <p>Orders with a difference: {Number(fees?.different ?? 0)}</p>
            <p>Non-LKR SwiftDrop fees: {Number(fees?.mismatch ?? 0)}</p>
            <p>SwiftDrop fee unknown: {Number(fees?.unknown ?? 0)}</p>
            <p>SwiftDrop fees on undelivered orders: {money(fees?.undelivered ?? null)}</p>
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <form action="/admin" className="flex flex-wrap items-end gap-2 text-sm">
          {status && <input type="hidden" name="status" value={status} />}
          <input name="q" defaultValue={q} placeholder="Order #, name, email, tracking no. or reference"
            className="w-80 rounded-md border border-gray-300 bg-white px-3 py-2" />
          <button className="rounded-md bg-brand px-4 py-2 text-white hover:bg-brand-dark">Search</button>
          {(q || status || attention) && <Link href="/admin" className="px-2 py-2 text-gray-500 underline">Clear</Link>}
        </form>

        {pending > 0 && (
          <form action={retryAllPending}>
            <input type="hidden" name="returnTo" value={returnTo} />
            <button className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700">
              Retry eligible pending (up to 5)
            </button>
          </form>
        )}
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-100 text-xs uppercase text-gray-600">
            <tr>
              <th className="px-4 py-3">Order</th>
              <th className="px-4 py-3">Customer</th>
              <th className="px-4 py-3">District / zone</th>
              <th className="px-4 py-3">Total · fees</th>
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
              const state = bookingState(o);
              const next = o.swiftdropMode === "mock" && mode === "mock" && o.swiftdropParcelId ? simulatedStatus("next", o.deliveryStatus) : null;
              const diff = o.carrierFeeAmount && o.deliveryFeeAmount && o.carrierFeeCurrency === "LKR" ? o.carrierFeeAmount.minus(o.deliveryFeeAmount) : null;
              return (
                <tr key={o.id} className="align-top hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <p className="font-semibold">#{o.orderNumber}</p>
                    <p className="text-xs text-gray-500">{formatDateTime(o.createdAt)}</p>
                    <span className={`mt-1 inline-block rounded px-1.5 text-[10px] font-semibold uppercase ${o.swiftdropMode === "live" ? "bg-green-100 text-green-800" : "bg-gray-200 text-gray-600"}`}>
                      {o.swiftdropMode ?? "legacy"}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <p>{o.customerName}</p>
                    <p className="text-xs text-gray-500">{o.email}</p>
                    <p className="text-xs text-gray-400">{o.userId ? "Account" : "Guest"}</p>
                  </td>
                  <td className="px-4 py-3">
                    {o.district}
                    <p className="text-xs text-gray-500">{o.swiftdropZone?.code ?? "—"} · {pairs} pair{pairs > 1 ? "s" : ""}</p>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    {o.totalAmount ? formatLKRAmount(o.totalAmount) : formatLKR(o.total ?? 0)}
                    <p className="text-xs text-gray-500">
                      fee {o.deliveryFeeAmount ? o.deliveryFeeAmount.toFixed(2) : o.deliveryFee ?? "—"}
                      {" · SD "}{o.carrierFeeAmount ? `${o.carrierFeeAmount.toFixed(2)}${o.carrierFeeCurrency !== "LKR" ? ` ${o.carrierFeeCurrency}` : ""}` : "?"}
                    </p>
                    {diff && !diff.isZero() && (
                      <p className={`text-xs font-semibold ${diff.isPositive() ? "text-red-700" : "text-green-700"}`}>
                        {diff.isPositive() ? "+" : ""}{diff.toFixed(2)}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={o.status} deliveryStatus={o.deliveryStatus} />
                    {o.status === "DELIVERY_PENDING" && (
                      <p className="mt-1 max-w-[220px] text-xs text-red-600" title={o.lastSyncError ?? ""}>
                        {state.replaceAll("_", " ")}{o.lastSyncError ? `: ${o.lastSyncError.slice(0, 60)}` : ""}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs">{o.trackingNumber ?? <span className="text-gray-400">—</span>}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {o.status === "DELIVERY_PENDING" && canResend(state) && (
                        <ActionButton action={resendToSwiftDrop} orderId={o.id} returnTo={returnTo}
                          label="Send to SwiftDrop" cls="bg-red-600 text-white hover:bg-red-700" />
                      )}
                      {next && (
                        <ActionButton action={simulateDelivery} orderId={o.id} returnTo={returnTo} extra={{ sim: "next" }}
                          label={`${next.replaceAll("_", " ")} ▶`} cls="bg-brand text-white hover:bg-brand-dark" />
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
        params={{ status, q: q || undefined, view: attention ? "attention" : undefined }} />
    </div>
  );
}
