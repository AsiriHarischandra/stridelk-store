import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { canViewOrder } from "@/lib/order-access";
import { toStatusDTO } from "@/lib/tracking";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ orderNumber: string }> }) {
  const num = Number((await params).orderNumber);
  const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!Number.isInteger(num) || num <= 0 || num > 2_147_483_647) return notFound();

  const order = await db.order.findUnique({ where: { orderNumber: num }, include: { events: true } });
  if (!order || !(await canViewOrder(order))) return notFound();

  return NextResponse.json(toStatusDTO(order), { headers: { "Cache-Control": "no-store" } });
}