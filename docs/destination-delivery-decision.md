# Destination delivery dispatch decision

**Status:** accepted and enabled in Production (`DESTINATION_QUEUE_ENABLED=1`). All staging gates (`bareaga_web-9hz.4`–`.7`) passed; `after()` and daily cron fallbacks remain active. Rollback: set `DESTINATION_QUEUE_ENABLED=0` (or remove it) in Vercel Production and redeploy.

**Date:** 2026-09-11  
**Owner:** `bareaga_web-m31`

## Decision

Use **Vercel Queues directly** for destination-delivery dispatch after a staging proof. Do not use Vercel Workflows or introduce Inngest for this workload. Keep Supabase's destination lease, delivery watermarks, and `record_delivery_outcomes` as the authority for mutual exclusion, idempotency, and the user-visible history.

The queue's responsibility is only to wake a bounded worker promptly and retry a lost invocation. It is not a second system of record and it must not hold destination credentials or item content.

Until the proof passes, retain the current `after()` trigger, manual Sync now route, and daily cron sweep. The daily sweep remains the reconciliation path after rollout as well.

## Current constraint and evidence

`runDestinationWorkerTick()` processes active destinations sequentially, guards each with a durable database lease, and caps each invocation at 100 items. Archive sync currently schedules it with `after()`; the Vercel cron is the daily catch-up. A first connection does not start a tick. An archive at the 5,000-item ceiling therefore needs up to 50 ticks per destination.

On Vercel Hobby, cron runs at most daily and its timing can vary by nearly an hour, so it cannot provide a dependable drain loop. [Vercel cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing)

Vercel Queues provides durable, at-least-once message delivery with retries and visibility timeouts. Its documentation explicitly requires idempotent consumers, which matches the existing delivery watermarks and database lease. [Queues concepts](https://vercel.com/docs/queues/concepts)

## Options considered

| Option | Cost / operations | Lock-in | Fit and decision |
| --- | --- | --- | --- |
| Keep `after()` + daily cron | No new service cost | Low | Reject: an aborted hook can leave work until the daily sweep, and first connect does not dispatch. |
| Vercel Workflows | Usage-priced managed persistence and workflow events | High, plus a new workflow programming model | Reject: Workflows suit stateful, multi-step flows; delivery is a message-driven, bounded worker. [Vercel's comparison](https://vercel.com/docs/queues/concepts) makes Queues the closer abstraction. |
| **Vercel Queues** | Hobby includes the first 1,000,000 queue API operations; push consumer compute is billed separately. [Pricing and limits](https://vercel.com/docs/queues/pricing) | High, but the payload and consumer stay small and portable | **Choose, conditionally.** It supplies the missing durable dispatch while preserving the existing idempotency boundary. |
| Inngest | Separate provider account, SDK, endpoint, and usage pricing | High, external control plane | Keep as fallback only. It is a valid durable-execution option, but adds a second vendor where Vercel already provides the queue primitive. [Inngest's Next.js guide](https://www.inngest.com/docs/getting-started/nextjs-quick-start) |
| Self-hosted/external worker | Ongoing hosting, monitoring, and secret-management cost | Medium | Reject for now: operational burden exceeds the current two-destination workload. Reconsider if Queue beta status or regional requirements fail the proof. |

## Target design

1. After a successful archive sync, publish a compact `destination.delivery.requested` message containing an opaque request id, `ownerId`, optional destination id, and correlation id. On destination connect, publish the same event scoped to the newly connected destination.
2. Use a Vercel Queue push consumer that constructs the existing `SupabaseArchiveSyncStore` and `SupabaseDestinationsStore`, then calls the existing worker with the message scope. The consumer never accepts public traffic; Vercel Queue push consumers are internally triggered.
3. Retain the 100-item cap. If a destination is still dirty after a tick, the worker publishes the next request only after releasing its database lease. This produces a drain chain without waiting for another archive edit.
4. A queue retry, duplicate publish, manual Sync now action, daily cron, or old `after()` hook may overlap. The database lease is still acquired first; the losing invocation is a safe no-op. Delivery outcome rows remain the durable evidence of external writes.
5. Keep the daily cron as reconciliation for missed or expired messages and add queue-age / retry / consumer-failure alerts alongside the current `destination_delivery.*` logs.

Message payloads must contain no encrypted destination token, external API secret, archive body, URL content, or user-provided note. The consumer reads the latest snapshot and encrypted secret from Supabase only after it has the database lease.

## Staging proof and production gate

### Staging checkpoint (2026-10-15)

The isolated `coeus-queue-staging` project delivers compact messages to the configured `queue/v2beta` route in `iad1`. Initial probes completed their workers but failed acknowledgment with HTTP 409; retry callbacks without receipts failed `ReceiveMessageById` with HTTP 404. The local publishing token inspected during follow-up was scoped to **development**, while the deployed callback used **production**. A deployment ID does not change the token's environment. Queue API requests are scoped by team, project and environment. [Queue authentication](https://vercel.com/docs/queues/api#authentication)

A standalone synthetic comparison on deployment `dpl_EN1p77fbV2xtLxfr9zhdRw6UVgLd` isolated this environment mismatch: a production runtime publisher acknowledged with HTTP 204, while a development publisher targeting the same callback reproduced HTTP 409 and retry lookup 404. A production-published message deliberately failed its first handler invocation, then reentered at delivery count 2 after its 300-second lease and acknowledged with HTTP 204. Development-published probes could be fetched and acknowledged by a development poller, explaining the earlier apparent polling/push difference. The original broad platform-failure draft is superseded by the [corrected investigation and sanitized evidence](support/vercel-queue/report.md). Use a runtime publisher or matching OIDC identity for further staging proofs. Keep `DESTINATION_QUEUE_ENABLED` off in the real production project until the full gate below passes; preserve `after()` and cron. Tracking: `bareaga_web-9hz.1` and `bareaga_web-9hz.1.1`.

### App-path proof (2026-10-15)

Coeus itself, not the standalone repro, now publishes and settles Queue messages on `coeus-queue-staging` with its own production runtime identity. Deployment `dpl_H2L1Eq4dgj9cwAgMikvXshFv3r5a` (this branch) received three messages from real `POST /api/archive/sync` requests made by a signed-in user: the first-connect merge at 20:28:31 UTC and two archive edits at 20:30. Each followed the same path: `destination_delivery.queue.enqueued` on the sync request, then a callback on the same deployment about one second later with a receipt and 299 seconds of visibility, then `queue.received` at `deliveryCount: 1` in `iad1` carrying the same request and correlation IDs, then `destination_delivery.tick`, then HTTP 200. No `callback.error` was logged. SDK 0.8.0 calls that hook when acknowledgment fails, so its absence means each acknowledgment succeeded. Logs pulled at 20:38 UTC, after every 300-second lease had expired, show no redelivery and no receipt-less callback. The account had no destinations, so each tick processed zero items; draining real items is the next gate (`bareaga_web-9hz.4`). Tracking: `bareaga_web-9hz.3`.

### Staging setup notes

`coeus-queue-staging` uses its own Supabase project, separate from production. `/api/test/session` refuses `VERCEL_ENV=production`, so staging proofs need a real OAuth sign-in. To enable one on a new staging Supabase project:

1. Create a GitHub OAuth app. Homepage URL: the staging alias. Authorization callback URL: `https://<staging-project-ref>.supabase.co/auth/v1/callback`.
2. In the staging Supabase dashboard, enable **Authentication → Sign In / Providers → GitHub** with that app's client ID and secret.
3. In **Authentication → URL Configuration**, set the Site URL to the staging alias and add `<staging alias>/**` to Redirect URLs, so Supabase can return to `/auth/callback`.

Destination proofs need the same treatment: a Notion integration whose redirect is `<staging alias>/api/archive/destinations/notion/oauth/callback`, with `NOTION_OAUTH_CLIENT_ID`, `NOTION_OAUTH_CLIENT_SECRET` and `NOTION_OAUTH_REDIRECT_URI` set as Production environment variables on the staging Vercel project.

Vercel Queues is currently beta, so this is not a no-risk platform commitment. Before removing `after()` as a primary trigger, prove all of the following in staging:

- Queue publish and the private push consumer work from the project, OIDC environment and region that host Coeus, with production-equivalent environment variables.
- A 5,000-item Notion and Obsidian destination drains through chained 100-item ticks without duplicate external writes, including a simulated consumer timeout and redelivery.
- Queue retry and the daily cron can overlap without changing the resulting delivery watermarks or producing duplicate outcome rows.
- Consumer metrics expose age, retries, and failures; an alert fires for a message near its configured retention deadline.
- Measured function duration fits the **actual** project plan limit. The repository currently requests `maxDuration = 300`, while Vercel's current Hobby-plan documentation lists a configurable maximum of 60 seconds; verify the deployed limit before sizing the queue visibility timeout. [Hobby plan limits](https://vercel.com/docs/plans/hobby)

If any gate fails because Queue beta behavior, plan availability, or regional placement is unsuitable, do not partially migrate. Keep the current durable database boundaries and evaluate Inngest as the fallback; it supports event-triggered background functions on Next.js without operating a worker. [Inngest background jobs](https://www.inngest.com/docs/guides/background-jobs)

## Consequences

- The first connected destination starts draining promptly, independent of an archive edit or cron timing.
- Retries become durable at the dispatch boundary, but external calls remain at-least-once; correctness continues to rely on the existing database state.
- Coeus accepts an intentionally narrow Vercel dependency: queue publish and consume. Moving providers later requires replacing those adapters, not the delivery algorithm or schema.
- The implementation needs a feature flag and a rollback path: disable queue publishing/consumption, retain the cron and manual route, and let active database leases expire rather than attempting to cancel in-flight work.
