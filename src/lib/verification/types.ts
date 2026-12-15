/** Shared product taxonomy. This module has no runtime or framework dependencies. */
export type Lifecycle = "live" | "in_progress" | "proposed" | "frozen";
export type ScopePolicy = "keep" | "fold" | "frozen";
export type Viewport = "desktop" | "mobile";
export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 375, height: 812 },
} as const;
export interface FigmaRef {
  fileKey?: string;
  nodeId?: string;
  url?: string;
  lastSyncedSha?: string;
}
export interface RegistryEntry {
  id: string;
  title: string;
  lifecycle: Lifecycle;
  scopePolicy: ScopePolicy;
  owningFiles: string[];
  beadsIds: string[];
  figma?: FigmaRef;
}
export type AuthMode = "anonymous" | "authenticated" | "either";
export interface ScreenState extends RegistryEntry {
  authMode: AuthMode;
  /** Named setup recipe; the crawler must skip recipes it cannot reproduce. */
  setup: string;
}
export interface Screen extends RegistryEntry {
  surface: string;
  kind: "page" | "overlay" | "redirect";
  routes: string[];
  authMode: AuthMode;
  states: ScreenState[];
}
export interface WorkflowStep extends RegistryEntry {
  screenId: string;
  stateId: string;
  action: string;
  assertions: string[];
}
export interface Workflow extends RegistryEntry {
  screenIds: string[];
  viewports: Viewport[];
  execution: "flagship" | "cataloged";
  steps: WorkflowStep[];
  references: string[];
}
export interface Feature extends RegistryEntry {
  surface: string;
  screenIds: string[];
  workflowIds: string[];
  acceptanceCriteria: string[];
  e2eSpecs: string[];
  unitTests: string[];
  references: string[];
}
export interface Primitive extends RegistryEntry {
  semanticTokens: string[];
  responsiveContracts: string[];
  accessibilityContracts: string[];
}
export interface Registry {
  version: 1;
  screens: Screen[];
  workflows: Workflow[];
  features: Feature[];
  primitives: Primitive[];
}
export type ResultStatus = "verified" | "degraded" | "broken" | "skipped";
export type TelemetryKind = "pageerror" | "console_error" | "http_4xx" | "http_5xx" |
  "request_failed" | "layout_overflow" | "a11y_target_size" | "a11y_unnamed_control" | "unmapped_route";
export interface Diagnostic {
  kind: TelemetryKind;
  message: string;
  selector?: string;
}
export interface VerificationEvidence {
  status: ResultStatus;
  viewport: Viewport | "all";
  diagnostics: Diagnostic[];
}
/** Caller resolves git diffs, including dirty paths, without coupling the core to git. */
export interface DriftInput {
  baselineSha?: string;
  changedFiles: readonly string[];
}
