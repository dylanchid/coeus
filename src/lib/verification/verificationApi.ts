import type { ProposalStatus, VerificationReader } from "./storeTypes.ts";

export interface VerificationApiDependencies {
  environment: { nodeEnv?: string; vercelEnv?: string };
  /** Lazy: production requests must never open the local database. */
  store(): VerificationReader;
}
export function verificationEnabled(environment: VerificationApiDependencies['environment']): boolean {
  return environment.nodeEnv !== "production" && environment.vercelEnv !== "production";
}
function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store, max-age=0" } });
}
function disabled(deps: VerificationApiDependencies): Response | null {
  return verificationEnabled(deps.environment) ? null : json({ error: "Not found" }, 404);
}
function boundedLimit(request: Request): number | null {
  const raw = new URL(request.url).searchParams.get("limit");
  if (raw === null) return 50;
  const limit = Number(raw);
  return Number.isSafeInteger(limit) && limit > 0 && limit <= 500 ? limit : null;
}
/** Read-only run history; does not expose local filesystem paths through errors. */
export function handleVerificationRuns(request: Request, deps: VerificationApiDependencies): Response {
  const denial = disabled(deps); if (denial) return denial;
  const limit = boundedLimit(request);
  if (limit === null) return json({ error: "limit must be an integer from 1 to 500" }, 400);
  try { return json({ runs: deps.store().runs(limit) }); }
  catch { return json({ error: "Verification history unavailable" }, 503); }
}
export function handleVerificationRun(runId: string, deps: VerificationApiDependencies): Response {
  const denial = disabled(deps); if (denial) return denial;
  if (!/^[a-f0-9-]{36}$/i.test(runId)) return json({ error: "Invalid run id" }, 400);
  try {
    const store = deps.store();
    const run = store.run(runId);
    if (!run) return json({ error: "Run not found" }, 404);
    return json({ run, results: store.results(runId), telemetry: store.telemetry(runId) });
  } catch { return json({ error: "Verification run unavailable" }, 503); }
}
export function handleVerificationProposals(request: Request, deps: VerificationApiDependencies): Response {
  const denial = disabled(deps); if (denial) return denial;
  const status = new URL(request.url).searchParams.get("status");
  if (status !== null && !["pending", "approved", "dismissed"].includes(status)) return json({ error: "Invalid proposal status" }, 400);
  try { return json({ proposals: deps.store().proposals((status ?? undefined) as ProposalStatus | undefined) }); }
  catch { return json({ error: "Verification proposals unavailable" }, 503); }
}
export function handleVerificationDismiss(request: Request, id: number, deps: VerificationApiDependencies): Response {
  const denial = disabled(deps); if (denial) return denial;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  // Browser mutations require an exact same-origin Origin; deny cross-site forms and fetches.
  if (request.headers.get("origin") !== new URL(request.url).origin) return json({ error: "Same-origin request required" }, 403);
  if (!Number.isSafeInteger(id) || id <= 0) return json({ error: "Invalid proposal id" }, 400);
  try {
    const store = deps.store();
    const proposal = store.proposal(id);
    if (!proposal) return json({ error: "Proposal not found" }, 404);
    if (proposal.status !== "pending" || !store.dismissProposal(id)) return json({ error: "Proposal already resolved" }, 409);
    return json({ proposal: store.proposal(id) });
  } catch { return json({ error: "Proposal update unavailable" }, 503); }
}
