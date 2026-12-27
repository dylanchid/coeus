# Executable Product Inventory, Workflow & Feature Verification System

An end-to-end product inventory and browser-backed verification database for Coeus—structured so the **running site and verification database share one taxonomy with your Figma workspace** (`Screens & States`, `Workflows`, and `Features / Design-System Primitives`), backed by Node 24's built-in `node:sqlite`, dual-viewport Playwright crawling (`1440×900` Desktop + `375×812` Mobile), a dev-only Next.js dashboard (`/dev/features`), and a staged Beads (`bd`) proposal queue.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Git["Git-Tracked Product Map"]
    Reg["features/registry.json<br/>Screens · Workflows · Features · Figma refs"]
  end

  subgraph Runners["Verification & Snapshot Producers"]
    PW["Playwright E2E Suite<br/>(fixture + custom reporter)"]
    Crawl["Dual-Viewport Crawler<br/>1440x900 Desktop + 375x812 Mobile"]
    DS["Design-System & A11y Probes<br/>(overflow, 44px targets, names)"]
  end

  subgraph LocalStore["Local Verification Store (.verification/)"]
    DB["history.sqlite<br/>runs · results · telemetry · proposals"]
    Snaps["snapshots/ + manifest.json<br/>Canonical state & workflow PNGs"]
  end

  subgraph Surfaces["Developer & Design Surfaces"]
    Dash["Next.js Dev Route (/dev/features)<br/>Matrix · Screen Grid · Workflow Strip"]
    CLI["CLI Summary & Proposals<br/>npm run features:*"]
    Beads["Beads (bd create)<br/>Explicit approve only"]
    Figma["Figma Workspace (on-demand MCP)<br/>Screen Inventory · Workflows · Tokens"]
  end

  Reg --> PW
  Reg --> Crawl
  Crawl --> DS
  PW --> DB
  Crawl --> DB
  Crawl --> Snaps
  DS --> DB
  Reg --> Dash
  DB --> Dash
  Snaps --> Dash
  Reg --> CLI
  DB --> CLI
  Snaps -. "MCP upload / frame sync" .-> Figma
  Reg -. "figma.nodeId + git SHA drift" .-> Figma
  Dash -- "Approve proposal" --> Beads
  CLI -- "features:approve" --> Beads
```

> [!IMPORTANT]
> **Next.js App Router, Coeus Layer Rules & Offline Decoupling**
> - In Next.js 16 App Router, `_dev` is a non-routable private folder, so the dashboard mounts at **`/dev/features`** ([src/app/dev/features/page.tsx](file:///Users/dylanchidambaram/Coeus/src/app/dev/features/page.tsx)) with dev API routes under **`/api/dev/features/*`** (including snapshot streaming from `.verification/snapshots/` so captures never bloat `public/`). Every dev page/route hard-gates on `NODE_ENV !== "production" && VERCEL_ENV !== "production"` (`notFound()` / `404`, matching [devAuth.server.ts](file:///Users/dylanchidambaram/Coeus/src/lib/devAuth.server.ts)), and `/dev/` is added to `disallow` in [robots.ts](file:///Users/dylanchidambaram/Coeus/src/app/robots.ts).
> - All new library modules live in **`src/lib/verification/`**, strictly obeying [lib-architecture.md](file:///Users/dylanchidambaram/Coeus/docs/lib-architecture.md) and [eslint.config.mjs](file:///Users/dylanchidambaram/Coeus/eslint.config.mjs).
> - **Zero runtime Figma coupling:** Crawls and tests never call the Figma API. Instead, `registry.json` stores `figma` frame metadata and `.verification/snapshots/manifest.json` outputs deterministic Desktop/Mobile PNGs ready for Gemini's Figma MCP tools on demand.

---

## 1. Unified Three-Part Registry & v1 Auto-Seed (`features/registry.json`)

The registry mirrors your Figma workspace structure and uses the exact same lifecycle vocabulary across every entry:
- **`lifecycle`**: `"live" | "in_progress" | "proposed" | "frozen"` (aligned with Keep / Fold / Freeze in [HANDOFF.md](file:///Users/dylanchidambaram/Coeus/HANDOFF.md))
- **`scopePolicy`**: `"keep" | "fold" | "frozen"`
- **`figma`** *(optional on every screen, state, workflow, feature, and primitive)*: `{ fileKey?: string, nodeId?: string, url?: string, lastSyncedSha?: string }` — enables automatic **"Figma frame stale"** badges whenever `owningFiles` change in git after `lastSyncedSha`.

### Part A · `screens[]` (Full Product Screen Inventory + State Variants)
Auto-seeded across every Coeus product surface (`/` Reader, `/sources`, `/archive`, `/discover`, `/c`, `/c/[slug]`, `/u/[handle]`, `/signin`, `/welcome`, `/about`, `/source-preview-opt-out`, plus Global Shell/Settings/Command Palette/ShareSheet overlays and frozen routes `/notifications`, `/messages`, `/plus`):
- Each screen defines its **`states[]`** (e.g., `first-visit-empty`, `populated-grid`, `ranked-with-reasons`, `source-inline-error`, `filter-active`, `signed-out`, `signed-in-owner`), `authMode`, `routes`, `owningFiles`, `beadsIds`, and `figma` ref.

### Part B · `workflows[]` (End-to-End Journeys Across Screens)
- **Built in full executable depth for v1:**
  - `workflow.first-visit-to-archive` (**First visit → choose sources or skip → read → save → find item in Archive**), executed end-to-end at both **Desktop (`1440×900`)** and **Mobile (`375×812`)**, recording per-step screenshots, empty/populated state transitions, assertions, and runtime telemetry.
- **Cataloged & mapped from [user-flow-research-and-test-plan.md](file:///Users/dylanchidambaram/Coeus/docs/ux/user-flow-research-and-test-plan.md):**
  - `workflow.source-setup-and-opml` (F2/F3/F4 + OPML import/export)
  - `workflow.archive-organize-export-recover` (F6 notes, collections, Markdown/CSV export, sync recovery)
  - `workflow.collection-publish-and-follow` (create collection → batch add pieces → publish `/c/[slug]` + RSS → follow into Reader)
  - `workflow.optional-account-signin` (F8 local-first use → sign in → sync boundary)

### Part C · `features[]` & `primitives[]` (Functional Capabilities + Design-System Inventory)
- **`features[]` (~35–45 entries):** Every functional capability across `reader`, `sources`, `archive`, `collections`, `profiles`, `discover`, `destinations`, `auth`, `observability`, and `social-frozen`, mapped to `screenIds`, `workflowIds`, `owningFiles`, `acceptanceCriteria` (from [PRD.md](file:///Users/dylanchidambaram/Coeus/docs/PRD.md) and [requirements-traceability.md](file:///Users/dylanchidambaram/Coeus/docs/ux/requirements-traceability.md)), `e2eSpecs`, and `unitTests`.
- **`primitives[]`:** Tracks the reusable UI building blocks from [design-system.md](file:///Users/dylanchidambaram/Coeus/docs/design-system.md) (`Button`, `Dialog`, `SiteHeader`, `StoryFeed` row, `AddSourceForm` / source controls, `SettingsMenu` tabs/filters, empty states) with their semantic token dependencies, responsive/a11y contracts, owning files in `src/components/`, and optional `figma` component/Code Connect refs.

---

## 2. Historical SQLite Database (`node:sqlite`)

Stored at `.verification/history.sqlite` (gitignored alongside `.verification/snapshots/` and `.verification/artifacts/`) via `src/lib/verification/verificationStore.server.ts`:

| Table | Purpose |
|---|---|
| `verification_runs` | `id`, `source` (`playwright-e2e`, `crawler`, `unit-ui`, `smoke`), `git_sha`, `git_dirty`, `viewports_json`, `started_at`, `finished_at`, `summary_json` |
| `feature_results` | `id`, `run_id`, `target_type` (`feature`, `screen_state`, `workflow_step`), `target_id`, `viewport` (`desktop`, `mobile`, `all`), `status` (`verified`, `degraded`, `broken`, `skipped`), `duration_ms`, `assertion_summary`, `snapshot_path`, `trace_path` |
| `telemetry_events` | `id`, `run_id`, `target_id`, `viewport`, `route`, `kind` (`pageerror`, `console_error`, `http_4xx`, `http_5xx`, `request_failed`, `layout_overflow`, `a11y_target_size`, `a11y_unnamed_control`, `unmapped_route`), `message`, `selector`, `url`, `status_code`, `stack`, `fingerprint` |
| `beads_proposals` | `id`, `target_id`, `fingerprint`, `status` (`pending`, `approved`, `dismissed`), `proposed_title`, `proposed_type` (`bug` / `task`), `proposed_priority`, `diagnostics_md`, `created_bead_id`, `first_seen_at`, `last_seen_at`, `occurrences` |

**Derived Health & Drift Badges:**
- **Verified (Green):** Assertions pass + zero unexpected runtime, network, or layout-overflow errors across tested viewports.
- **Degraded (Amber):** Assertions pass, *or* previously verified, **but** emitted console/network/design-system warnings (e.g. `<44px` tap target or `375px` overflow) or `owningFiles` changed since last verified SHA (**Code Stale**).
- **Figma Drift Badge:** Separate design indicator shown whenever `figma.lastSyncedSha` exists and `owningFiles` have commits after that SHA.
- **Broken (Red):** Assertion/step failed, uncaught `pageerror`, or `5xx` response.
- **Untested (Gray):** `live` / `in_progress` item with zero recorded verification runs.

---

## 3. Dual-Viewport Crawler, Design-System Probes & Playwright Telemetry

### A. Dual-Viewport Screen & Workflow Crawler (`scripts/features-crawl.mts`)
Invoked via `npm run features:crawl` (supports `--viewport=all|desktop|mobile` and `--only=workflows|screens`):
1. **Canonical Viewports** (anchored to [design-system.md](file:///Users/dylanchidambaram/Coeus/docs/design-system.md#L88-L94)):
   - **Desktop:** `1440 × 900`
   - **Mobile:** `375 × 812`
2. **Screen Inventory Pass (Anonymous + Authenticated `/api/test/session`):**
   - Visits every active `live` / `in_progress` screen state across Desktop and Mobile, saves canonical screenshots to `.verification/snapshots/screens/<screen-id>/<state-id>-<viewport>.png`, discovers `<a href>` links to flag any **unmapped routes**, and purges test accounts via `DELETE /api/test/session?purge=1` on exit.
3. **In-Depth Flagship Workflow Pass (`workflow.first-visit-to-archive`):**
   - Runs a clean browser context on **Desktop (`1440×900`)** and **Mobile (`375×812`)** through every step:
     1. `step-1-first-visit`: Clean storage arrival on `/` (or `/sources`), inspecting initial state & navigation affordances
     2. `step-2-sources-choice`: Choosing/toggling sources in `/sources` (or skipping directly with defaults)
     3. `step-3-read-session`: Reading loaded stories on `/` (verifying view switch + story row landmarks)
     4. `step-4-save-story`: Saving an article to Archive and verifying visible confirmation state
     5. `step-5-verify-in-archive`: Navigating to `/archive`, locating the saved piece, and verifying empty → populated transition
   - Writes ordered step captures to `.verification/snapshots/workflows/first-visit-to-archive/<step>-<viewport>.png` and updates `.verification/snapshots/manifest.json` (giving Figma MCP workflows a ready-made index of frames, dimensions, states, and file paths).

### B. Built-In Design-System Geometry & Accessibility Probes (`src/lib/verification/domProbes.ts`)
Executed automatically on every crawled screen state and workflow step at both `1440px` and `375px`:
- **Horizontal Overflow Probe (`layout_overflow`):** Checks `document.documentElement.scrollWidth > window.innerWidth` (catches mobile `375px` clipping/overflow required by [design-system.md](file:///Users/dylanchidambaram/Coeus/docs/design-system.md#L94)).
- **Touch/Hit Target Probe (`a11y_target_size`):** Audits visible primary interactive controls (`button`, `[role="button"]`, `[role="tab"]`, `input`, header/toolbar icon links) against the `44×44px` (`--target-min`) contract, reporting specific selectors/dimensions when undersized.
- **Accessible Name Probe (`a11y_unnamed_control`):** Flags visible interactive buttons, icon controls, and inputs lacking an accessible label (`aria-label`, `aria-labelledby`, `<label>`, or visible text), directly enforcing [screen-specifications.md](file:///Users/dylanchidambaram/Coeus/docs/ux/screen-specifications.md#L9).

### C. Passive Playwright E2E Suite Integration (`e2e/support/fixtures.ts` & `verificationReporter.ts`)
- Extends [e2e/support/fixtures.ts](file:///Users/dylanchidambaram/Coeus/e2e/support/fixtures.ts) and [playwright.config.ts](file:///Users/dylanchidambaram/Coeus/playwright.config.ts) so every `npm run test:e2e` run passively captures `pageerror`, `console.error`, `requestfailed`, and unexpected `4xx`/`5xx` responses and records feature results into `.verification/history.sqlite`.

---

## 4. Staged Beads (`bd`) Proposal Engine (Zero Spam)

- Failures or design-system/runtime degradations on non-frozen entries compute a stable `fingerprint` (`target_id + kind + normalized message/selector`) and upsert into `beads_proposals` in `pending` status—**bumping `occurrences` instead of creating duplicate rows and never auto-running `bd create`**.
- Acting on a proposal (from `/dev/features` or `npm run features:proposals`):
  - **Approve:** Runs `bd create` with pre-formatted title, route/viewport, commit SHA, owning files, Figma frame link (if present), and captured console/network/a11y diagnostics, saving the new `bareaga_web-*` ID back to SQLite.
  - **Dismiss:** Suppresses expected/WIP noise for that fingerprint.

---

## 5. Dev-Only Next.js Dashboard (`/dev/features`) & CLI

### Visual Dashboard (`src/app/dev/features/page.tsx`)
Built with Coeus's semantic tokens in [base.css](file:///Users/dylanchidambaram/Coeus/src/styles/base.css) with four switchable tabs:
1. **Workflows Strip:** Step-by-step horizontal/vertical storyboard of `First visit → Sources/Skip → Read → Save → Archive` (and future workflows) with a **Desktop `1440px` / Mobile `375px` / Side-by-Side** toggle, per-step pass/degraded badge, telemetry inspector, Figma link, and Beads link.
2. **Screen Inventory:** Every product screen grouped by surface, filterable by `live | in_progress | proposed | frozen`, showing live Desktop & Mobile state thumbnails, design-system a11y/overflow warnings, Figma drift badge, and owning files.
3. **Feature & Primitive Matrix:** Filterable table of all functional features and design-system primitives, showing verification source (`E2E`, `Crawler`, `Unit/UI`), historical pass/fail sparkline, git staleness, and full error logs/stacks.
4. **Staged Beads Queue:** Deduplicated list of pending bug/a11y proposals with one-click **Approve → Create Bead** and **Dismiss**, plus a **Run Crawl** trigger for local dev.

### CLI Commands ([package.json](file:///Users/dylanchidambaram/Coeus/package.json))
- `npm run features:status` — terminal health summary across Workflows, Screens, and Features + coverage/staleness/Figma-drift counts
- `npm run features:crawl` — runs the dual-viewport Playwright screen + workflow crawler and updates `.verification/history.sqlite` + `.verification/snapshots/manifest.json`
- `npm run features:proposals` — lists staged `bd` proposals (`--approve <id>` / `--dismiss <id>`)
- `npm run features:audit-routes` — diffs `src/app` routes against `features/registry.json` to catch unmapped surfaces

---

## Implementation Sequence

1. **Domain Core & Auto-Seeded v1 Registry:** Build `src/lib/verification/` types, health/staleness/Figma-drift/fingerprint pure logic (+ unit tests `src/lib/verification/*.test.mjs`), and auto-seed `features/registry.json` with all Coeus screens, states, primitives, features, and the flagship `first-visit-to-archive` workflow.
2. **SQLite Store & API Layer:** Build `verificationStore.server.ts` (`node:sqlite`) and `verificationApi.ts` (+ unit tests against temp SQLite), and add `.verification/` to [.gitignore](file:///Users/dylanchidambaram/Coeus/.gitignore).
3. **Playwright Telemetry, DOM Probes & Dual-Viewport Crawler:** Wire `domProbes.ts`, passive E2E telemetry (`e2e/support/fixtures.ts` + `verificationReporter.ts`), and `scripts/features-crawl.mts` (Desktop `1440×900` + Mobile `375×812` screen inventory + 5-step flagship workflow + snapshot `manifest.json` + `/api/test/session?purge=1` cleanup).
4. **CLI & Staged Beads Bridge:** Build `scripts/features-cli.mts` (`status`, `proposals`, `approve`, `dismiss`, `audit-routes`) and wire `package.json` scripts.
5. **Dev-Only `/dev/features` Dashboard:** Build `src/app/dev/features/page.tsx`, interactive client views (Workflows Strip, Screen Inventory, Feature Matrix, Staged Beads Queue), `/api/dev/features/*` endpoints (including snapshot serving), production `404` guards, and `/dev/` `robots.ts` disallow.
6. **End-to-End Verification:** Run `npm test`, `tsc --noEmit`, `npm run lint`, execute `npm run features:crawl` to generate real Desktop + Mobile snapshots and SQLite history, and verify `/dev/features` and CLI output.
