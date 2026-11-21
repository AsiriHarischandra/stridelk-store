import { db } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { districtByCode } from "@/lib/districts";
import { currentMode, liveBookingPermitted, liveConfigIssues } from "@/lib/swiftdrop/client";
import { pickupZone } from "@/lib/swiftdrop/zones";
import {
  assignZone, enableAllMockZones, setHubEnabled, setZoneEnabled, syncZonesAction,
} from "@/app/actions/zones";
import Notice from "@/components/admin/Notice";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const EVIDENCE: Record<string, { text: string; cls: string }> = {
  NONE: { text: "No booking evidence yet", cls: "text-gray-500" },
  BOOKED: { text: "Booked successfully", cls: "text-green-700" },
  REJECTED_409: { text: "Refused by SwiftDrop (409)", cls: "text-red-700" },
};

/** Districts (hubs) and SwiftDrop zones (plan 8): sync, enable, assign. Zones never claim to be "bookable". */
export default async function ZonesPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const mode = currentMode();
  const [hubs, lastRun, pickup] = await Promise.all([
    db.swiftDropHub.findMany({
      orderBy: { districtCode: "asc" },
      include: { zones: { where: { source: mode }, orderBy: { code: "asc" } } },
    }),
    db.zoneSyncRun.findFirst({ where: { source: mode }, orderBy: { startedAt: "desc" } }),
    pickupZone(),
  ]);
  const unassigned = (Array.isArray(lastRun?.unassigned) ? lastRun!.unassigned : []) as { id: string; code: string; name: string }[];
  const assignedIds = new Set(hubs.flatMap((h) => h.zones.map((z) => z.id)));
  const stillUnassigned = unassigned.filter((z) => !assignedIds.has(z.id));
  const issues = liveConfigIssues();

  return (
    <div>
      <Notice notice={one(sp.notice)} tone={one(sp.tone)} />

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <div className="rounded-lg bg-white p-4 text-sm shadow-sm">
          <p className="font-semibold">SwiftDrop zones ({mode})</p>
          <p className="mt-1 text-gray-600">
            Last sync: {lastRun ? `${formatDateTime(lastRun.startedAt)} · ${lastRun.inserted} new, ${lastRun.updated} updated, ${lastRun.deactivated} deactivated` : "never"}
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <form action={syncZonesAction}>
              <button className="rounded bg-brand px-3 py-1.5 text-white hover:bg-brand-dark">Sync zones from SwiftDrop</button>
            </form>
            {mode === "mock" && (
              <form action={enableAllMockZones}>
                <button className="rounded border border-brand px-3 py-1.5 text-brand hover:bg-blue-50">Enable all mock zones</button>
              </form>
            )}
          </div>
          <p className="mt-2 text-xs text-gray-500">
            New zones start disabled. Enable a zone only if SwiftDrop&apos;s hub configuration routes it (SwiftDrop books one
            zone per hub). A zone refused with 409 is disabled automatically.
          </p>
        </div>
        <div className={`rounded-lg p-4 text-sm shadow-sm ${pickup.ok && issues.length === 0 ? "bg-green-50 text-green-900" : "bg-red-50 text-red-800"}`}>
          <p className="font-semibold">Pickup zone and configuration</p>
          <p className="mt-1">{pickup.ok ? `Pickup zone: ${pickup.zone.name} (${pickup.zone.code})` : `Pickup zone: ${pickup.error}`}</p>
          {issues.map((i) => <p key={i}>⚠️ {i}</p>)}
          {mode === "live" && !liveBookingPermitted() && (
            <p className="mt-1">⚠️ Live booking is disabled in this build (LIVE_BOOKING_ALLOWED = false). Quotes and zone sync work.</p>
          )}
        </div>
      </div>

      {stillUnassigned.length > 0 && (
        <div className="mt-4 rounded-lg bg-amber-50 p-4 text-sm text-amber-900 shadow-sm">
          <p className="font-semibold">Unassigned zones (their code doesn&apos;t name a district)</p>
          {stillUnassigned.map((z) => (
            <form key={z.id} action={assignZone} className="mt-2 flex flex-wrap items-center gap-2">
              <input type="hidden" name="zoneId" value={z.id} />
              <input type="hidden" name="code" value={z.code} />
              <input type="hidden" name="name" value={z.name} />
              <span className="font-mono">{z.code}</span> {z.name} →
              <select name="hubId" className="rounded border bg-white px-2 py-1">
                {hubs.map((h) => <option key={h.id} value={h.id}>{districtByCode(h.districtCode)?.name ?? h.districtCode}</option>)}
              </select>
              <button className="rounded bg-brand px-2 py-1 text-xs text-white">Assign</button>
            </form>
          ))}
        </div>
      )}

      <div className="mt-4 overflow-x-auto rounded-lg bg-white shadow-sm">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-100 text-xs uppercase text-gray-600">
            <tr>
              <th className="px-4 py-3">District (hub)</th>
              <th className="px-4 py-3">Zones</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {hubs.length === 0 && (
              <tr><td colSpan={2} className="px-4 py-10 text-center text-gray-500">No districts yet: run a sync.</td></tr>
            )}
            {hubs.map((h) => (
              <tr key={h.id} className="align-top">
                <td className="px-4 py-3">
                  <p className="font-semibold">{districtByCode(h.districtCode)?.name ?? h.districtCode}</p>
                  <p className="text-xs text-gray-500">{h.districtCode}</p>
                  <form action={setHubEnabled} className="mt-1">
                    <input type="hidden" name="hubId" value={h.id} />
                    <input type="hidden" name="enabled" value={String(!h.enabled)} />
                    <button className={`rounded px-2 py-0.5 text-xs ${h.enabled ? "bg-green-100 text-green-800" : "bg-gray-200 text-gray-600"}`}>
                      {h.enabled ? "District enabled" : "District disabled"}
                    </button>
                  </form>
                </td>
                <td className="px-4 py-3">
                  {h.zones.length === 0 && <span className="text-xs text-gray-400">No {mode} zones</span>}
                  <div className="space-y-1">
                    {h.zones.map((z) => (
                      <div key={z.id} className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs">{z.code}</span>
                        <span>{z.name}</span>
                        {!z.active && <span className="rounded bg-gray-200 px-1.5 text-xs">inactive in SwiftDrop</span>}
                        <span className={`text-xs ${EVIDENCE[z.bookingEvidence]?.cls ?? ""}`}>
                          {EVIDENCE[z.bookingEvidence]?.text ?? z.bookingEvidence}
                          {z.bookingEvidenceAt && ` (${formatDateTime(z.bookingEvidenceAt)})`}
                        </span>
                        <form action={setZoneEnabled}>
                          <input type="hidden" name="zoneId" value={z.id} />
                          <input type="hidden" name="enabled" value={String(!z.enabled)} />
                          <button className={`rounded px-2 py-0.5 text-xs ${z.enabled ? "bg-green-600 text-white" : "border border-gray-300"}`}>
                            {z.enabled ? "Enabled" : "Enable"}
                          </button>
                        </form>
                      </div>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
