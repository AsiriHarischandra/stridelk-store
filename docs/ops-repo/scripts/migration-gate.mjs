// Production migration gate. Never decides from Prisma's English output.
//
//   node scripts/migration-gate.mjs                    # deploy gate: 4a (Prisma exit code) AND 4b (SQL check)
//   node scripts/migration-gate.mjs --pending-report   # before migrating: list pending migrations, fail on anything else
//
// Env: DATABASE_URL = DIRECT_URL = read-only DIRECT production URL, PG_BIN, PG_CLIENT_MAJOR,
//      MIGRATION_CHECKSUM_RULE = "raw" | "lf" (confirmed by test T7; the gate refuses to run without it).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fail, parseDirectNeonUrl, pgBin, pgEnvFromUrl, runMain } from "./pg-env-from-url.mjs";

const MIGRATIONS_DIR = "app/prisma/migrations";
const SCHEMA = "app/prisma/schema.prisma";
const NAME_RE = /^[0-9]{14}_[a-z0-9_]+$/;
const pendingReport = process.argv.includes("--pending-report");

function checksumRule() {
  const rule = process.env.MIGRATION_CHECKSUM_RULE;
  if (rule !== "raw" && rule !== "lf") {
    fail("MIGRATION_CHECKSUM_RULE must be 'raw' or 'lf' as confirmed by test T7 (docs/db-runbook.md). The gate stays disabled until then.");
  }
  return rule;
}

/** CRLF -> LF at byte level (only used if T7 shows Prisma normalises line endings). */
function crlfToLf(buf) {
  const out = Buffer.alloc(buf.length);
  let n = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a) continue;
    out[n++] = buf[i];
  }
  return out.subarray(0, n);
}

function localMigrations(rule) {
  const dir = resolve(MIGRATIONS_DIR);
  if (!existsSync(dir)) fail(`F6: ${MIGRATIONS_DIR} not found.`);
  const result = new Map();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!NAME_RE.test(entry.name)) fail(`F6: local migration folder "${entry.name}" has an unexpected name.`);
    const file = join(dir, entry.name, "migration.sql");
    if (!existsSync(file)) fail(`F6: ${entry.name} has no migration.sql.`);
    const raw = readFileSync(file);
    const bytes = rule === "lf" ? crlfToLf(raw) : raw;
    result.set(entry.name, createHash("sha256").update(bytes).digest("hex"));
  }
  return result;
}

function psql(pgEnv, sql) {
  const r = spawnSync(pgBin("psql"), ["-X", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-F", "\t", "-c", sql], {
    env: { ...process.env, ...pgEnv },
    encoding: "utf8",
  });
  if (r.error) fail(`F6: could not run psql (${r.error.message}).`);
  if (r.status !== 0) fail(`F6: psql exited with code ${r.status}: ${String(r.stderr ?? "").trim().split("\n")[0]}`);
  return String(r.stdout ?? "");
}

runMain(async () => {
  const rule = checksumRule();
  const databaseUrl = process.env.DATABASE_URL;
  const directUrl = process.env.DIRECT_URL;
  if (!databaseUrl || databaseUrl !== directUrl) fail("DATABASE_URL and DIRECT_URL must be the same direct read-only URL.");
  const parsed = parseDirectNeonUrl("DIRECT_URL", directUrl);
  const pgEnv = pgEnvFromUrl(parsed);

  // ---- 4a: Prisma exit code (deploy mode only) ----
  let rc = 0;
  if (!pendingReport) {
    const cli = resolve("node_modules/prisma/build/index.js");
    if (!existsSync(cli)) fail("The pinned Prisma CLI is not installed (run npm ci).");
    const r = spawnSync(process.execPath, [cli, "migrate", "status", "--schema", SCHEMA], {
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: "true" },
    });
    rc = r.error ? 1 : r.status ?? 1;
    console.log(`4a: prisma migrate status exit code = ${rc}`);
  }

  // ---- 4b: SQL check ----
  const failures = [];

  const serverNum = Number(psql(pgEnv, "SHOW server_version_num").trim());
  if (!Number.isInteger(serverNum) || serverNum <= 0) fail("F6: unexpected server_version_num output.");
  const serverMajor = Math.floor(serverNum / 10000);
  if (String(serverMajor) !== String(process.env.PG_CLIENT_MAJOR)) {
    failures.push(`F6: server major version ${serverMajor} does not match PG_CLIENT_MAJOR ${process.env.PG_CLIENT_MAJOR}.`);
  }

  const local = localMigrations(rule);
  const tableExists = psql(pgEnv, "SELECT to_regclass('public._prisma_migrations') IS NOT NULL").trim();
  if (tableExists !== "t" && tableExists !== "f") fail("F6: unexpected output while checking for _prisma_migrations.");

  const active = new Map(); // finished_at IS NOT NULL AND rolled_back_at IS NULL
  let rowCount = 0;
  if (tableExists === "f") {
    if (!pendingReport) failures.push("F6: the _prisma_migrations table does not exist.");
  } else {
    const out = psql(
      pgEnv,
      "SELECT migration_name, checksum, (finished_at IS NOT NULL), (rolled_back_at IS NOT NULL) " +
        "FROM _prisma_migrations ORDER BY migration_name",
    );
    for (const line of out.split("\n")) {
      if (line === "") continue;
      rowCount++;
      const cols = line.split("\t");
      if (cols.length !== 4) fail("F6: a _prisma_migrations row does not have exactly 4 fields.");
      const [name, checksum, finished, rolledBack] = cols;
      if (!NAME_RE.test(name)) fail(`F6: unexpected migration name in the database: "${name}".`);
      if (!/^[0-9a-f]{64}$/.test(checksum)) fail(`F6: unexpected checksum format for ${name}.`);
      if (!["t", "f"].includes(finished) || !["t", "f"].includes(rolledBack)) fail(`F6: unexpected flag values for ${name}.`);
      if (rolledBack === "t") continue; // rolled back: ignored entirely
      if (finished === "f") {
        failures.push(`F1: migration ${name} failed or is unfinished (not resolved).`);
        continue;
      }
      if (active.has(name)) failures.push(`F3: migration ${name} has more than one active row.`);
      else active.set(name, checksum);
    }
  }

  const pending = [...local.keys()].filter((n) => !active.has(n));
  for (const name of [...active.keys()].filter((n) => !local.has(n))) {
    failures.push(`F4: the database has migration ${name}, which this commit does not contain.`);
  }
  for (const [name, checksum] of active) {
    if (local.has(name) && local.get(name) !== checksum) {
      failures.push(`F5: ${name} was changed after it was applied (checksum mismatch, rule "${rule}").`);
    }
  }

  if (pendingReport) {
    if (failures.length > 0) {
      failures.forEach((f) => console.error(`::error::${f}`));
      return 1;
    }
    if (pending.length === 0) fail("Nothing to migrate: the database already matches this commit.");
    console.log(`Pending migrations (${pending.length}), sha256 by rule "${rule}":`);
    for (const name of pending) console.log(`  ${name}  ${local.get(name)}`);
    return 0;
  }

  for (const name of pending) failures.push(`F2: migration ${name} is pending.`);
  if (local.size > 0 && active.size === 0) failures.push(`F6: no active migration rows (${rowCount} rows read) while migrations exist locally.`);

  if (rc === 0 && failures.length === 0) {
    console.log(`Migration gate PASSED: ${active.size} migrations applied, none pending, checksums match ("${rule}").`);
    return 0;
  }
  if (rc !== 0) console.error(`::error::4a: prisma migrate status exited with code ${rc}.`);
  failures.forEach((f) => console.error(`::error::${f}`));
  console.error("::error::Migration gate FAILED. Nothing was deployed.");
  return 1;
});
