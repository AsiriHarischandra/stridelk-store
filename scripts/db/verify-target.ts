/**
 * Verifies that DATABASE_URL / DIRECT_URL point to the expected approved Neon target
 * (config/neon-branches.json + read-only Neon API lookups). Used by CI workflows
 * before running migrations. Prints no secrets.
 *
 *   npx tsx scripts/db/verify-target.ts --expect=preview --require-direct
 */
import { describeTarget, fail, getOption, hasFlag, identifyDatabase, loadLocalEnv, runMain } from "./guard";

const EXPECTED = ["development", "preview", "production"];

runMain(async () => {
  loadLocalEnv();
  const expect = getOption("--expect");
  if (!expect || !EXPECTED.includes(expect)) fail("Use --expect=development|preview|production.");

  const t = await identifyDatabase({
    rejectProtected: false,
    requireBothDirect: hasFlag("--require-direct"),
    allow: (target) => (target.environment === expect ? null : `Expected a ${expect} database, but this is ${target.environment}.`),
  });
  console.log(`Target verified:\n${describeTarget(t)}`);
  return 0;
});
