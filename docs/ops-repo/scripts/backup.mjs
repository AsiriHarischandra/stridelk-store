// Encrypted production backup. The readable dump never touches disk:
// pg_dump (read-only role) is piped straight into gpg --encrypt (public key only).
//
// Env: BACKUP_DATABASE_URL (read-only DIRECT production URL), BACKUP_GPG_PUBLIC_KEY (armored public key),
//      PG_BIN, PG_CLIENT_MAJOR, BACKUP_OUTPUT_DIR (default backup-out), GITHUB_RUN_ID, GITHUB_STEP_SUMMARY.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fail, parseDirectNeonUrl, pgBin, pgEnvFromUrl, runMain } from "./pg-env-from-url.mjs";
import { loadProductionTarget } from "./neon-target.mjs";

function psql(env, sql) {
  const r = spawnSync(pgBin("psql"), ["-X", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-c", sql], { env, encoding: "utf8" });
  if (r.error || r.status !== 0) fail(`psql failed: ${String(r.stderr ?? r.error?.message ?? "").trim().split("\n")[0]}`);
  return String(r.stdout ?? "").trim();
}

function exitCode(child) {
  return new Promise((res) => child.on("close", (code) => res(code ?? 1)));
}

function firstLine(chunks) {
  return Buffer.concat(chunks).toString("utf8").trim().split("\n")[0] ?? "";
}

async function sha256File(file) {
  const hash = createHash("sha256");
  await new Promise((res, rej) => createReadStream(file).on("data", (d) => hash.update(d)).on("end", res).on("error", rej));
  return hash.digest("hex");
}

runMain(async () => {
  process.umask(0o077);
  const parsed = parseDirectNeonUrl("BACKUP_DATABASE_URL", process.env.BACKUP_DATABASE_URL);
  loadProductionTarget(parsed.endpointId, parsed.database); // only the approved production database
  const env = { ...process.env, ...pgEnvFromUrl(parsed) };

  const key = process.env.BACKUP_GPG_PUBLIC_KEY ?? "";
  if (!key.includes("BEGIN PGP PUBLIC KEY BLOCK")) fail("BACKUP_GPG_PUBLIC_KEY is missing or is not an armored public key.");
  if (key.includes("PRIVATE KEY")) fail("BACKUP_GPG_PUBLIC_KEY contains a private key. Store only the public key in GitHub.");

  // Server/client version match (pg_dump must not be older than the server)
  const serverMajor = Math.floor(Number(psql(env, "SHOW server_version_num")) / 10000);
  if (String(serverMajor) !== String(process.env.PG_CLIENT_MAJOR)) {
    fail(`Server major version ${serverMajor} does not match PG_CLIENT_MAJOR ${process.env.PG_CLIENT_MAJOR}.`);
  }

  // Row counts (not sensitive) for verifying a later restore
  const tables = psql(env, "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")
    .split("\n")
    .filter(Boolean);
  const counts = [];
  for (const t of tables) {
    if (!/^[A-Za-z0-9_]+$/.test(t)) fail(`Unexpected table name: ${t}`);
    counts.push([t, psql(env, `SELECT count(*) FROM public."${t}"`)]);
  }

  // Isolated GnuPG home with only the public key
  const home = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "gnupg-"));
  try {
    const imp = spawnSync("gpg", ["--homedir", home, "--batch", "--import"], { input: key, encoding: "utf8" });
    if (imp.status !== 0) fail("Importing the backup public key failed.");
    const list = spawnSync("gpg", ["--homedir", home, "--batch", "--with-colons", "--list-keys"], { encoding: "utf8" });
    const fprs = String(list.stdout ?? "").split("\n").filter((l) => l.startsWith("fpr:")).map((l) => l.split(":")[9]);
    const pubs = String(list.stdout ?? "").split("\n").filter((l) => l.startsWith("pub:")).length;
    if (pubs !== 1 || !fprs[0]) fail("BACKUP_GPG_PUBLIC_KEY must contain exactly one public key.");

    const outDir = resolve(process.env.BACKUP_OUTPUT_DIR ?? "backup-out");
    mkdirSync(outDir, { recursive: true });
    const file = join(outDir, `stridelk-prod-${process.env.GITHUB_RUN_ID ?? "local"}.dump.gpg`);

    const dump = spawn(pgBin("pg_dump"), ["--format=custom", "--no-owner", "--no-acl"], { env, stdio: ["ignore", "pipe", "pipe"] });
    const gpg = spawn(
      "gpg",
      ["--homedir", home, "--batch", "--yes", "--trust-model", "always", "--encrypt", "--recipient", fprs[0], "--output", file],
      { stdio: ["pipe", "ignore", "pipe"] },
    );
    const dumpErr = [];
    const gpgErr = [];
    dump.stderr.on("data", (d) => dumpErr.length < 20 && dumpErr.push(d));
    gpg.stderr.on("data", (d) => gpgErr.length < 20 && gpgErr.push(d));
    dump.stdout.pipe(gpg.stdin);
    const [dumpCode, gpgCode] = await Promise.all([exitCode(dump), exitCode(gpg)]);
    if (dumpCode !== 0) fail(`pg_dump failed (exit ${dumpCode}): ${firstLine(dumpErr)}`);
    if (gpgCode !== 0) fail(`gpg encryption failed (exit ${gpgCode}): ${firstLine(gpgErr)}`);

    const size = statSync(file).size;
    if (size === 0) fail("The encrypted backup is empty.");
    const hash = await sha256File(file);
    writeFileSync(`${file}.sha256`, `${hash}  ${basename(file)}\n`);

    const lines = [
      "### Encrypted production backup",
      "",
      `- file: \`${basename(file)}\``,
      `- size: ${size} bytes`,
      `- sha256: \`${hash}\``,
      `- PostgreSQL server major: ${serverMajor}`,
      "",
      "| table | rows |",
      "|---|---|",
      ...counts.map(([t, n]) => `| ${t} | ${n} |`),
      "",
    ];
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
    console.log(`Encrypted backup written: ${basename(file)} (${size} bytes, sha256 ${hash})`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
