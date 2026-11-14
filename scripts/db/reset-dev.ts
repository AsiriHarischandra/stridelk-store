/**
 * DESTRUCTIVE: resets an approved development database (drops all data and re-applies migrations).
 *
 *   npm run db:reset:dev -- --i-understand-this-deletes-data
 *
 * Runs only after G1–G7 pass. It never loads data afterwards (no Prisma seed hook);
 * run `npm run db:bootstrap -- --apply --target=development` yourself if you want the demo catalogue.
 *
 * Wrapper scripts prevent accidents only: `npx prisma migrate reset` run directly bypasses them.
 */
import {
  MAX_DEV_RESET_ORDERS,
  confirmTyped,
  countRows,
  describeTarget,
  fail,
  guardDevDatabase,
  hasFlag,
  loadLocalEnv,
  runMain,
  runPrisma,
} from "./guard";

runMain(async () => {
  loadLocalEnv();
  if (!hasFlag("--i-understand-this-deletes-data")) {
    fail("Add --i-understand-this-deletes-data to confirm you want to erase this development database.");
  }

  const t = await guardDevDatabase({ rejectProtected: true }); // G1–G5
  const counts = await countRows(t.directUrl.url);

  console.log("\nThis will ERASE ALL DATA in:");
  console.log(describeTarget(t));
  console.log(`  orders      ${counts.orders}`);
  console.log(`  users       ${counts.users}${counts.tablesMissing ? " (tables not created yet)" : ""}\n`);

  if (counts.orders > MAX_DEV_RESET_ORDERS) {
    fail(`G6: this database has ${counts.orders} orders (limit ${MAX_DEV_RESET_ORDERS}). Refusing to reset.`);
  }

  await confirmTyped(`RESET ${t.branchId}`); // G7

  const r = runPrisma(["migrate", "reset", "--force", "--skip-seed"], {
    databaseUrl: t.databaseUrl.url,
    directUrl: t.directUrl.url,
  });
  if (r.status !== 0) return r.status;

  console.log("\nReset complete. No data was loaded.");
  console.log("To load the demo catalogue: npm run db:bootstrap -- --apply --target=development");
  return 0;
});
