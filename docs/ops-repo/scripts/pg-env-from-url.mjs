// Shared helpers for stridelk-prod-ops scripts (Node 22, no dependencies).
// Converts a direct Neon URL into standard PostgreSQL variables and masks the password in logs.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export class OpsError extends Error {}

export function fail(message) {
  throw new OpsError(message);
}

/** Masks a value in GitHub Actions logs before it can ever be printed. */
export function mask(value) {
  if (value && process.env.GITHUB_ACTIONS === "true") process.stdout.write(`::add-mask::${value}\n`);
}

/** Parses a DIRECT (non-pooled) Neon URL. Refuses pooled URLs and the `options` parameter. */
export function parseDirectNeonUrl(name, value) {
  if (!value) fail(`${name} is not set.`);
  let u;
  try {
    u = new URL(value);
  } catch {
    fail(`${name} is not a valid URL.`);
  }
  mask(decodeURIComponent(u.password));
  if (u.protocol !== "postgresql:" && u.protocol !== "postgres:") fail(`${name} is not a PostgreSQL URL.`);
  const host = u.hostname.toLowerCase();
  if (!host.endsWith(".neon.tech")) fail(`${name} is not a Neon host.`);
  const label = host.split(".")[0];
  if (!/^ep-[a-z0-9-]+$/.test(label)) fail(`${name} host does not start with a Neon endpoint ID.`);
  if (label.endsWith("-pooler")) fail(`${name} is a pooled connection. A direct connection is required.`);
  if (u.searchParams.get("sslmode") !== "require") fail(`${name} must include sslmode=require.`);
  if (u.searchParams.has("options")) fail(`${name} must not use the options parameter.`);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!database) fail(`${name} has no database name.`);
  return {
    name,
    host,
    port: u.port || "5432",
    endpointId: label,
    database,
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
  };
}

/** Standard libpq variables for psql/pg_dump. The password is masked first. */
export function pgEnvFromUrl(parsed) {
  mask(parsed.password);
  return {
    PGHOST: parsed.host,
    PGPORT: parsed.port,
    PGDATABASE: parsed.database,
    PGUSER: parsed.user,
    PGPASSWORD: parsed.password,
    PGSSLMODE: "require",
    PGCONNECT_TIMEOUT: "15",
    PGAPPNAME: "stridelk-prod-ops",
  };
}

/** Absolute path of a PostgreSQL client binary installed by install-pg-client.sh. */
export function pgBin(binary) {
  const dir = process.env.PG_BIN;
  if (!dir) fail("PG_BIN is not set. Run scripts/install-pg-client.sh in this job first.");
  const file = resolve(dir, binary);
  if (!existsSync(file)) fail(`${file} was not found.`);
  return file;
}

export function runMain(main) {
  main()
    .then((code) => process.exit(typeof code === "number" ? code : 0))
    .catch((e) => {
      const msg = e instanceof OpsError ? e.message : `Unexpected error: ${e instanceof Error ? e.message : String(e)}`;
      console.error(`::error::${msg}`);
      process.exit(1);
    });
}
