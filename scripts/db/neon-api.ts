/**
 * Minimal, read-only Neon API client used by the database guard.
 * Only GET requests are made. Keys are never logged.
 * Note: Neon API keys are not read-only by type; prefer a personal key of a
 * user who has only Viewer permission on the project (see docs/db-runbook.md).
 */

const API_BASE = "https://console.neon.tech/api/v2";

export type NeonEndpoint = {
  id: string;
  project_id: string;
  branch_id: string;
  type: string; // "read_write" | "read_only"
};

export type NeonBranch = {
  id: string;
  project_id: string;
  name: string;
  default?: boolean;
  primary?: boolean;
  protected?: boolean;
};

export class NeonApiError extends Error {}

async function get<T>(path: string, apiKey: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    throw new NeonApiError(`Neon API unreachable (${(e as Error).name})`);
  }
  if (!res.ok) {
    throw new NeonApiError(`Neon API GET ${path} returned HTTP ${res.status}`);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new NeonApiError(`Neon API GET ${path} returned invalid JSON`);
  }
}

export async function getEndpoint(projectId: string, endpointId: string, apiKey: string): Promise<NeonEndpoint> {
  const json = await get<{ endpoint?: NeonEndpoint }>(
    `/projects/${encodeURIComponent(projectId)}/endpoints/${encodeURIComponent(endpointId)}`,
    apiKey,
  );
  const ep = json.endpoint;
  if (!ep || typeof ep.id !== "string" || typeof ep.branch_id !== "string" || typeof ep.project_id !== "string") {
    throw new NeonApiError("Neon API endpoint response has an unexpected shape");
  }
  return ep;
}

export async function getBranch(projectId: string, branchId: string, apiKey: string): Promise<NeonBranch> {
  const json = await get<{ branch?: NeonBranch }>(
    `/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}`,
    apiKey,
  );
  const br = json.branch;
  if (!br || typeof br.id !== "string" || typeof br.project_id !== "string") {
    throw new NeonApiError("Neon API branch response has an unexpected shape");
  }
  return br;
}
