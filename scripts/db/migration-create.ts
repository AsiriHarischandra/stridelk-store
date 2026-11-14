/**
 * Creates a new migration file WITHOUT touching the development database.
 * Prisma calculates the SQL using only the disposable shadow database
 * (SHADOW_DATABASE_URL), which must pass checks S1–S6 first.
 *
 *   npm run db:migration:create -- --name add_wishlist
 *
 * We do not use `prisma migrate dev` because it can offer to reset the database.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fail, getOption, guardShadow, loadLocalEnv, runMain, runPrisma } from "./guard";

runMain(async () => {
  loadLocalEnv();
  const name = getOption("--name");
  if (!name || !/^[a-z0-9_]{1,60}$/.test(name)) {
    fail("Provide --name using lowercase letters, digits and underscores (max 60), e.g. --name add_wishlist.");
  }

  const { shadow } = await guardShadow(); // S1–S6

  // The shadow URL is used for every Prisma variable, so nothing else can be reached.
  const r = runPrisma(
    [
      "migrate", "diff",
      "--from-migrations", "prisma/migrations",
      "--to-schema-datamodel", "prisma/schema.prisma",
      "--shadow-database-url", shadow.url,
      "--script",
    ],
    { databaseUrl: shadow.url, directUrl: shadow.url },
    { captureStdout: true },
  );
  if (r.status !== 0) fail("prisma migrate diff failed (see the output above). No migration was created.");

  const sql = r.stdout.replace(/\r\n/g, "\n");
  const hasStatements = sql.split("\n").some((line) => line.trim() !== "" && !line.trim().startsWith("--"));
  if (!hasStatements) {
    console.log("No schema changes found. No migration was created.");
    return 0;
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14); // YYYYMMDDHHMMSS (UTC)
  const folder = `${stamp}_${name}`;
  const dir = resolve(process.cwd(), "prisma", "migrations", folder);
  if (existsSync(dir)) fail(`prisma/migrations/${folder} already exists.`);
  mkdirSync(dir);
  writeFileSync(join(dir, "migration.sql"), sql.endsWith("\n") ? sql : `${sql}\n`, { flag: "wx" });

  console.log(`Created prisma/migrations/${folder}/migration.sql`);
  console.log("Review the SQL, then apply it to your development database with: npm run db:migrate:apply:dev");
  return 0;
});
