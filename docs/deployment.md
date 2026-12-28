# Deployment

Coeus deploys as a single Next.js App Router project on Vercel, backed by one
Supabase project (Postgres + Auth + private Storage). This document lists the
required configuration and the rollback procedure.

## Required environment variables

Set these in the Vercel project (Production, and Preview where noted). Values
come from the Supabase dashboard and each third-party integration. See
[`.env.example`](../.env.example) for the annotated list.

### Build-time, public (safe to expose to the browser)

| Variable | Notes |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable/anon key (browser Auth + profile-media Storage only) |
| `NEXT_PUBLIC_SITE_URL` | Canonical HTTPS origin, e.g. `https://coeuscoeus.com`. Drives canonical URLs, `robots.txt`, `sitemap.xml`. A non-production value makes `robots.ts` disallow all crawling. |

### Server-only secrets (never prefixed `NEXT_PUBLIC_`)

| Variable | Purpose |
|---|---|
| `SUPABASE_SECRET_KEY` | Service-role key. The BFF is the only path to application tables. |
| `DESTINATION_TOKEN_ENCRYPTION_KEY` | 32 random bytes, base64. AES-256-GCM key for destination secrets at rest. |
| `DESTINATION_QUEUE_ENABLED` | Set to `1` only after the Vercel Queue staging proof in `docs/destination-delivery-decision.md` passes. When unset/`0`, queue messages are neither published nor processed; cron and `after()` remain active. |
| `DESTINATION_OAUTH_STATE_SECRET` | Signs/binds the Notion OAuth `state`. |
| `NOTION_OAUTH_CLIENT_ID` / `NOTION_OAUTH_CLIENT_SECRET` | From the Notion integration. |
| `NOTION_OAUTH_REDIRECT_URI` | Must exactly match the Notion integration's redirect URI (use `localhost`, not `127.0.0.1`, for local). |
| `CRON_SECRET` | Exact name required — Vercel only attaches `Authorization: Bearer $CRON_SECRET` to Cron requests for this name. Protects `/api/archive/destinations/worker`. |
| `COEUS_PREVIEW_OPTOUT_DOMAINS` | Optional comma/whitespace-separated publisher domains that must never receive source previews. A configured domain also covers its subdomains; use this to action verified removal requests. |
| `BLOB_READ_WRITE_TOKEN` | Required in Production for the private, persisted one-hour reader-excerpt cache. Attach a private Vercel Blob store to the project. |
| `SUPABASE_AUTH_GITHUB_*`, `SUPABASE_AUTH_GOOGLE_*` | Only for local `supabase start`; the hosted project sets these in its Auth dashboard. |

Rotating `DESTINATION_TOKEN_ENCRYPTION_KEY` invalidates every stored destination
secret — users must reconnect. Rotate only with a planned migration.

## Database

Migrations are forward-only SQL in [`supabase/migrations`](../supabase/migrations).

```bash
supabase link --project-ref <ref>
supabase db push          # apply pending migrations to the linked project
supabase test db          # pgTAP suite (CI also runs this)
```

The `db push` step is **not** automated by the Vercel deploy — run it before
promoting a build that depends on a new migration.

## Vercel configuration

- [`vercel.json`](../vercel.json) declares the daily cron
  (`/api/archive/destinations/worker`, `0 6 * * *`) that catches up destination
  delivery and runs the revision-retention and conversation-orphan sweeps.
- `vercel.json` also registers the private `destination_delivery` Queue
  consumer. Link the Vercel project and use `vercel env pull` for local queue
  credentials; deployed functions authenticate to Queues automatically.
- Node version is pinned by [`.nvmrc`](../.nvmrc).
- Non-embeddable source previews use Defuddle to produce a source-attributed, bounded
  reader excerpt. Attach a private Vercel Blob store before Production so excerpts can
  survive function instances. For a verified publisher opt-out, add its domain to
  `COEUS_PREVIEW_OPTOUT_DOMAINS`, then run
  `npm run purge:preview-reader-cache -- publisher.example` with the same Blob token.
- CI (`.github/workflows/ci.yml`) runs a fast changed-only gate (`npm run check:changed`) on direct pushes to `dev`, and the full path-classified gate (`quality` lint/typecheck/unit+UI tests, `database` pgTAP when schema changed, `e2e` Playwright when runtime/UI/integration changed) on `dev` → `main` release PRs. Dependency audit runs weekly in `audit.yml`.
- Configure Vercel's **Git → Ignored Build Step** (`commandForIgnoringBuildStep`) so non-app commits (docs, `.beads/`, tests, CI) skip Vercel builds while shallow clones (where `HEAD^` is absent) still build safely:
  ```bash
  git rev-parse --verify HEAD^ >/dev/null 2>&1 && git diff --quiet HEAD^ HEAD -- src/ public/ package.json package-lock.json next.config.ts vercel.json tsconfig.json
  ```

## Deploy flow

1. **Everyday development (`dev`):** Push directly to `dev` after verifying locally with `npm run check:changed`. Vercel updates the persistent `dev` preview deployment (`dev.coeuscoeus.com` / branch alias) and GitHub Actions runs the ~40s fast check.
2. **Production release (`dev` → `main`):** Batch changes by opening a `dev` → `main` PR. Confirm the selected full PR gates pass (`quality`, plus `database` / `e2e` when applicable).
3. If the release includes a migration, run `supabase db push` against the target Supabase project **before** promoting the build that depends on it.
4. Merge `dev` → `main`; Vercel builds and promotes the Production deployment (`https://coeuscoeus.com`).
5. Post-deploy smoke against the live origin:
   ```bash
   SMOKE_BASE_URL=https://<origin> npm run smoke:security-headers
   SMOKE_BASE_URL=https://<origin> npm run smoke:health
   ```
6. Confirm monitoring (below) is green once re-enabled for external users.

## Monitoring

> **Pre-launch status:** Scheduled cron triggers in `uptime.yml`, `log-alerts.yml`, and `storage-growth.yml` are hibernated to manual `workflow_dispatch` until external pilot onboarding (`bareaga_web-5p8.2`).

**Uptime (active).** `.github/workflows/uptime.yml` polls `/api/health` and `/`
every ~15 min. A failure fails the workflow run → GitHub emails the repo owner
and sends a mobile push. Optional: add an `ALERT_WEBHOOK_URL` repo secret
(Settings → Secrets and variables → Actions) pointing at a Slack or Discord
incoming webhook to also post there.

**For real paging, add a dedicated monitor** (2 minutes, free tier):

- **BetterStack** (betterstack.com/uptime) or **UptimeRobot** (uptimerobot.com)
- New monitor → HTTP → `https://coeuscoeus.com/api/health`
- Check interval 1–3 min; expect HTTP `200`; add keyword match on `"status":"ok"`
  so a `503 degraded` also alerts
- Notify by email / SMS / Slack; set a 2-minute confirmation window so a single
  blip doesn't page

**Error-rate / latency alerts.** The `serverLog.ts` boundary emits one JSON line
per critical operation (`route`, `operation`, `durationMs`, `statusClass`,
`correlationId`) and `*.error` lines on failure. Route Vercel's runtime logs to
a log platform (Vercel → Project → Observability, or a Log Drain to
BetterStack/Datadog/Axiom) and build alerts from the thresholds in the README
"Observability" section. Until a drain is set up, the uptime probe above is the
only automated alert.

## Rollback

**Application code** — use Vercel's instant rollback: promote the previous
Production deployment (Vercel dashboard → Deployments → previous → "Promote to
Production", or `vercel rollback <deployment-url>`). This is safe whenever no
migration shipped with the bad deploy.

**Database (migration rollback runbook)** — migrations are forward-only (`supabase/migrations` is append-only; `supabase_migrations.schema_migrations` records applied versions, and there is no `db push --down`):

1. **Expand/contract for breaking changes:** Never pair a destructive schema change (`DROP COLUMN`, `DROP TABLE`, narrowing a constraint/enum) with code that cannot tolerate the old shape. Ship additive migrations first, deploy code that handles both shapes across the rollback window, and drop legacy objects in a later release.
2. **If a bad migration is already applied:**
   - **App first (if compatible):** Roll back the Vercel deployment (`vercel rollback <deployment-url>` or promote the previous Production deployment) if the previous build tolerates the new schema.
   - **Compensating migration:** Do **not** edit or delete the applied migration file. Create a new forward migration (`supabase migration new revert_<name>`) that reverses the schema change (or restores dropped views/grants/policies).
   - **Verify locally:** Run `supabase db reset && npm run test:db` (`pgTAP`) to confirm schema integrity and RLS policies.
   - **Apply and smoke-check:** Run `supabase link --project-ref <ref> && supabase db push`, then verify with `SMOKE_BASE_URL=https://<origin> npm run smoke:health`.
3. **Data-destructive incident (last resort):** Restore from Supabase Dashboard → Database → Backups (daily backup or PITR, depending on plan) before re-applying forward fixes.

**Destination delivery** — the durable per-destination lease
(`acquire_destination_delivery_lease`) means a rolled-back or crashed worker
releases its lease on TTL expiry; no manual cleanup is required.

**Sync rate limit / quotas** — tunable via the constants in
[`src/lib/archive/archiveBudget.ts`](../src/lib/archive/archiveBudget.ts); a code deploy is the
only way to change them, so a rollback restores the previous limits.

## Accepted deferred risks

- The server feed cache and forced-refresh limiter (`feeds.ts`,
  `feedRefreshGuard.server.ts`) are process-local. Horizontal scaling beyond one
  instance needs these moved to shared infrastructure.
- Structured instrumentation currently covers the highest-value routes; the
  remaining API routes are tracked for follow-up instrumentation.
