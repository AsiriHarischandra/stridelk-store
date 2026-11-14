import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/** GET /api/health        → app is up (used by Docker; doesn't wake the DB)
 *  GET /api/health?deep=1 → also checks the database */
export async function GET(req: Request) {
  const deep = new URL(req.url).searchParams.get("deep") === "1";
  const base = { ok: true, service: "stridelk-store", mode: process.env.SWIFTDROP_MODE ?? "mock", time: new Date().toISOString() };
  if (!deep) return NextResponse.json(base);

  try {
    await db.$queryRaw`SELECT 1`;
    return NextResponse.json({ ...base, db: "up" });
  } catch {
    return NextResponse.json({ ...base, ok: false, db: "down" }, { status: 503 });
  }
}