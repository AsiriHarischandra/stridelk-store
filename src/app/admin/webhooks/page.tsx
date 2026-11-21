import Link from "next/link";
import { db } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import Pager from "@/components/admin/Pager";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const PAGE_SIZE = 25;
const RESULTS = [
  "PROCESSED", "UNKNOWN_STATUS", "STALE", "AFTER_FINAL", "ANOMALY", "IGNORED", "FOREIGN_REFERENCE",
  "REJECTED", "SCHEMA_ERROR", "ORDER_NOT_FOUND", "BUSY", "CONFIG_ERROR", "ERROR",
] as const;
const RESULT_STYLE: Record<string, string> = {
  PROCESSED: "bg-green-100 text-green-800",
  UNKNOWN_STATUS: "bg-blue-100 text-blue-800",
  STALE: "bg-gray-200 text-gray-700",
  AFTER_FINAL: "bg-gray-200 text-gray-700",
  ANOMALY: "bg-red-200 text-red-800",
  REJECTED: "bg-red-100 text-red-700",
  IGNORED: "bg-gray-200 text-gray-700",
  FOREIGN_REFERENCE: "bg-gray-200 text-gray-700",
  SCHEMA_ERROR: "bg-red-200 text-red-800",
  ORDER_NOT_FOUND: "bg-amber-100 text-amber-800",
  BUSY: "bg-amber-100 text-amber-800",
  CONFIG_ERROR: "bg-red-200 text-red-800",
  ERROR: "bg-red-200 text-red-800",
};

// Reads both payload shapes: SwiftDrop's (merchantOrderReference, newStatus) and the legacy mock one
type PayloadShape = {
  eventId?: string;
  data?: { merchantOrderReference?: string; externalOrderRef?: string; newStatus?: string; status?: string; sequence?: number; trackingNumber?: string };
} | null;

export default async function WebhookLogPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const result = RESULTS.find((r) => r === one(sp.result));
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const where = result ? { result } : {};

  const [rows, filtered, groups] = await Promise.all([
    db.webhookEvent.findMany({ where, orderBy: { receivedAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    db.webhookEvent.count({ where }),
    db.webhookEvent.groupBy({ by: ["result"], _count: { _all: true } }),
  ]);
  const count = (r: string) => groups.find((g) => g.result === r)?._count._all ?? 0;
  const total = groups.reduce((s, g) => s + g._count._all, 0);

  return (
    <div>
      <p className="mt-4 text-sm text-gray-600">
        Every request to <code className="rounded bg-gray-100 px-1">POST /api/webhooks/swiftdrop</code>, newest first.
        Rejected requests failed the signature or timestamp check and changed nothing; their body is never stored
        (only its size and SHA-256).
      </p>

      {/* Filter chips */}
      <div className="mt-4 flex flex-wrap gap-2 text-sm">
        <Link href="/admin/webhooks"
          className={`rounded-full px-3 py-1 ${!result ? "bg-brand text-white" : "bg-white shadow-sm hover:bg-gray-50"}`}>
          All ({total})
        </Link>
        {RESULTS.map((r) => (
          <Link key={r} href={`/admin/webhooks?result=${r}`}
            className={`rounded-full px-3 py-1 ${result === r ? "bg-brand text-white" : "bg-white shadow-sm hover:bg-gray-50"}`}>
            {r.replaceAll("_", " ").toLowerCase()} ({count(r)})
          </Link>
        ))}
      </div>

      <div className="mt-4 overflow-x-auto rounded-lg bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-100 text-xs uppercase text-gray-600">
            <tr>
              <th className="px-4 py-3">Received</th>
              <th className="px-4 py-3">Result</th>
              <th className="px-4 py-3">Signature</th>
              <th className="px-4 py-3">Event</th>
              <th className="px-4 py-3">Order</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">Error</th>
              <th className="px-4 py-3">Payload</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-10 text-center text-gray-500">No webhook events yet.</td></tr>
            )}
            {rows.map((w) => {
              const p = w.payload as PayloadShape;
              const ref = w.merchantOrderReference ?? p?.data?.merchantOrderReference ?? p?.data?.externalOrderRef ?? null;
              const orderNum = ref?.match(/(\d+)$/)?.[1];
              const shownStatus = p?.data?.newStatus ?? p?.data?.status;
              return (
                <tr key={w.id} className="align-top hover:bg-gray-50">
                  <td className="whitespace-nowrap px-4 py-3 text-xs">{formatDateTime(w.receivedAt)}</td>
                  <td className="px-4 py-3">
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${RESULT_STYLE[w.result] ?? ""}`}>
                      {w.result.replaceAll("_", " ")}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-center">
                    {w.signatureValid ? <span className="text-green-700">✓</span> : <span className="text-red-600">✗</span>}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <p>{w.type ?? "—"}</p>
                    <p className="font-mono text-gray-400" title={w.eventId ?? p?.eventId ?? ""}>
                      {(w.eventId ?? p?.eventId ?? "").slice(0, 22) || "—"}
                    </p>
                  </td>
                  <td className="px-4 py-3">
                    {orderNum
                      ? <Link href={`/orders/${orderNum}`} className="font-semibold text-accent hover:underline">{ref}</Link>
                      : <span className="text-gray-400">{ref ?? "—"}</span>}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    {shownStatus?.replaceAll("_", " ") ?? "—"}
                    {(w.sequence ?? p?.data?.sequence) != null && <p className="text-gray-400">seq {w.sequence ?? p?.data?.sequence}</p>}
                  </td>
                  <td className="max-w-[220px] px-4 py-3 text-xs text-red-600">{w.error ?? ""}</td>
                  <td className="px-4 py-3">
                    {w.payload === null ? (
                      <span className="text-xs text-gray-400" title={w.bodySha256 ?? ""}>
                        {w.bodyBytes != null ? `${w.bodyBytes} B, not stored` : "—"}
                      </span>
                    ) : (
                    <details>
                      <summary className="cursor-pointer text-xs text-gray-500">view</summary>
                      <pre className="mt-2 max-h-64 max-w-md overflow-auto rounded bg-gray-900 p-3 text-xs text-green-200">
                        {JSON.stringify(w.payload, null, 2)}
                      </pre>
                    </details>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <Pager page={page} pages={Math.ceil(filtered / PAGE_SIZE)} base="/admin/webhooks" params={{ result }} />
    </div>
  );
}