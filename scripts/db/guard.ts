/**
 * Database safety guard for StrideLK scripts.
 *
 * These checks PREVENT ACCIDENTS. They are not a security boundary: anyone with
 * database credentials can bypass them by running Prisma, psql or the Neon SQL
 * Editor directly. Real protection comes from restricted database roles, the
 * separate Neon production organization/project, and Neon restore/backups.
 * See docs/db-runbook.md.
 *
 * Checks:
 *  G1 local only            G2 URL shape            G3 DATABASE_URL/DIRECT_URL match
 *  G4 approved config       G5 Neon API (read-only)  G6 order limit   G7 typed confirmation
 *  S1–S6 shadow database checks (used before creating migrations)
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { parseEnv } from "node:util";
import { Prisma, PrismaClient } from "@prisma/client";
import { getBranch, getEndpoint, NeonApiError } from "./neon-api";

export class GuardError extends Error {}

export function fail(message: string): never {
  throw new GuardError(message);
}

export const MAX_DEV_RESET_ORDERS = 100;
const CONFIG_PATH = "config/neon-branches.json";
const PLACEHOLDER = "REPLACE_WITH_";

/* ------------------------------------------------------------------ env */

/** Loads ./.env if present. Variables already set in the shell are NOT overridden. */
export function loadLocalEnv(): void {
  const file = resolve(process.cwd(), ".env");
  if (!existsSync(file)) return;
  const parsed = parseEnv(readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined && value !== undefined) process.env[key] = value;
  }
}

const AUTOMATION_MARKERS = ["CI", "GITHUB_ACTIONS", "VERCEL", "VERCEL_ENV"];

/** G1: development database commands may only run on a developer machine. */
export function assertLocalOnly(): void {
  const found = AUTOMATION_MARKERS.filter((k) => (process.env[k] ?? "") !== "");
  if (found.length > 0) {
    fail(`G1: development database commands only run on a developer machine (found ${found.join(", ")}).`);
  }
  if (process.env.NODE_ENV === "production") fail("G1: NODE_ENV=production is set.");
}

/* ------------------------------------------------------------------ args */

export function hasFlag(name: string): boolean {
  return process.argv.slice(2).includes(name);
}

export function getOption(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

/* ------------------------------------------------------------------ G2: URL shape */

export type NeonUrl = {
  name: string;
  url: string;
  host: string;
  endpointId: string;
  pooled: boolean;
  database: string;
};

export function parseNeonUrl(name: string, value: string | undefined): NeonUrl {
  if (!value) fail(`G2: ${name} is not set.`);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    fail(`G2: ${name} is not a valid URL.`);
  }
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") fail(`G2: ${name} is not a PostgreSQL URL.`);
  const host = u.hostname.toLowerCase();
  if (!host.endsWith(".neon.tech")) fail(`G2: ${name} is not a Neon host (*.neon.tech).`);
  const label = host.split(".")[0];
  if (!/^ep-[a-z0-9-]+$/.test(label)) fail(`G2: ${name} host does not start with a Neon endpoint ID.`);
  const pooled = label.endsWith("-pooler");
  const endpointId = pooled ? label.slice(0, -"-pooler".length) : label;
  if (u.searchParams.get("sslmode") !== "require") fail(`G2: ${name} must include sslmode=require.`);
  const options = u.searchParams.get("options");
  if (options !== null) {
    const m = /endpoint=([a-z0-9-]+)/.exec(options);
    if (!m || m[1] !== endpointId) fail(`G2: ${name} has an options=endpoint value that does not match its host.`);
  }
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!database) fail(`G2: ${name} has no database name.`);
  return { name, url: value, host, endpointId, pooled, database };
}

/* ------------------------------------------------------------------ G4: approved config */

type Environment = "development" | "preview" | "production";
type Classification = "production" | "non-production";
type BranchEntry = { environment: Environment; endpoints: string[]; databases: { app: string; shadow?: string } };
type ProjectEntry = { classification: Classification; branches: Record<string, BranchEntry> };
type NeonConfig = { projects: Record<string, ProjectEntry> };

export type Target = {
  projectId: string;
  classification: Classification;
  branchId: string;
  environment: Environment;
  endpointId: string;
  databases: { app: string; shadow?: string };
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function loadConfig(): NeonConfig {
  const file = resolve(process.cwd(), CONFIG_PATH);
  if (!existsSync(file)) fail(`G4: ${CONFIG_PATH} not found (run commands from the repository root).`);
  const text = readFileSync(file, "utf8");
  if (text.includes(PLACEHOLDER)) {
    fail(`G4: ${CONFIG_PATH} still contains ${PLACEHOLDER} placeholders. Complete the Neon setup first.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail(`G4: ${CONFIG_PATH} is not valid JSON.`);
  }
  if (!isRecord(raw) || !isRecord(raw.projects)) fail(`G4: ${CONFIG_PATH} has no "projects" object.`);

  const seenEndpoints = new Set<string>();
  for (const [projectId, project] of Object.entries(raw.projects)) {
    if (!isRecord(project) || !isRecord(project.branches)) fail(`G4: project ${projectId} is malformed.`);
    const cls = project.classification;
    if (cls !== "production" && cls !== "non-production") fail(`G4: project ${projectId} has an invalid classification.`);
    for (const [branchId, branch] of Object.entries(project.branches)) {
      if (!isRecord(branch) || !Array.isArray(branch.endpoints) || !isRecord(branch.databases)) {
        fail(`G4: branch ${branchId} is malformed.`);
      }
      const env = branch.environment;
      if (env !== "development" && env !== "preview" && env !== "production") fail(`G4: branch ${branchId} has an invalid environment.`);
      if ((cls === "production") !== (env === "production")) {
        fail(`G4: branch ${branchId}: production branches must live only in the production project.`);
      }
      if (typeof branch.databases.app !== "string" || !branch.databases.app) fail(`G4: branch ${branchId} has no app database.`);
      for (const ep of branch.endpoints) {
        if (typeof ep !== "string" || !/^ep-[a-z0-9-]+$/.test(ep)) fail(`G4: branch ${branchId} lists an invalid endpoint ID.`);
        if (seenEndpoints.has(ep)) fail(`G4: endpoint ${ep} is listed more than once.`);
        seenEndpoints.add(ep);
      }
    }
  }
  return raw as unknown as NeonConfig;
}

export function classifyEndpoint(config: NeonConfig, endpointId: string): Target | null {
  for (const [projectId, project] of Object.entries(config.projects)) {
    for (const [branchId, branch] of Object.entries(project.branches)) {
      if (branch.endpoints.includes(endpointId)) {
        return {
          projectId,
          classification: project.classification,
          branchId,
          environment: branch.environment,
          endpointId,
          databases: branch.databases,
        };
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ G5: Neon API */

export async function verifyWithNeon(target: Target, apiKey: string | undefined, opts: { rejectProtected: boolean }) {
  if (!apiKey) fail("G5: NEON_API_KEY is not set, so the database cannot be confirmed. Refusing.");
  try {
    const ep = await getEndpoint(target.projectId, target.endpointId, apiKey);
    if (ep.project_id !== target.projectId) fail(`G5: endpoint ${target.endpointId} is not in project ${target.projectId}.`);
    if (ep.branch_id !== target.branchId) {
      fail(`G5: Neon says endpoint ${target.endpointId} belongs to branch ${ep.branch_id}, but the config says ${target.branchId}.`);
    }
    if (ep.type !== "read_write") fail(`G5: endpoint ${target.endpointId} is not a read-write endpoint (type: ${ep.type}).`);
    const br = await getBranch(target.projectId, target.branchId, apiKey);
    if (br.id !== target.branchId || br.project_id !== target.projectId) fail(`G5: branch ${target.branchId} does not match.`);
    if (opts.rejectProtected && br.protected === true) fail(`G5: branch ${target.branchId} is protected. Refusing.`);
  } catch (e) {
    if (e instanceof NeonApiError) fail(`G5: ${e.message}. Refusing because the database cannot be confirmed.`);
    throw e;
  }
}

/* ------------------------------------------------------------------ G2–G5 combined */

export type Identified = Target & { databaseUrl: NeonUrl; directUrl: NeonUrl };

/**
 * Identifies the database behind DATABASE_URL / DIRECT_URL.
 * `allow` runs BEFORE any Neon API call and returns an error message to refuse.
 */
export async function identifyDatabase(opts: {
  rejectProtected: boolean;
  requireBothDirect?: boolean;
  allow: (t: Target) => string | null;
}): Promise<Identified> {
  const databaseUrl = parseNeonUrl("DATABASE_URL", process.env.DATABASE_URL);
  const directUrl = parseNeonUrl("DIRECT_URL", process.env.DIRECT_URL);

  if (directUrl.pooled) fail("G3: DIRECT_URL must be a direct (non-pooled) connection.");
  if (opts.requireBothDirect && databaseUrl.pooled) fail("G3: DATABASE_URL must be a direct (non-pooled) connection here.");
  if (databaseUrl.endpointId !== directUrl.endpointId || databaseUrl.database !== directUrl.database) {
    fail("G3: DATABASE_URL and DIRECT_URL do not point to the same Neon endpoint and database.");
  }

  const target = classifyEndpoint(loadConfig(), directUrl.endpointId);
  if (!target) fail(`G4: endpoint ${directUrl.endpointId} is not listed in ${CONFIG_PATH}.`);
  if (target.databases.app !== directUrl.database) {
    fail(`G4: database "${directUrl.database}" is not the approved app database ("${target.databases.app}") for this branch.`);
  }
  const refusal = opts.allow(target);
  if (refusal) fail(refusal);

  await verifyWithNeon(target, process.env.NEON_API_KEY, { rejectProtected: opts.rejectProtected });
  return { ...target, databaseUrl, directUrl };
}

function checkDevProjectId(projectId: string, label: string) {
  const expected = process.env.NEON_DEV_PROJECT_ID;
  if (expected && expected !== projectId) fail(`${label}: NEON_DEV_PROJECT_ID does not match the project of this database.`);
}

/** G1–G5 for development-only commands. */
export async function guardDevDatabase(opts: { rejectProtected: boolean }): Promise<Identified> {
  assertLocalOnly();
  const t = await identifyDatabase({
    rejectProtected: opts.rejectProtected,
    allow: (target) =>
      target.classification === "non-production" && target.environment === "development"
        ? null
        : `G4: this is a ${target.environment} database in a ${target.classification} project. ` +
          "Development commands only run against approved development branches.",
  });
  checkDevProjectId(t.projectId, "G4");
  return t;
}

/* ------------------------------------------------------------------ S1–S6: shadow database */

export async function guardShadow(): Promise<{ shadow: NeonUrl; target: Target }> {
  assertLocalOnly(); // S1
  const shadow = parseNeonUrl("SHADOW_DATABASE_URL", process.env.SHADOW_DATABASE_URL); // S1
  if (shadow.pooled) fail("S1: SHADOW_DATABASE_URL must be a direct (non-pooled) connection.");

  const target = classifyEndpoint(loadConfig(), shadow.endpointId);
  if (!target) fail(`S2: the shadow endpoint ${shadow.endpointId} is not listed in ${CONFIG_PATH}.`);
  if (target.classification !== "non-production" || target.environment !== "development") {
    fail("S2: SHADOW_DATABASE_URL must belong to an approved development branch in the DEV project.");
  }
  checkDevProjectId(target.projectId, "S2");

  const shadowName = target.databases.shadow;
  if (!shadowName) fail("S4: no shadow database is configured for this development branch.");
  if (shadow.database !== shadowName) {
    fail(`S4: SHADOW_DATABASE_URL must use the database "${shadowName}" exactly (got "${shadow.database}").`);
  }
  if (shadowName === target.databases.app) fail("S5: config error: the shadow and app database names are the same.");
  for (const name of ["DATABASE_URL", "DIRECT_URL"]) {
    const value = process.env[name];
    if (!value) continue;
    const other = parseNeonUrl(name, value);
    if (other.endpointId === shadow.endpointId && other.database === shadow.database) {
      fail(`S5: SHADOW_DATABASE_URL points to the same database as ${name}.`);
    }
  }

  await verifyWithNeon(target, process.env.NEON_API_KEY, { rejectProtected: false }); // S3

  const current = await withPrisma(shadow.url, async (db) => {
    const rows = await db.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    return rows[0]?.db;
  });
  if (current !== shadowName) fail(`S6: the server reports database "${current}", expected "${shadowName}".`);

  return { shadow, target };
}

/* ------------------------------------------------------------------ G6 / G7 */

export async function withPrisma<T>(url: string, fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = new PrismaClient({ datasources: { db: { url } } });
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

/** Counts orders and users. A database without tables yet counts as empty. */
export async function countRows(url: string): Promise<{ orders: number; users: number; tablesMissing: boolean }> {
  return withPrisma(url, async (db) => {
    try {
      const [orders, users] = await Promise.all([db.order.count(), db.user.count()]);
      return { orders, users, tablesMissing: false };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2021") {
        return { orders: 0, users: 0, tablesMissing: true };
      }
      throw e;
    }
  });
}

/** G7: requires an interactive terminal and the exact confirmation text. */
export async function confirmTyped(expected: string): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail("G7: an interactive terminal is required to confirm.");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Type exactly "${expected}" to continue: `);
    if (answer.trim() !== expected) fail("G7: the confirmation text did not match. Nothing was changed.");
  } finally {
    rl.close();
  }
}

/* ------------------------------------------------------------------ Prisma CLI */

/** Runs the project's own Prisma CLI (no shell) with exactly the verified URLs. */
export function runPrisma(
  args: string[],
  urls: { databaseUrl: string; directUrl: string },
  opts: { captureStdout?: boolean } = {},
): { status: number; stdout: string } {
  const cli = resolve(process.cwd(), "node_modules", "prisma", "build", "index.js");
  if (!existsSync(cli)) fail("The Prisma CLI was not found in node_modules. Run npm install.");
  const result = spawnSync(process.execPath, [cli, ...args], {
    stdio: ["inherit", opts.captureStdout ? "pipe" : "inherit", "inherit"],
    env: {
      ...process.env,
      DATABASE_URL: urls.databaseUrl,
      DIRECT_URL: urls.directUrl,
      PRISMA_HIDE_UPDATE_MESSAGE: "true",
    },
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) fail(`Could not start the Prisma CLI: ${result.error.message}`);
  return { status: result.status ?? 1, stdout: typeof result.stdout === "string" ? result.stdout : "" };
}

/* ------------------------------------------------------------------ output */

export function describeTarget(t: Target): string {
  return [
    `  project     ${t.projectId} (${t.classification})`,
    `  branch      ${t.branchId} (${t.environment})`,
    `  endpoint    ${t.endpointId}`,
    `  database    ${t.databases.app}`,
  ].join("\n");
}

/** Runs a script's main function and converts guard refusals into exit code 1. */
export function runMain(main: () => Promise<number | void>): void {
  main()
    .then((code) => process.exit(typeof code === "number" ? code : 0))
    .catch((e: unknown) => {
      if (e instanceof GuardError) console.error(`\n✖ Refused. ${e.message}`);
      else console.error(`\n✖ Failed: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    });
}
