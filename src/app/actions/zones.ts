"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireAdmin } from "@/lib/session";
import { currentMode } from "@/lib/swiftdrop/client";
import { assignZoneToHub, ensureHubs, syncZones } from "@/lib/swiftdrop/zones";

function done(ok: boolean, message: string): never {
  revalidatePath("/admin/zones");
  redirect(`/admin/zones?tone=${ok ? "ok" : "error"}&notice=${encodeURIComponent(message.slice(0, 200))}`);
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").slice(0, 100);

export async function syncZonesAction() {
  const session = await requireAdmin({ fresh: true });
  let msg: string;
  try {
    const r = await syncZones(session.userId);
    msg = `Synced ${currentMode()} zones: ${r.inserted} new (disabled), ${r.updated} updated, ${r.deactivated} deactivated, ${r.unassigned.length} unassigned`;
  } catch (e) {
    done(false, `Sync failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  done(true, msg);
}

/** Enabling a zone makes it customer-selectable; an admin does this per SwiftDrop's own hub configuration. */
export async function setZoneEnabled(formData: FormData) {
  const session = await requireAdmin({ fresh: true });
  const enabled = str(formData, "enabled") === "true";
  const zone = await db.swiftDropZone.findUnique({ where: { id: str(formData, "zoneId") } });
  if (!zone) done(false, "Zone not found");
  if (enabled && zone.bookingEvidence === "REJECTED_409") {
    // Re-enabling a zone SwiftDrop refused clears that evidence explicitly (the admin re-checked SwiftDrop's hubs)
    await db.swiftDropZone.update({ where: { id: zone.id }, data: { bookingEvidence: "NONE", bookingEvidenceAt: null } });
  }
  await db.swiftDropZone.update({
    where: { id: zone.id },
    data: enabled ? { enabled: true, enabledBy: session.userId, enabledAt: new Date() } : { enabled: false },
  });
  done(true, `Zone ${zone.code} ${enabled ? "enabled" : "disabled"}`);
}

export async function setHubEnabled(formData: FormData) {
  await requireAdmin({ fresh: true });
  const enabled = str(formData, "enabled") === "true";
  const hub = await db.swiftDropHub.update({ where: { id: str(formData, "hubId") }, data: { enabled } });
  done(true, `District ${hub.districtCode} ${enabled ? "enabled" : "disabled"}`);
}

/** Assigns a zone from the last sync's "unassigned" list to a hub (one zone → exactly one hub). */
export async function assignZone(formData: FormData) {
  const session = await requireAdmin({ fresh: true });
  const zone = { id: str(formData, "zoneId"), code: str(formData, "code"), name: str(formData, "name") };
  const hubId = str(formData, "hubId");
  if (!zone.id || !hubId) done(false, "Choose a district");
  const lastRun = await db.zoneSyncRun.findFirst({ where: { source: currentMode() }, orderBy: { startedAt: "desc" } });
  const listed = Array.isArray(lastRun?.unassigned) && (lastRun!.unassigned as { id: string }[]).some((z) => z.id === zone.id);
  if (!listed) done(false, "Zone is not in the latest sync's unassigned list");
  await assignZoneToHub(zone, hubId, session.userId);
  done(true, `Zone ${zone.code} assigned (still disabled until enabled)`);
}

/** MOCK ONLY convenience: enable every active mock zone except the deliberately unserved one. */
export async function enableAllMockZones() {
  const session = await requireAdmin({ fresh: true });
  if (currentMode() !== "mock") done(false, "Only available in mock mode");
  await ensureHubs();
  const r = await db.swiftDropZone.updateMany({
    where: { source: "mock", active: true, enabled: false, bookingEvidence: { not: "REJECTED_409" } },
    data: { enabled: true, enabledBy: session.userId, enabledAt: new Date() },
  });
  done(true, `${r.count} mock zones enabled`);
}
