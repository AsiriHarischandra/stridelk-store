"use client";

import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import {
  getDeliveryQuote, getEligibleZones, placeOrder, type CheckoutState, type ZoneOption,
} from "@/app/actions/checkout";
import type { QuoteResponse } from "@/lib/checkout-core";
import { cityNamesOtherDistrict } from "@/lib/districts";
import { formatLKR, formatLKRAmount } from "@/lib/money";
import FormField from "./FormField";

type Item = { id: string; name: string; sizeUk: string; quantity: number; lineTotal: number };
type Hub = { id: string; district: string; province: string };
type Quote = Extract<QuoteResponse, { ok: true }>;
type Props = {
  items: Item[];
  subtotal: number;
  hubs: Hub[];
  testPrices: boolean;
  defaults: { customerName?: string; email?: string; phone?: string };
};

const input = "rounded-md border px-3 py-2 outline-none focus:border-brand";
/** StrideLK's own quote validity (D8). The server decides; this only refreshes the page in time. */
const QUOTE_MAX_AGE_MS = 30 * 60_000;

/** Exact total without floating point: whole-rupee subtotal + "650.00" fee → "1,650.00". */
function totalOf(subtotal: number, fee: string) {
  const [int, frac = "00"] = fee.split(".");
  return formatLKRAmount(`${subtotal + Number(int)}.${frac.padEnd(2, "0")}`);
}

export default function CheckoutForm({ items, subtotal, hubs, testPrices, defaults }: Props) {
  const [state, action, placing] = useActionState<CheckoutState, FormData>(placeOrder, undefined);
  const v: Record<string, string | undefined> = { ...defaults, ...state?.values };
  const e = state?.errors ?? {};
  const formRef = useRef<HTMLFormElement>(null);

  const [hubId, setHubId] = useState(v.hubId ?? "");
  const [zones, setZones] = useState<ZoneOption[]>([]);
  const [zoneId, setZoneId] = useState(v.zoneId ?? "");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [feeChange, setFeeChange] = useState<{ from: string; to: string } | null>(null);
  const [city, setCity] = useState(v.city ?? "");

  const seq = useRef(0); // client sequence number: responses older than the newest shown are ignored
  const shownAmount = useRef<string | null>(null);
  const resubmitIfUnchanged = useRef(false);
  const district = hubs.find((h) => h.id === hubId)?.district ?? "";
  const cityMismatch = cityNamesOtherDistrict(city, district);

  const requestQuote = useCallback(async (hub: string, zone: string, attempt = 0) => {
    if (!hub || !zone) return;
    const mine = ++seq.current;
    setQuoting(true);
    setQuoteError(null);
    const q = await getDeliveryQuote(hub, zone);
    if (mine !== seq.current) return; // a newer request was made: ignore this response
    setQuoting(false);
    if (!q.ok) {
      if (q.error === "superseded") return;
      if (q.retry && attempt === 0 && /cart changed/i.test(q.error)) return requestQuote(hub, zone, 1);
      setQuote(null);
      setQuoteError(q.error);
      resubmitIfUnchanged.current = false;
      return;
    }
    const previous = shownAmount.current;
    const changed = previous !== null && previous !== q.amount;
    setFeeChange(changed ? { from: previous!, to: q.amount } : null);
    shownAmount.current = q.amount;
    setQuote(q);
    if (resubmitIfUnchanged.current) {
      resubmitIfUnchanged.current = false;
      // Same amount the customer already confirmed → resubmit automatically; a different amount needs a new click
      if (!changed) setTimeout(() => formRef.current?.requestSubmit(), 0);
    }
  }, []);

  // Zones of the selected hub only (never other hubs' zones)
  useEffect(() => {
    let cancelled = false;
    setZones([]);
    if (!hubId) { setZoneId(""); setQuote(null); return; }
    getEligibleZones(hubId).then((zs) => {
      if (cancelled) return;
      setZones(zs);
      setZoneId((current) => (zs.some((z) => z.id === current) ? current : zs.length === 1 ? zs[0].id : ""));
    });
    return () => { cancelled = true; };
  }, [hubId]);

  // A fresh quote on checkout entry and on every hub or zone change (D8)
  useEffect(() => {
    setQuote(null);
    setFeeChange(null);
    shownAmount.current = null;
    if (hubId && zoneId) requestQuote(hubId, zoneId);
  }, [hubId, zoneId, requestQuote]);

  // Refresh a quote that reaches 30 minutes: on a timer and when the tab is shown again
  useEffect(() => {
    if (!quote) return;
    const check = () => {
      if (document.visibilityState === "visible" && Date.now() - Date.parse(quote.quotedAt) >= QUOTE_MAX_AGE_MS) {
        requestQuote(hubId, zoneId);
      }
    };
    const id = setInterval(check, 30_000);
    document.addEventListener("visibilitychange", check);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", check); };
  }, [quote, hubId, zoneId, requestQuote]);

  // Server refusals about the quote: get a new one (expired + unchanged amount → automatic resubmit)
  useEffect(() => {
    if (!state?.code || !hubId || !zoneId) return;
    if (state.code === "QUOTE_EXPIRED") {
      resubmitIfUnchanged.current = true;
      requestQuote(hubId, zoneId);
    } else if (state.code === "QUOTE_MISMATCH" || state.code === "CART_CHANGED") {
      requestQuote(hubId, zoneId);
    }
  }, [state, hubId, zoneId, requestQuote]);

  const ready = !!quote && !quoting && !placing;

  return (
    <form ref={formRef} action={action} className="mt-6 grid gap-6 md:grid-cols-3">
      <div className="space-y-4 rounded-lg bg-white p-5 shadow-sm md:col-span-2">
        {e.form && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{e.form}</p>}

        <h2 className="font-semibold">Delivery details</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Full name" name="customerName" autoComplete="name" required defaultValue={v.customerName} error={e.customerName} />
          <FormField label="Mobile number" name="phone" type="tel" placeholder="0771234567" autoComplete="tel" required defaultValue={v.phone} error={e.phone} />
          <div className="sm:col-span-2">
            <FormField label="Email (for order updates and tracking)" name="email" type="email" autoComplete="email" required defaultValue={v.email} error={e.email} />
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-gray-600">District (where we deliver)</span>
            <select value={hubId} onChange={(ev) => setHubId(ev.target.value)} required
              className={`${input} bg-white ${e.district || e.hubId ? "border-red-500" : "border-gray-300"}`}>
              <option value="">Select district</option>
              {hubs.map((h) => <option key={h.id} value={h.id}>{h.district}</option>)}
            </select>
            {(e.district || e.hubId) && <span className="text-xs text-red-600">{e.district ?? e.hubId}</span>}
            <span className="text-xs text-gray-500">Choose the district your address is in. It sets the delivery fee.</span>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="text-gray-600">Delivery zone (SwiftDrop)</span>
            <select value={zoneId} onChange={(ev) => setZoneId(ev.target.value)} required disabled={!hubId || zones.length === 0}
              className={`${input} bg-white ${e.zoneId ? "border-red-500" : "border-gray-300"} disabled:bg-gray-50`}>
              <option value="">{hubId ? (zones.length ? "Select delivery zone" : "Loading zones...") : "Select a district first"}</option>
              {zones.map((z) => <option key={z.id} value={z.id}>{z.name} ({z.code})</option>)}
            </select>
            {e.zoneId && <span className="text-xs text-red-600">{e.zoneId}</span>}
          </label>

          <div className="sm:col-span-2">
            <FormField label="Address line 1" name="line1" placeholder="45 Temple Road" autoComplete="address-line1" required defaultValue={v.line1} error={e.line1} />
          </div>
          <div className="sm:col-span-2">
            <FormField label="Address line 2 (optional)" name="line2" autoComplete="address-line2" defaultValue={v.line2} error={e.line2} />
          </div>
          <div className="sm:col-span-2">
            <FormField label="City / town" name="city" placeholder="Peradeniya" autoComplete="address-level2" required
              defaultValue={v.city} error={e.city} onChange={(ev) => setCity(ev.target.value)} />
            {cityMismatch && (
              <p className="mt-1 rounded-md bg-amber-50 p-2 text-xs text-amber-900">
                Your city is <b>{cityMismatch}</b>, but the delivery district is <b>{district}</b>. Please check the district above.
              </p>
            )}
          </div>

          <label className="flex flex-col gap-1 text-sm sm:col-span-2">
            <span className="text-gray-600">Notes for the courier (optional)</span>
            <textarea name="notes" rows={2} maxLength={300} defaultValue={v.notes} placeholder="e.g. Call before arriving"
              className={`${input} border-gray-300`} />
          </label>
        </div>

        {/* What the server needs; the amount is the one SHOWN, compared (never trusted) by the server */}
        <input type="hidden" name="district" value={district} />
        <input type="hidden" name="hubId" value={hubId} />
        <input type="hidden" name="zoneId" value={zoneId} />
        <input type="hidden" name="quoteId" value={quote?.quoteId ?? ""} />
        <input type="hidden" name="displayedDeliveryFee" value={quote?.amount ?? ""} />

        <div className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          <p className="mt-1 text-xs">
            <b>Demo store:</b> orders are not fulfilled and no payment is collected. Please use test
            details, not your real personal information.
          </p>
        </div>

        {feeChange && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            Your delivery fee was updated from <b>{formatLKRAmount(feeChange.from)}</b> to <b>{formatLKRAmount(feeChange.to)}</b>.
            Please review it before placing your order.
          </p>
        )}
        {quoteError && <p className="rounded-md bg-red-50 p-3 text-sm text-red-700">{quoteError}</p>}

        <button disabled={!ready}
          className="w-full rounded-md bg-accent py-3 font-semibold text-white hover:bg-accent-dark disabled:opacity-50">
          {placing ? "Placing order..." : !hubId ? "Select a district to continue" : !zoneId ? "Select a delivery zone"
            : quoting ? "Getting delivery fee..." : quote ? `Place order · ${totalOf(subtotal, quote.amount)}` : "Delivery fee unavailable"}
        </button>
      </div>

      <aside className="h-fit rounded-lg bg-white p-5 text-sm shadow-sm">
        <h2 className="font-semibold">Your order</h2>
        <div className="mt-3 space-y-2">
          {items.map((i) => (
            <div key={i.id} className="flex justify-between gap-2">
              <span>{i.name} · UK {i.sizeUk} × {i.quantity}</span>
              <span className="shrink-0">{formatLKR(i.lineTotal)}</span>
            </div>
          ))}
        </div>
        <div className="mt-4 space-y-2 border-t pt-3">
          <div className="flex justify-between"><span>Subtotal</span><span>{formatLKR(subtotal)}</span></div>
          <div className="flex justify-between">
            <span>Delivery <span className="text-xs text-gray-400">(SwiftDrop)</span></span>
            <span>{quoting ? "Calculating..." : quote ? formatLKRAmount(quote.amount) : "Select zone"}</span>
          </div>
          <div className="flex justify-between border-t pt-2 text-base font-bold">
            <span>Total</span><span>{quote ? totalOf(subtotal, quote.amount) : formatLKR(subtotal)}</span>
          </div>
        </div>
        {quote && (
          <p className="mt-3 text-xs text-gray-500">
            Parcel: {quote.size} · {(quote.weightGrams / 1000).toFixed(1)} kg ({quote.pairs} pair{quote.pairs > 1 ? "s" : ""}) · fee held for 30 minutes
            {testPrices && " · test price (mock mode)"}
          </p>
        )}
      </aside>
    </form>
  );
}
