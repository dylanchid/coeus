// Intentionally no server-only import: temporary SQLite tests import this module in Node.
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { diagnosticFingerprint } from "./health.ts";
import type { Proposal, ProposalInput, ProposalStatus, ResultInput, RunInput, StoredResult, StoredTelemetry, TelemetryInput, VerificationReader, VerificationRun } from "./storeTypes.ts";

type Row = Record<string, string | number | null>;
const schema = `
CREATE TABLE IF NOT EXISTS verification_runs (
 id TEXT PRIMARY KEY, source TEXT NOT NULL CHECK(source IN ('playwright-e2e','crawler','unit-ui','smoke')),
 git_sha TEXT NOT NULL, git_dirty INTEGER NOT NULL CHECK(git_dirty IN (0,1)),
 viewports_json TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, summary_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS feature_results (
 id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES verification_runs(id),
 target_type TEXT NOT NULL CHECK(target_type IN ('feature','screen_state','workflow_step')), target_id TEXT NOT NULL,
 viewport TEXT NOT NULL CHECK(viewport IN ('desktop','mobile','all')),
 status TEXT NOT NULL CHECK(status IN ('verified','degraded','broken','skipped')),
 duration_ms REAL NOT NULL CHECK(duration_ms >= 0), assertion_summary TEXT NOT NULL, snapshot_path TEXT, trace_path TEXT,
 UNIQUE(run_id,target_type,target_id,viewport)
);
CREATE TABLE IF NOT EXISTS telemetry_events (
 id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES verification_runs(id), target_id TEXT NOT NULL,
 viewport TEXT NOT NULL CHECK(viewport IN ('desktop','mobile','all')), route TEXT,
 kind TEXT NOT NULL CHECK(kind IN ('pageerror','console_error','http_4xx','http_5xx','request_failed','layout_overflow','a11y_target_size','a11y_unnamed_control','unmapped_route')),
 message TEXT NOT NULL, selector TEXT, url TEXT, status_code INTEGER, stack TEXT, fingerprint TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS beads_proposals (
 id INTEGER PRIMARY KEY, target_id TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','dismissed')),
 proposed_title TEXT NOT NULL, proposed_type TEXT NOT NULL CHECK(proposed_type IN ('bug','task')),
 proposed_priority INTEGER NOT NULL CHECK(proposed_priority BETWEEN 0 AND 4), diagnostics_md TEXT NOT NULL,
 created_bead_id TEXT, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, occurrences INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS results_target ON feature_results(target_id,viewport,run_id);
CREATE INDEX IF NOT EXISTS telemetry_run ON telemetry_events(run_id,target_id);
CREATE INDEX IF NOT EXISTS proposals_status ON beads_proposals(status,last_seen_at);
`;
function runFromRow(row: Row): VerificationRun {
  return { id: String(row.id), source: row.source as VerificationRun['source'], gitSha: String(row.git_sha), gitDirty: !!row.git_dirty,
    viewports: JSON.parse(String(row.viewports_json)), startedAt: String(row.started_at), finishedAt: row.finished_at as string | null,
    summary: JSON.parse(String(row.summary_json)) };
}
function proposalFromRow(row: Row): Proposal {
  return { id: Number(row.id), targetId: String(row.target_id), fingerprint: String(row.fingerprint), status: row.status as ProposalStatus,
    proposedTitle: String(row.proposed_title), proposedType: row.proposed_type as Proposal['proposedType'], proposedPriority: Number(row.proposed_priority),
    diagnosticsMd: String(row.diagnostics_md), createdBeadId: row.created_bead_id as string | null,
    firstSeenAt: String(row.first_seen_at), lastSeenAt: String(row.last_seen_at), occurrences: Number(row.occurrences) };
}
function limitValue(limit = 50): number {
  return Number.isFinite(limit) ? Math.min(500, Math.max(1, Math.trunc(limit))) : 50;
}
export class SqliteVerificationStore implements VerificationReader {
  private db: DatabaseSync;
  constructor(filename = ".verification/history.sqlite") {
    if (filename !== ":memory:") mkdirSync(dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
      const version = Number(this.db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
      if (version > 1) throw new Error(`Unsupported verification database version: ${version}`);
      this.transaction(() => { this.db.exec(schema); this.db.exec("PRAGMA user_version=1"); });
    } catch (error) { this.db.close(); throw error; }
  }
  close(): void { this.db.close(); }
  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try { const value = work(); this.db.exec("COMMIT"); return value; }
    catch (error) { this.db.exec("ROLLBACK"); throw error; }
  }
  startRun(input: RunInput): string {
    const id = randomUUID();
    this.db.prepare("INSERT INTO verification_runs (id,source,git_sha,git_dirty,viewports_json,started_at) VALUES (?,?,?,?,?,?)")
      .run(id, input.source, input.gitSha, Number(input.gitDirty), JSON.stringify(input.viewports), new Date().toISOString());
    return id;
  }
  finishRun(runId: string): void {
    this.transaction(() => {
      const summary: Record<string, number> = {};
      for (const row of this.db.prepare("SELECT status,COUNT(*) AS count FROM feature_results WHERE run_id=? GROUP BY status").all(runId)) summary[String(row.status)] = Number(row.count);
      const updated = this.db.prepare("UPDATE verification_runs SET finished_at=?,summary_json=? WHERE id=? AND finished_at IS NULL")
        .run(new Date().toISOString(), JSON.stringify(summary), runId);
      if (!updated.changes) throw new Error("Run missing or already finished");
    });
  }
  private assertOpenRun(runId: string): void {
    if (!this.db.prepare("SELECT id FROM verification_runs WHERE id=? AND finished_at IS NULL").get(runId)) throw new Error("Run missing or already finished");
  }
  recordResult(runId: string, input: ResultInput): void {
    this.transaction(() => {
      this.assertOpenRun(runId);
      this.db.prepare(`INSERT INTO feature_results (run_id,target_type,target_id,viewport,status,duration_ms,assertion_summary,snapshot_path,trace_path)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(run_id,target_type,target_id,viewport) DO UPDATE SET
        status=excluded.status,duration_ms=excluded.duration_ms,assertion_summary=excluded.assertion_summary,snapshot_path=excluded.snapshot_path,trace_path=excluded.trace_path`)
        .run(runId,input.targetType,input.targetId,input.viewport,input.status,input.durationMs,input.assertionSummary,input.snapshotPath ?? null,input.tracePath ?? null);
    });
  }
  recordTelemetry(runId: string, input: TelemetryInput): string {
    const fingerprint = diagnosticFingerprint(input.targetId, input);
    this.transaction(() => {
      this.assertOpenRun(runId);
      this.db.prepare(`INSERT INTO telemetry_events (run_id,target_id,viewport,route,kind,message,selector,url,status_code,stack,fingerprint)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(runId,input.targetId,input.viewport,input.route ?? null,input.kind,input.message,input.selector ?? null,input.url ?? null,input.statusCode ?? null,input.stack ?? null,fingerprint);
    });
    return fingerprint;
  }
  stageProposal(input: ProposalInput): Proposal {
    const now = new Date().toISOString();
    this.db.prepare(`INSERT INTO beads_proposals (target_id,fingerprint,proposed_title,proposed_type,proposed_priority,diagnostics_md,first_seen_at,last_seen_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(fingerprint) DO UPDATE SET last_seen_at=excluded.last_seen_at,occurrences=beads_proposals.occurrences+1,
      diagnostics_md=CASE WHEN beads_proposals.status='pending' THEN excluded.diagnostics_md ELSE beads_proposals.diagnostics_md END`)
      .run(input.targetId,input.fingerprint,input.proposedTitle,input.proposedType,input.proposedPriority,input.diagnosticsMd,now,now);
    return proposalFromRow(this.db.prepare("SELECT * FROM beads_proposals WHERE fingerprint=?").get(input.fingerprint)!);
  }
  runs(limit = 50): VerificationRun[] {
    return this.db.prepare("SELECT * FROM verification_runs ORDER BY started_at DESC,rowid DESC LIMIT ?").all(limitValue(limit)).map(runFromRow);
  }
  run(id: string): VerificationRun | null {
    const row = this.db.prepare("SELECT * FROM verification_runs WHERE id=?").get(id);
    return row ? runFromRow(row) : null;
  }
  results(runId: string): StoredResult[] {
    return this.db.prepare("SELECT * FROM feature_results WHERE run_id=? ORDER BY id").all(runId).map((r) => ({
      id: Number(r.id), runId: String(r.run_id), targetType: r.target_type as StoredResult['targetType'], targetId: String(r.target_id),
      viewport: r.viewport as StoredResult['viewport'], status: r.status as StoredResult['status'], durationMs: Number(r.duration_ms), assertionSummary: String(r.assertion_summary),
      snapshotPath: r.snapshot_path === null ? undefined : String(r.snapshot_path), tracePath: r.trace_path === null ? undefined : String(r.trace_path),
    }));
  }
  telemetry(runId: string): StoredTelemetry[] {
    return this.db.prepare("SELECT * FROM telemetry_events WHERE run_id=? ORDER BY id").all(runId).map((r) => ({
      id: Number(r.id),runId: String(r.run_id),targetId: String(r.target_id),viewport: r.viewport as StoredTelemetry['viewport'],kind: r.kind as StoredTelemetry['kind'],message: String(r.message),fingerprint: String(r.fingerprint),
      route: r.route === null ? undefined : String(r.route),selector: r.selector === null ? undefined : String(r.selector),url: r.url === null ? undefined : String(r.url),statusCode: r.status_code === null ? undefined : Number(r.status_code),stack: r.stack === null ? undefined : String(r.stack),
    }));
  }
  proposals(status?: ProposalStatus): Proposal[] {
    return (status ? this.db.prepare("SELECT * FROM beads_proposals WHERE status=? ORDER BY id DESC").all(status)
      : this.db.prepare("SELECT * FROM beads_proposals ORDER BY id DESC").all()).map(proposalFromRow);
  }
  proposal(id: number): Proposal | null {
    const row = this.db.prepare("SELECT * FROM beads_proposals WHERE id=?").get(id);
    return row ? proposalFromRow(row) : null;
  }
  dismissProposal(id: number): boolean {
    return !!this.db.prepare("UPDATE beads_proposals SET status='dismissed' WHERE id=? AND status='pending'").run(id).changes;
  }
  dismissProposals(ids: number[]): number {
    const unique = [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0))];
    if (!unique.length) return 0;
    return this.transaction(() => {
      const statement = this.db.prepare("UPDATE beads_proposals SET status='dismissed' WHERE id=? AND status='pending'");
      let count = 0;
      for (const id of unique) count += Number(statement.run(id).changes);
      return count;
    });
  }
  approveWithCreation(id: number, create: (proposal: Proposal) => string): Proposal {
    return this.transaction(() => {
      const proposal = this.proposal(id);
      if (!proposal || proposal.status !== 'pending') throw new Error('Proposal missing or already resolved');
      const beadId = create(proposal);
      if (!this.approveProposal(id, beadId)) throw new Error('Proposal already resolved');
      return this.proposal(id)!;
    });
  }
  approveProposal(id: number, beadId: string): boolean {
    if (!/^bareaga_web-[a-z0-9]+(?:\.[a-z0-9]+)*$/i.test(beadId)) throw new Error("Invalid Beads issue id");
    return !!this.db.prepare("UPDATE beads_proposals SET status='approved',created_bead_id=? WHERE id=? AND status='pending'").run(beadId,id).changes;
  }
}
