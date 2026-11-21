import type { SwiftDropHub, SwiftDropZone } from "@prisma/client";
import { db } from "@/lib/db";
import { DISTRICTS, districtByCode, districtCode } from "@/lib/districts";
import { currentMode, getSwiftDropClient, type SwiftDropMode } from "./client";
import { mockUuid } from "./mock";

/** Creates the 25 district hubs (one hub per district). Insert-only; existing hubs are kept. */
export async function ensureHubs() {
  await db.swiftDropHub.createMany({
    data: DISTRICTS.map((d) => ({ districtCode: d.code })),
    skipDuplicates: true,
  });
}

/** District code a SwiftDrop zone code belongs to by convention: the whole code, or the part before "-". */
export function districtCodeForZone(code: string): string | null {
  const prefix = code.split("-")[0]?.trim().toUpperCase() ?? "";
  return districtByCode(prefix)?.code ?? null;
}

export type SyncResult = { inserted: number; updated: number; deactivated: number; unassigned: { id: string; code: string; name: string }[] };

/**
 * Pulls SwiftDrop's active zones for the running mode (GET /api/v1/zones) and records them.
 * - Hub assignment: existing assignments kept; new zones by the code-prefix rule; others listed as unassigned.
 * - New zones start disabled (an admin enables them); zones missing from SwiftDrop become inactive.
 * - Nothing is deleted.
 */
export async function syncZones(adminUserId: string): Promise<SyncResult> {
  await ensureHubs();
  const source = currentMode();
  const zones = await getSwiftDropClient().listZones();
  const hubs = await db.swiftDropHub.findMany();
  const hubByDistrict = new Map(hubs.map((h) => [h.districtCode, h]));

  let inserted = 0, updated = 0;
  const unassigned: SyncResult["unassigned"] = [];
  const seen = new Set<string>();
  const now = new Date();

  for (const z of zones) {
    seen.add(z.id);
    const existing = await db.swiftDropZone.findUnique({ where: { id: z.id } });
    if (existing) {
      await db.swiftDropZone.update({
        where: { id: z.id },
        data: { code: z.code, name: z.name, active: true, lastSeenAt: now },
      });
      updated++;
      continue;
    }
    const code = districtCodeForZone(z.code);
    const hub = code ? hubByDistrict.get(code) : undefined;
    if (!hub) {
      unassigned.push({ id: z.id, code: z.code, name: z.name });
      continue;
    }
    await db.swiftDropZone.create({
      data: { id: z.id, hubId: hub.id, source, code: z.code, name: z.name, active: true, enabled: false, hubAssignedBy: "rule", lastSeenAt: now },
    });
    inserted++;
  }

  const gone = await db.swiftDropZone.updateMany({
    where: { source, active: true, id: { notIn: [...seen] } },
    data: { active: false },
  });

  await db.zoneSyncRun.create({
    data: { source, inserted, updated, deactivated: gone.count, unassigned, createdBy: adminUserId },
  });
  return { inserted, updated, deactivated: gone.count, unassigned };
}

/** Admin assignment of a zone that the code rule couldn't place (from the last sync's unassigned list). */
export async function assignZoneToHub(zone: { id: string; code: string; name: string }, hubId: string, adminUserId: string) {
  await db.swiftDropZone.upsert({
    where: { id: zone.id },
    update: { hubId, hubAssignedBy: adminUserId },
    create: {
      id: zone.id, hubId, source: currentMode(), code: zone.code, name: zone.name,
      active: true, enabled: false, hubAssignedBy: adminUserId,
    },
  });
}

/** Server-side rule (plan 8.4): may a customer select this zone right now? */
export function selectableZoneWhere(mode: SwiftDropMode = currentMode()) {
  return { active: true, enabled: true, source: mode, bookingEvidence: { not: "REJECTED_409" }, hub: { enabled: true } } as const;
}

/** Hubs that have at least one customer-selectable zone (checkout's district list). */
export async function selectableHubs(): Promise<SwiftDropHub[]> {
  return db.swiftDropHub.findMany({
    where: { enabled: true, zones: { some: selectableZoneWhere() } },
    orderBy: { districtCode: "asc" },
  });
}

export async function selectableZones(hubId: string): Promise<SwiftDropZone[]> {
  return db.swiftDropZone.findMany({ where: { hubId, ...selectableZoneWhere() }, orderBy: { code: "asc" } });
}

/**
 * Validates a (hub, zone) selection against the address district. Returns the hub and zone, or an error.
 * Used by getDeliveryQuote and, again, inside placeOrder.
 */
export async function validateSelection(hubId: string, zoneId: string, district?: string) {
  const zone = await db.swiftDropZone.findFirst({ where: { id: zoneId, ...selectableZoneWhere() }, include: { hub: true } });
  if (!zone) return { ok: false as const, error: "This delivery zone is not available. Please choose another." };
  if (zone.hubId !== hubId) return { ok: false as const, error: "The delivery zone doesn't belong to the selected district." };
  if (district !== undefined && districtCode(district) !== zone.hub.districtCode) {
    return { ok: false as const, error: "The delivery district doesn't match your address district." };
  }
  return { ok: true as const, zone, hub: zone.hub };
}

/**
 * The store's pickup zone. Live: STORE_PICKUP_ZONE_ID must be a synced, active, live zone under the hub
 * of STORE_PICKUP_DISTRICT. Mock: defaults to the mock zone of that district.
 */
export async function pickupZone(): Promise<{ ok: true; zone: SwiftDropZone } | { ok: false; error: string }> {
  const mode = currentMode();
  const district = process.env.STORE_PICKUP_DISTRICT ?? "Colombo";
  const code = districtCode(district);
  if (!code) return { ok: false, error: "STORE_PICKUP_DISTRICT is not a Sri Lankan district" };
  const id = process.env.STORE_PICKUP_ZONE_ID || (mode === "mock" ? mockUuid(`zone:${code}`) : "");
  if (!id) return { ok: false, error: "STORE_PICKUP_ZONE_ID is not set" };
  const zone = await db.swiftDropZone.findUnique({ where: { id }, include: { hub: true } });
  if (!zone) return { ok: false, error: "The pickup zone has not been synced from SwiftDrop yet (/admin/zones)" };
  if (zone.source !== mode) return { ok: false, error: `The pickup zone belongs to ${zone.source} mode` };
  if (!zone.active) return { ok: false, error: "The pickup zone is inactive in SwiftDrop" };
  if (zone.hub.districtCode !== code) return { ok: false, error: "The pickup zone is not under the store district's hub" };
  return { ok: true, zone };
}

/** Records what a real booking proved about a drop-off zone (plan 8.4). A 409 disables the zone at once. */
export async function recordBookingEvidence(zoneId: string, evidence: "BOOKED" | "REJECTED_409") {
  await db.swiftDropZone.updateMany({
    where: { id: zoneId },
    data: evidence === "REJECTED_409"
      ? { bookingEvidence: evidence, bookingEvidenceAt: new Date(), enabled: false }
      : { bookingEvidence: evidence, bookingEvidenceAt: new Date() },
  });
}
