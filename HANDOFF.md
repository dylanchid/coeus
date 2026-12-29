# Coeus handoff

**This file is the authoritative current engineering status.** When another
document (`README.md`, `docs/PRD.md`, `docs/*-plan.md`) disagrees with the
"Current status" section below about what is built, this file wins; the others
are product intent, architecture decisions, or historical plans and are labelled
as such.

## Workspace

- Path: `/Users/dylanchidambaram/Coeus` (Turbopack root is pinned here in `next.config.ts`)
- Stack: Next.js 16.5.1 App Router, React 19, TypeScript, `rss-parser`, `@dnd-kit`, `@tanstack/react-virtual`, `defuddle`/`linkedom`, and `@supabase/ssr`
- Product: standalone RSS reader inspired by brutalist.report; do not scrape it or claim affiliation
- Work tracking: Beads (`bd ready`, `bd show <id>`, `bd update <id> --claim`); issue ids are `bareaga_web-<id>` (an earlier `coeus_web-` prefix appears in some historical text)

## Current status (2026-12-27)

- **Reading, sources, ranking, archive, export** — fully real and local-first, no account required. Includes hide-seen, column collapse, keyword watches, typography controls (`measure`, `lineHeight`), Obsidian/Notion reading-list importers, Defuddle-backed source previews (cached in private Vercel Blob), and guided first-run setup.
- **Accounts + synced archive + cloud preferences** — shipped (`bareaga_web-6j1`, plus cloud-synced preferences in PR #56). Passwordless Supabase Auth; `SyncedArchiveRepository` provides authenticated background sync with `queue.base` compaction, 4 MiB snapshot cap, `304` conditional GET, and `after()` destination scheduling. Anonymous use stays local-only.
- **Public collections** — shipped (`bareaga_web-5bv`). `/c` listing and `/c/[slug]` pages with curator notes, attribution, owner-controlled visibility, RSS output (`collection:*` feed caching), and signed-in follow/unfollow.
- **Profiles + person graph + posts/replies/reposts/likes + notifications** — shipped (`bareaga_web-nfq` phases 1–4; notifications). Public profile at `/u/[handle]` with `followers`/`following` pages; owner-console affordances inline via `isOwner`.
- **Performance, DB, and architecture batch (PR #56, #57, #58, `33357bb`)** — shipped. Split `(app)`/`(public)` route groups, modularized `src/styles/`, deduplicated `AuthProvider` and `FollowedCollectionsProvider`, added L2 + `collection:*` feed caching, `O(N*S)` ranking, virtualized `StoryFeed`/`Sources`/`Notifications`, dynamic-imported overlays & `@dnd-kit`, DB batch indexes and table lockdown, and SSRF/setup fixes. `src/lib` domain-folder migration (`bareaga_web-a2n`) is complete.
- **Observability & CI** — structured `serverLog` / `instrument()` boundary on API routes; `/api/health` probe; `dev`-first trunk workflow (`check:changed` on `dev`, path-classified `quality`/`database`/`e2e` gates on `dev` → `main` PRs, weekly `audit.yml`); scheduled monitoring crons active in `uptime.yml`, `log-alerts.yml`, and `storage-growth.yml`.
- **Living research** — [`docs/codebase-findings.md`](docs/codebase-findings.md) indexes bottleneck and risk findings (F-01–F-51). It is not a task list and not yet a plan; HANDOFF still wins on what ships. See [`docs/README.md`](docs/README.md) for the Obsidian vs. repo doc map.

Before changing Next.js code, read the relevant installed guide under `node_modules/next/dist/docs/`; this repository’s framework version may differ from remembered APIs.

## Current product surfaces

- `/`: Reader. Grid groups stories by source; Top balances sources; Focus orders newest-first; Ranked applies inspectable user rules.
- `/sources`: Source catalog, filtering, ratings, custom feeds, and enabled-source management.
- `/discover`: Shared links, sourced posts, and community collections.
- `/archive`: Archive, notes, reading state, collections, Markdown/CSV export — local-first, background-synced when signed in.
- `/u/[handle]`: Public profile (+ `/followers`, `/following`); owner sees the same page with inline edit/visibility affordances.
- `/c` and `/c/[slug]` (+ `/c/[slug]/rss.xml`): Public collection listing and pages.
- `/signin`, `/welcome`, `/auth/callback`: Passwordless auth flow (optional; anonymous use is unaffected).
- `/about`: Compact explanation of the product.
- `/social` and `/product`: Permanent legacy redirects.
- `/api/feeds`: Validated, rate-limited RSS aggregation route.
- `/api/archive/*`, `/api/collections/*`, `/api/posts/*`, `/api/profiles/*`, `/api/replies`, `/api/reposts`, `/api/likes`, `/api/account/*`: authenticated JSON boundaries, each wrapped in `instrument()`.

## State and persistence

`src/components/AppProviders.tsx` is the root UI integration point for preferences and archive state. It is a composition shell over two hooks: `usePreferencesProvider()` (`src/components/usePreferencesProvider.ts` — preference load/save, theme/layout dataset attributes, debounced write-back) and `useArchiveProvider()` (`src/components/useArchiveProvider.ts` — archive load, cross-tab subscription, the durable `PersistenceQueue`, sync state, `replaceArchiveFromServer`). Reader, Sources, Discover, Archive, and ShareSheet consume `usePreferences()` / `useArchive()`; route components must not call `localStorage` directly.

Preferences use `PrefsStore` in `src/lib/prefs.ts`. Archive persistence is replaceable through `ArchiveRepository` in `src/lib/archiveTypes.ts`:

```text
UI intent
  → useArchive / usePreferences
  → pure domain update
  → ArchiveRepository or PrefsStore
  → current localStorage adapter
```

Archive responsibilities are deliberately separated:

- `archiveTypes.ts`: contracts and repository interface
- `archiveDomain.ts`: pure mutations such as saving an article
- `archiveFixtures.ts`: demo seed
- `archiveValidation.ts`: runtime validation and v1 migrations
- `localArchiveRepository.ts`: browser storage adapter
- `archiveExport.ts`: Markdown and CSV portability

The synced-archive foundation is specified in `docs/synced-archive-architecture.md`.
It selects optional Supabase passwordless auth, Postgres revisions/operations, and
private Storage snapshots. `src/lib/archiveSync.ts` defines and validates sync v1
and provides the reference field-level conflict reducer. The executable database
and RLS schema is in `supabase/migrations/20260904120000_synced_archives.sql`.
Authenticated `GET /api/archive` and `POST /api/archive/sync` handlers use a
Supabase SSR session boundary and a service-role transaction adapter. The database
RPC locks the archive, performs compare-and-swap revision commits, records
idempotency results, and retains immutable recovery snapshots atomically. API
behavior is dependency-injected for tests and enforces ownership, 2 MiB/500-op
request bounds, no-store responses, and validated stored snapshots.

The browser adapter has landed (`bareaga_web-6j1`, closed 2026-09-04):
`SyncedArchiveRepository` (`src/lib/syncedArchiveRepository.ts`) implements the
`ArchiveRepository` interface over the local repository plus a durable operation
queue with background retry/rebase and a first-account migration path. It is the
repository `AppProviders` configures. Anonymous users still never hit the network.

## Feed architecture

- `feedContract.ts`: validates bounds, topics, IDs, duplicates, and supported parameters.
- `feedApi.ts`: dependency-injected route behavior and explicit response caching.
- `feedRefreshGuard.server.ts`: process-local per-client forced-refresh budget.
- `feeds.ts`: server-only RSS fetching, provider cache, concurrency, and stale revalidation.
- `engagement.server.ts`: server-only RSS/Hacker News enrichment.
- `engagement.ts`: browser-safe display formatting only.
- `feedQuery.ts`: bounded browser batching, independent failure handling, and progressive merging.
- `useFeedQuery.ts`: cancellation, retries, topic changes, and lifecycle state.

Cached columns must remain visible during background refresh, and one failed batch must not stop unrelated sources.

## Styling ownership

`src/app/globals.css` is an import manifest, with `(app)` and `(public)` route-group layouts scoping fonts and styles. Rules live in `src/styles/`:

- `base.css`, `shell.css`, `ui.css`
- `reader.css`
- `archive-social.css`
- `product.css` (About)
- `discover.css` (Sources)
- `profile.css`, `public-collection.css`, `account.css`, `setup.css`
- `responsive.css`

Fonts are self-hosted through `next/font` in `src/app/layout.tsx`. The old Gallery UI has been removed; preference migration still maps legacy `gallery` values to Focus and must remain until that migration is intentionally retired.

## Validation & branch workflow

Day-to-day changes push directly to `dev`; `main` is reserved for periodic batch release PRs (`dev` → `main`) to Production.

For everyday edits, run only the fast changed-file check (no full suite or production build needed):

```bash
npm run check:changed
```

For cross-cutting refactors or before cutting a `dev` → `main` release:

```bash
npm test
./node_modules/.bin/tsc --noEmit
npm run lint
npm run build
```

`npm test` covers the full unit + jsdom UI suite (feed contracts/orchestration, refresh limiting, archive validation/migrations, exports, ranking, and source preferences). Run `npm run test:db` for `supabase/` schema changes and `npm run test:e2e` for browser journeys.

## Known boundaries

- Preferences and archives are local-first and sync across devices for signed-in users.
- The server feed cache and refresh limiter are process-local. A horizontally scaled deployment should move both policies to shared infrastructure.
- Publisher feeds may fail or rate-limit independently; errors remain per-source and non-fatal.
- RSS stays server-side to avoid browser CORS and keep provider code out of client bundles.
- `next.config.ts` pins the Turbopack root to this repository.

Last updated: 2026-12-27.
