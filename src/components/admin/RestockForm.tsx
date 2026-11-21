"use client";

import { useActionState } from "react";
import { restockOrder, type RestockState } from "@/app/actions/restock";

type Line = { id: string; productName: string; sizeUk: string; quantity: number };

/** Admin restock form for a RETURNED or CANCELLED order (plan 11.2). */
export default function RestockForm({ orderId, lines }: { orderId: string; lines: Line[] }) {
  const [state, action, pending] = useActionState<RestockState, FormData>(restockOrder, undefined);
  return (
    <form action={action} className="mt-2 space-y-2">
      <input type="hidden" name="orderId" value={orderId} />
      {lines.map((l) => (
        <label key={l.id} className="flex items-center justify-between gap-2">
          <span>{l.productName} · UK {l.sizeUk}</span>
          <input type="number" name={`qty_${l.id}`} min={0} max={l.quantity} defaultValue={l.quantity}
            className="w-16 rounded border px-2 py-1" />
        </label>
      ))}
      <input name="note" maxLength={200} placeholder="Note (optional), e.g. 1 pair damaged" className="w-full rounded border px-2 py-1" />
      <button disabled={pending} className="rounded bg-brand px-3 py-1.5 text-white hover:bg-brand-dark disabled:opacity-50">
        {pending ? "Restocking..." : "Restock"}
      </button>
      {state && <p className={state.ok ? "text-green-700" : "text-red-700"}>{state.message}</p>}
    </form>
  );
}
