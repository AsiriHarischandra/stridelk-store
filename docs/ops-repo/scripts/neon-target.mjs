// Production target checks: approved config + read-only Neon API lookups (GET only).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fail } from "./pg-env-from-url.mjs";

const CONFIG = "config/neon-branches.json";

/** Returns the approved production target for this endpoint/database, or fails. */
export function loadProductionTarget(endpointId, database) {
  const file = resolve(process.cwd(), CONFIG);
  if (!existsSync(file)) fail(`${CONFIG} not found in the ops repository.`);
  const text = readFileSync(file, "utf8");
  if (text.includes("REPLACE_WITH_")) fail(`${CONFIG} still contains placeholders.`);
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch {
    fail(`${CONFIG} is not valid JSON.`);
  }
  for (const [projectId, project] of Object.entries(cfg?.projects ?? {})) {
    for (const [branchId, branch] of Object.entries(project?.branches ?? {})) {
      if (Array.isArray(branch?.endpoints) && branch.endpoints.includes(endpointId)) {
        if (project.classification !== "production" || branch.environment !== "production") {
          fail(`Endpoint ${endpointId} is not the approved production branch.`);
        }
        if (branch.databases?.app !== database) fail(`Database "${database}" is not the approved production database.`);
        return { projectId, branchId, endpointId, database };
      }
    }
  }
  fail(`Endpoint ${endpointId} is not listed in ${CONFIG}.`);
}

async function neonGet(path, apiKey) {
  let res;
  try {
    res = await fetch(`https://console.neon.tech/api/v2${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    fail(`Neon API unreachable (${e instanceof Error ? e.name : "error"}).`);
  }
  if (!res.ok) fail(`Neon API GET ${path} returned HTTP ${res.status}.`);
  return res.json();
}

/** Confirms with Neon that the endpoint is the production ROOT branch's read-write endpoint. */
export async function verifyProductionWithNeon(target, apiKey) {
  if (!apiKey) fail("NEON_API_KEY is not set. Refusing because the target cannot be confirmed.");
  const { endpoint } = await neonGet(
    `/projects/${encodeURIComponent(target.projectId)}/endpoints/${encodeURIComponent(target.endpointId)}`,
    apiKey,
  );
  if (!endpoint || endpoint.project_id !== target.projectId || endpoint.branch_id !== target.branchId) {
    fail("Neon reports a different project or branch for this endpoint.");
  }
  if (endpoint.type !== "read_write") fail("The production endpoint is not read-write.");
  const { branch } = await neonGet(
    `/projects/${encodeURIComponent(target.projectId)}/branches/${encodeURIComponent(target.branchId)}`,
    apiKey,
  );
  if (!branch || branch.id !== target.branchId || branch.project_id !== target.projectId) fail("Neon branch lookup did not match.");
  if (branch.parent_id) fail("The production branch must be a ROOT branch (Neon instant restore only works on root branches).");
}
