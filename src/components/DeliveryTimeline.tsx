import { formatDateTime } from "@/lib/dates";
import { buildTimeline, type OrderStatusDTO } from "@/lib/tracking";

export default function DeliveryTimeline({ data }: { data: OrderStatusDTO }) {
  const steps = buildTimeline(data);

  return (
    <ol className="mt-6">
      {steps.map((s, k) => {
        const last = k === steps.length - 1;
        const lineDone = !last && steps[k + 1].state !== "upcoming";
        const dot =
          s.state === "failed" ? "bg-red-600 text-white"
          : s.state === "upcoming" ? "bg-gray-200 text-gray-400"
          : "bg-accent text-white";

        return (
          <li key={s.status} className="relative flex gap-4 pb-6 last:pb-0">
            {!last && <span className={`absolute left-[11px] top-6 h-full w-0.5 ${lineDone ? "bg-accent" : "bg-gray-200"}`} />}
            <span className={`relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${dot}
              ${s.state === "current" ? "ring-4 ring-orange-200" : ""}`}>
              {s.state === "failed" ? "✕" : s.state === "upcoming" ? k + 1 : "✓"}
            </span>
            <div>
              <p className={`font-semibold ${s.state === "upcoming" ? "text-gray-400" : s.state === "failed" ? "text-red-700" : ""}`}>
                {s.status.replaceAll("_", " ")}
              </p>
              <p className={`text-sm ${s.state === "upcoming" ? "text-gray-400" : "text-gray-600"}`}>{s.note || s.label}</p>
              {s.failureReason && <p className="text-sm text-red-600">Reason: {s.failureReason}</p>}
              {s.at && s.state !== "upcoming" && <p className="text-xs text-gray-400">{formatDateTime(s.at)}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}