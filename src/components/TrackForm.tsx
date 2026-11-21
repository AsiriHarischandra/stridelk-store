"use client";

import { useActionState } from "react";
import { trackOrder, type TrackState } from "@/app/actions/track";
import FormField from "./FormField";

export default function TrackForm({ defaultRef }: { defaultRef: string }) {
  const [state, action, pending] = useActionState<TrackState, FormData>(trackOrder, undefined);

  return (
    <form action={action} className="space-y-4">
      {state?.error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{state.error}</p>}
      <FormField label="Tracking number" name="ref" required placeholder="SD7K3M9Q2XWB" autoComplete="off"
        defaultValue={state?.values?.ref ?? defaultRef} />
      <button disabled={pending}
        className="w-full rounded-md bg-brand py-3 font-semibold text-white hover:bg-brand-dark disabled:opacity-60">
        {pending ? "Searching..." : "Track delivery"}
      </button>
    </form>
  );
}
