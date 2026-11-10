"use client";

import { useEffect, useState } from "react";
import { isFinal, POLL_MS, type OrderStatusDTO } from "@/lib/tracking";
import DeliveryTimeline from "./DeliveryTimeline";
import StatusBadge from "./StatusBadge";

export default function LiveOrderStatus({ initial }: { initial: OrderStatusDTO }) {
  const [data, setData] = useState(initial);
  const [lastChecked, setLastChecked] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const final = isFinal(data);

  useEffect(() => {
    if (final) return; // DELIVERED / FAILED → stop polling
    let stopped = false;

    const tick = async () => {
      if (document.visibilityState !== "visible") return; // don't poll from hidden tabs
      try {
        const res = await fetch(`/api/orders/${initial.orderNumber}/status`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as OrderStatusDTO;
        if (!stopped) {
          setData(next);
          setOffline(false);
          setLastChecked(new Date().toLocaleTimeString());
        }
      } catch {
        if (!stopped) setOffline(true);
      }
    };

    const id = setInterval(tick, POLL_MS);
    document.addEventListener("visibilitychange", tick); // refresh as soon as the tab is shown again
    return () => {
      stopped = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [final, initial.orderNumber]);

  const n = data.orderNumber;
  const banner =
    data.status === "DELIVERY_PENDING"
      ? { cls: "border-amber-200 bg-amber-50 text-amber-800", text: <>⏳ <b>Order #{n} placed.</b> We&apos;re booking your delivery with SwiftDrop. Your tracking number will appear here shortly.</> }
      : data.deliveryStatus === "DELIVERED"
      ? { cls: "border-green-200 bg-green-50 text-green-800", text: <>🎉 <b>Order #{n} delivered.</b> Thank you for shopping with StrideLK!</> }
      : data.deliveryStatus === "FAILED"
      ? { cls: "border-red-200 bg-red-50 text-red-800", text: <>⚠️ <b>Delivery of order #{n} failed.</b> We&apos;ll contact you to arrange another attempt.</> }
      : { cls: "border-green-200 bg-green-50 text-green-800", text: <>✅ <b>Order #{n} confirmed.</b> Delivery booked with SwiftDrop.</> };

  return (
    <div className="rounded-lg bg-white p-5 shadow-sm">
      <div className={`rounded-md border p-3 text-sm ${banner.cls}`}>{banner.text}</div>

      <div className="mt-5 flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm text-gray-500">Tracking number</p>
          <p className="font-mono text-xl font-bold text-brand">{data.trackingNumber ?? "Pending..."}</p>
        </div>
        <StatusBadge status={data.status} deliveryStatus={data.deliveryStatus} />
      </div>

      <DeliveryTimeline data={data} />

      <p className="mt-4 flex items-center gap-2 text-xs text-gray-400">
        {final ? (
          <>Final status</>
        ) : offline ? (
          <><span className="inline-block h-2 w-2 rounded-full bg-red-500" /> Reconnecting...</>
        ) : (
          <>
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-green-500" />
            Live · checks for updates every {POLL_MS / 1000}s{lastChecked && ` · last checked ${lastChecked}`}
          </>
        )}
      </p>

      {data.trackingUrl && (
        <a href={data.trackingUrl} target="_blank" rel="noreferrer"
          className="mt-4 inline-block text-sm font-semibold text-accent hover:underline">
          View on SwiftDrop tracking page ↗
        </a>
      )}
    </div>
  );
}