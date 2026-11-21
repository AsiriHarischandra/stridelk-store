import { formatDateTime } from "@/lib/dates";
import { buildMilestones, eventLabel, failureReasonText, type OrderStatusDTO } from "@/lib/tracking";

/** Milestones of the journey, then the full event history (hubs and attempts can repeat; keyed by event ID). */
export default function DeliveryTimeline({ data }: { data: OrderStatusDTO }) {
  const steps = buildMilestones(data);
  const events = [...data.events].reverse();

  return (
    <div className="mt-6">
      <ol className="flex flex-wrap gap-2 text-xs">
        {steps.map((s) => (
          <li key={s.key}
            className={`rounded-full px-3 py-1 font-semibold ${
              s.state === "done" ? "bg-accent text-white"
              : s.state === "current" ? "bg-orange-100 text-orange-800 ring-2 ring-orange-200"
              : s.state === "failed" ? "bg-red-100 text-red-700"
              : "bg-gray-100 text-gray-400"}`}>
            {s.state === "done" ? "✓ " : s.state === "failed" ? "✕ " : ""}{s.label}
          </li>
        ))}
      </ol>

      {events.length > 0 && (
        <ol className="mt-5 space-y-3 border-l-2 border-gray-200 pl-4">
          {events.map((e) => (
            <li key={e.id} className="relative">
              <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-accent" />
              <p className="text-sm font-semibold">{eventLabel(e)}</p>
              {e.failureReasonCode && <p className="text-sm text-red-600">Reason: {failureReasonText(e.failureReasonCode)}</p>}
              {e.failureReason && !e.failureReasonCode && <p className="text-sm text-red-600">Reason: {e.failureReason}</p>}
              <p className="text-xs text-gray-400">{formatDateTime(e.occurredAt)}</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
