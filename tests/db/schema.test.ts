import { readFileSync } from "fs";
import path from "path";
import { Prisma } from "@prisma/client";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { hasDb, makeCart, resetDb, seedCatalog, seedZones } from "./helpers";

/** Expects the statement to be refused by the database (trigger, CHECK, unique or privilege). */
async function refused(p: Promise<unknown>, match: RegExp) {
  const err = await p.then(() => null, (e) => e);
  expect(err, "statement should have been refused").not.toBeNull();
  expect(String(err?.message ?? err) + String((err as { meta?: unknown })?.meta ? JSON.stringify((err as { meta?: unknown }).meta) : "")).toMatch(match);
}

async function makeQuote(cartId: string, over: Partial<Prisma.DeliveryQuoteUncheckedCreateInput> = {}) {
  return db.deliveryQuote.create({
    data: {
      cartId, activeForCartId: cartId, mode: "mock", pickupZoneId: "p", dropoffZoneId: "d", hubId: "h", size: "SMALL",
      weightGrams: 800, pairs: 1, inputsHash: "x", amount: new Prisma.Decimal("650.00"), currency: "LKR",
      requestedAt: new Date(), swiftdropQuotedAt: new Date(), status: "ACTIVE", ...over,
    },
  });
}

async function makeOrder(over: Partial<Prisma.OrderUncheckedCreateInput> = {}) {
  return db.order.create({
    data: {
      email: "a@b.c", customerName: "A", phone: "+94771234567", line1: "x", city: "y", district: "Kandy",
      deliveryType: "STANDARD", parcelSize: "SMALL", weightKg: 0.8, subtotal: 100, ...over,
    },
  });
}

describe.skipIf(!hasDb)("database objects and enforcement (plan 7.2, 7.3; V1, V2)", () => {
  beforeEach(resetDb);

  it("hand-written objects exist (triggers, CHECKs, view)", async () => {
    const triggers = await db.$queryRaw<{ tgname: string }[]>`SELECT tgname::text AS tgname FROM pg_trigger WHERE tgname IN ('order_fee_immutable','quote_immutable') ORDER BY 1`;
    expect(triggers.map((t) => t.tgname)).toEqual(["order_fee_immutable", "quote_immutable"]);
    const checks = await db.$queryRaw<{ conname: string }[]>`SELECT conname::text AS conname FROM pg_constraint WHERE conname LIKE 'DeliveryQuote_%_check' ORDER BY 1`;
    expect(checks.map((c) => c.conname)).toEqual(["DeliveryQuote_active_cart_check", "DeliveryQuote_active_flag_check", "DeliveryQuote_status_check"]);
    const views = await db.$queryRaw<{ viewname: string }[]>`SELECT viewname::text AS viewname FROM pg_views WHERE viewname = 'delivery_fee_report'`;
    expect(views).toHaveLength(1);
  });

  it("V1: activeForCartId allows many NULLs and only one active quote per cart", async () => {
    const cart = await makeCart([]);
    const q1 = await makeQuote(cart.id);
    await refused(makeQuote(cart.id), /activeForCartId|Unique constraint/);
    await db.deliveryQuote.update({ where: { id: q1.id }, data: { status: "SUPERSEDED", activeForCartId: null } });
    await makeQuote(cart.id); // a new active one is fine now
    await db.deliveryQuote.create({ data: { ...(await q1Data(cart.id)), status: "SUPERSEDED", activeForCartId: null } });
    expect(await db.deliveryQuote.count({ where: { cartId: cart.id, activeForCartId: null } })).toBe(2);
  });

  it("CHECKs: ACTIVE ⇔ activeForCartId set, and it must equal cartId", async () => {
    const cart = await makeCart([]);
    await refused(makeQuote(cart.id, { activeForCartId: null }), /active_flag_check/);
    await refused(makeQuote(cart.id, { status: "SUPERSEDED" }), /active_flag_check/);
    const other = await makeCart([]);
    await refused(makeQuote(cart.id, { activeForCartId: other.id }), /active_cart_check/);
  });

  it("quote_immutable: amount and inputs never change; status only ACTIVE → SUPERSEDED/CONSUMED", async () => {
    const cart = await makeCart([]);
    const q = await makeQuote(cart.id);
    await refused(db.deliveryQuote.update({ where: { id: q.id }, data: { amount: new Prisma.Decimal("1.00") } }), /quote_immutable/);
    await refused(db.deliveryQuote.update({ where: { id: q.id }, data: { swiftdropQuotedAt: new Date(0) } }), /quote_immutable/);
    await refused(db.deliveryQuote.update({ where: { id: q.id }, data: { dropoffZoneId: "other" } }), /quote_immutable/);
    await db.deliveryQuote.update({ where: { id: q.id }, data: { status: "CONSUMED", activeForCartId: null, consumedAt: new Date() } });
    await refused(db.deliveryQuote.update({ where: { id: q.id }, data: { status: "ACTIVE", activeForCartId: cart.id } }), /quote_immutable/);
  });

  it("order_fee_immutable: customer fee, total and quote link are immutable; carrier fee, parcel ID write-once", async () => {
    const cart = await makeCart([]);
    const q = await makeQuote(cart.id);
    const o = await makeOrder({ deliveryFeeAmount: new Prisma.Decimal("650.00"), totalAmount: new Prisma.Decimal("750.00"), deliveryQuoteId: q.id, swiftdropBookingPayload: { a: 1 } });
    await refused(db.order.update({ where: { id: o.id }, data: { deliveryFeeAmount: new Prisma.Decimal("700.00") } }), /order_fee_immutable/);
    await refused(db.order.update({ where: { id: o.id }, data: { totalAmount: new Prisma.Decimal("1.00") } }), /order_fee_immutable/);
    await refused(db.order.update({ where: { id: o.id }, data: { deliveryQuoteId: null } }), /order_fee_immutable/);

    await db.order.update({ where: { id: o.id }, data: { swiftdropBookingPayload: { a: 2 } } }); // allowed before a parcel exists
    await db.order.update({ where: { id: o.id }, data: { carrierFeeAmount: new Prisma.Decimal("750.00"), carrierFeeCurrency: "LKR", carrierFeeSource: "CREATE_201", carrierFeeRecordedAt: new Date(), swiftdropParcelId: "p1" } });
    await refused(db.order.update({ where: { id: o.id }, data: { carrierFeeAmount: new Prisma.Decimal("800.00") } }), /write-once/);
    await refused(db.order.update({ where: { id: o.id }, data: { carrierFeeSource: "REPLAY_ADMIN" } }), /write-once/);
    await refused(db.order.update({ where: { id: o.id }, data: { swiftdropParcelId: "p2" } }), /write-once/);
    await refused(db.order.update({ where: { id: o.id }, data: { swiftdropBookingPayload: { a: 3 } } }), /frozen/);
    await db.order.update({ where: { id: o.id }, data: { status: "CONFIRMED", lastSyncError: null } }); // ordinary updates still work
  });

  it("legacy orders (new columns NULL) update normally", async () => {
    const o = await makeOrder({ deliveryFee: 600, total: 700 });
    await db.order.update({ where: { id: o.id }, data: { status: "DELIVERED", deliveryStatus: "DELIVERED" } });
  });

  it("deleting a quote used by an order is refused (single FK, Restrict)", async () => {
    const cart = await makeCart([]);
    const q = await makeQuote(cart.id);
    await makeOrder({ deliveryQuoteId: q.id });
    await refused(db.deliveryQuote.delete({ where: { id: q.id } }), /Foreign key|constraint|violates/i);
    await refused(makeOrder({ deliveryQuoteId: q.id }), /deliveryQuoteId|Unique constraint/);
  });

  it("view reports differences, currency mismatch and unknown fees without thresholds", async () => {
    await seedCatalog();
    const z = await seedZones();
    const cart = await makeCart([]);
    const mk = async (fee: string, carrier: string | null, currency: string, parcel: string) => {
      const q = await makeQuote(cart.id, { activeForCartId: null, status: "CONSUMED", dropoffZoneId: z.kandyZone });
      return makeOrder({
        deliveryFeeAmount: new Prisma.Decimal(fee), totalAmount: new Prisma.Decimal(fee), deliveryQuoteId: q.id, swiftdropParcelId: parcel,
        swiftdropMode: "mock", swiftdropZoneId: z.kandyZone, swiftdropHubId: z.kandyHub.id,
        ...(carrier ? { carrierFeeAmount: new Prisma.Decimal(carrier), carrierFeeCurrency: currency, carrierFeeSource: "CREATE_201", carrierFeeRecordedAt: new Date() } : {}),
      });
    };
    await mk("650.00", "750.00", "LKR", "a");
    await mk("650.00", "600.00", "LKR", "b");
    await mk("650.00", "650.00", "LKR", "c");
    await mk("650.00", "7.00", "USD", "d");
    await mk("650.00", null, "LKR", "e");
    const rows = await db.$queryRaw<{ feeStatus: string; differenceAmount: Prisma.Decimal | null }[]>`SELECT "feeStatus", "differenceAmount" FROM delivery_fee_report ORDER BY "orderNumber"`;
    expect(rows.map((r) => [r.feeStatus, r.differenceAmount?.toFixed(2) ?? null])).toEqual([
      ["DIFFERENT", "100.00"], ["DIFFERENT", "-50.00"], ["MATCHED", "0.00"], ["CURRENCY_MISMATCH", null], ["CARRIER_FEE_UNKNOWN", null],
    ]);
  });

  describe("grants.sql (app role)", () => {
    beforeAll(async () => {
      for (const role of ["stridelk_app", "stridelk_readonly"]) {
        await db.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role}; END IF; END $$`);
        await db.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${role}`);
      }
      const sql = readFileSync(path.resolve(__dirname, "../../docs/sql/grants.sql"), "utf8");
      const statements = sql.split("\n").map((l) => l.replace(/--.*$/, "")).join("\n").split(";")
        .map((s) => s.trim()).filter((s) => s && !/^(BEGIN|COMMIT|SELECT)\b/i.test(s));
      for (const s of statements) await db.$executeRawUnsafe(s);
    });

    const asApp = (sql: string) => db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE stridelk_app");
      return tx.$executeRawUnsafe(sql);
    });

    it("StockRestock is append-only and the view read-only for the app", async () => {
      await refused(asApp(`UPDATE "StockRestock" SET quantity = 1`), /permission denied/);
      await refused(asApp(`DELETE FROM "StockRestock"`), /permission denied/);
      await refused(asApp(`UPDATE delivery_fee_report SET "carrierFeeSource" = 'x'`), /permission denied|cannot update view/);
      const [priv] = await db.$queryRaw<{ upd: boolean; sel: boolean }[]>`
        SELECT has_table_privilege('stridelk_app', '"delivery_fee_report"', 'UPDATE') AS upd,
               has_table_privilege('stridelk_app', '"delivery_fee_report"', 'SELECT') AS sel`;
      expect(priv).toEqual({ upd: false, sel: true });
      await refused(asApp(`DROP TRIGGER order_fee_immutable ON "Order"`), /must be owner|permission denied/);
      await asApp(`SELECT 1 FROM delivery_fee_report`);
    });
  });
});

async function q1Data(cartId: string) {
  return {
    cartId, mode: "mock", pickupZoneId: "p", dropoffZoneId: "d", hubId: "h", size: "SMALL" as const, weightGrams: 800, pairs: 1,
    inputsHash: "x", amount: new Prisma.Decimal("650.00"), currency: "LKR", requestedAt: new Date(), swiftdropQuotedAt: new Date(),
  };
}
