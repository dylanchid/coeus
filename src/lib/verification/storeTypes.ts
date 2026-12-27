import type { Diagnostic, ResultStatus, TelemetryKind, Viewport } from "./types.ts";
export type RunSource = "playwright-e2e" | "crawler" | "unit-ui" | "smoke";
export type TargetType = "feature" | "screen_state" | "workflow_step";
export type EvidenceViewport = Viewport | "all";
export interface RunInput {
  source: RunSource;
  gitSha: string;
  gitDirty: boolean;
  viewports: EvidenceViewport[];
}
export interface VerificationRun extends RunInput {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  summary: Record<string, number>;
}
export interface ResultInput {
  targetType: TargetType;
  targetId: string;
  viewport: EvidenceViewport;
  status: ResultStatus;
  durationMs: number;
  assertionSummary: string;
  snapshotPath?: string;
  tracePath?: string;
}
export interface StoredResult extends ResultInput { id: number; runId: string }
export interface TelemetryInput extends Diagnostic {
  targetId: string;
  viewport: EvidenceViewport;
  route?: string;
  url?: string;
  statusCode?: number;
  stack?: string;
  kind: TelemetryKind;
}
export interface StoredTelemetry extends TelemetryInput { id: number; runId: string; fingerprint: string }
export type ProposalStatus = "pending" | "approved" | "dismissed";
export interface ProposalInput {
  targetId: string;
  fingerprint: string;
  proposedTitle: string;
  proposedType: "bug" | "task";
  proposedPriority: number;
  diagnosticsMd: string;
}
export interface Proposal extends ProposalInput {
  id: number;
  status: ProposalStatus;
  createdBeadId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
}
export interface VerificationReader {
  runs(limit?: number): VerificationRun[];
  run(id: string): VerificationRun | null;
  results(runId: string): StoredResult[];
  telemetry(runId: string): StoredTelemetry[];
  proposals(status?: ProposalStatus): Proposal[];
  proposal(id: number): Proposal | null;
  dismissProposal(id: number): boolean;
}
