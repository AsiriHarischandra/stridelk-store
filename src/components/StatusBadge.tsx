import { statusBadge } from "@/lib/tracking";

export default function StatusBadge({ status, deliveryStatus }: { status: string; deliveryStatus: string | null }) {
  const b = statusBadge(status, deliveryStatus);
  return <span className={`whitespace-nowrap rounded-full px-3 py-1 text-xs font-semibold uppercase ${b.cls}`}>{b.label}</span>;
}