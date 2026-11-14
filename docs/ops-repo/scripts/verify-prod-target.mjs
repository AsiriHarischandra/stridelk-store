// Verifies that DATABASE_URL and DIRECT_URL are the same DIRECT URL of the approved
// production root branch, that no .env file can interfere, and that Prisma versions match.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fail, parseDirectNeonUrl, runMain } from "./pg-env-from-url.mjs";
import { loadProductionTarget, verifyProductionWithNeon } from "./neon-target.mjs";

const strip = (v) => String(v ?? "").replace(/^[\^~]/, "");

runMain(async () => {
  const databaseUrl = process.env.DATABASE_URL;
  const directUrl = process.env.DIRECT_URL;
  if (!databaseUrl || !directUrl) fail("DATABASE_URL and DIRECT_URL must both be set.");
  if (databaseUrl !== directUrl) fail("DATABASE_URL and DIRECT_URL must be the same direct production URL in this step.");
  const parsed = parseDirectNeonUrl("DIRECT_URL", directUrl);

  for (const file of [".env", "app/.env"]) {
    if (existsSync(file)) fail(`${file} exists. Refusing, so Prisma cannot load any other credentials.`);
  }

  const ops = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
  const app = JSON.parse(readFileSync(resolve("app/package.json"), "utf8"));
  const installed = JSON.parse(readFileSync(resolve("node_modules/prisma/package.json"), "utf8")).version;
  const pinned = strip(ops.dependencies?.prisma);
  const appPrisma = strip(app.devDependencies?.prisma ?? app.dependencies?.prisma);
  const appClient = strip(app.dependencies?.["@prisma/client"]);
  if (installed !== pinned) fail(`Installed Prisma ${installed} is not the pinned ${pinned}.`);
  if (appPrisma !== pinned || appClient !== pinned) {
    fail(`stridelk-store uses Prisma ${appPrisma} / @prisma/client ${appClient}, but the ops repo pins ${pinned}.`);
  }

  const target = loadProductionTarget(parsed.endpointId, parsed.database);
  await verifyProductionWithNeon(target, process.env.NEON_API_KEY);

  console.log("Production target verified (direct connection, root branch):");
  console.log(`  project   ${target.projectId}`);
  console.log(`  branch    ${target.branchId}`);
  console.log(`  endpoint  ${target.endpointId}`);
  console.log(`  database  ${target.database}`);
  console.log(`  prisma    ${pinned}`);
});
