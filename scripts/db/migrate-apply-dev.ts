/**
 * Applies pending migrations to an approved development database.
 * Uses `prisma migrate deploy`, which never resets and never prompts.
 *
 *   npm run db:migrate:apply:dev      # apply pending migrations, then prisma generate
 *   npm run db:migrate:status:dev     # read-only status
 */
import { describeTarget, guardDevDatabase, hasFlag, loadLocalEnv, runMain, runPrisma } from "./guard";

runMain(async () => {
  loadLocalEnv();
  const statusOnly = hasFlag("--status");
  const t = await guardDevDatabase({ rejectProtected: false }); // G1–G5
  console.log(`Development database:\n${describeTarget(t)}\n`);
  const urls = { databaseUrl: t.databaseUrl.url, directUrl: t.directUrl.url };

  if (statusOnly) return runPrisma(["migrate", "status"], urls).status;

  const deploy = runPrisma(["migrate", "deploy"], urls);
  if (deploy.status !== 0) {
    console.error(
      "\nprisma migrate deploy stopped. This command never resets the database.\n" +
        "If the database has drifted or a migration failed, fix it manually, or (development only) run:\n" +
        "  npm run db:reset:dev -- --i-understand-this-deletes-data",
    );
    return deploy.status;
  }
  return runPrisma(["generate"], urls).status;
});
