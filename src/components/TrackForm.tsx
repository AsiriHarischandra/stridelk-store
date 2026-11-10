"use client";

import { useActionState } from "react";
import { trackOrder, type TrackState } from "@/app/actions/track";
import FormField from "./FormField";

export default function TrackForm({ defaultRef }: { defaultRef: string }) {
  const [state, action, pending] = useActionState<TrackState, FormData>(trackOrder, undefined);

  return (
    <form action={action} className="space-y-4">
      {state?.error && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{state.error}</p>}
      <FormField label="Order number or tracking number" name="ref" required placeholder="10045 or SD-MOCK-1A2B3C4D"
        defaultValue={state?.values?.ref ?? defaultRef} />
      <FormField label="Email used at checkout" name="email" type="email" required autoComplete="email"
        defaultValue={state?.values?.email} />
      <button disabled={pending}
        className="w-full rounded-md bg-brand py-3 font-semibold text-white hover:bg-brand-dark disabled:opacity-60">
        {pending ? "Searching..." : "Track order"}
      </button>
    </form>
  );
}