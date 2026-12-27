# Local product verification

The product taxonomy lives in `features/registry.json`. Verification artifacts live
in gitignored `.verification/`, using Node's built-in SQLite driver (Node 24+).
No Figma calls run during crawling or testing.

Start a local dev server on port 3100, with `E2E_TEST_LOGIN=1` when testing account
states. Its Supabase configuration must point to a reachable disposable test
backend. The crawler signs in only reserved `@e2e.coeus.local` identities and calls
the test-session purge endpoint on exit. Avoid running separate authenticated
suites concurrently: that existing purge endpoint deletes all reserved accounts.

```sh
E2E_TEST_LOGIN=1 npm run dev -- --port 3100
npm run features:crawl
npm run features:status
npm run features:audit-routes
npm run features:proposals
```

Crawling supports `--viewport=desktop|mobile|all` and
`--only=screens|workflows`. `FEATURES_BASE_URL` selects a different local server.
The default is `http://localhost:3100`; remote hosts are refused. Snapshots and
`.verification/snapshots/manifest.json` provide canonical viewport PNGs for
manual Figma import. Each capture records its producing run, target, viewport,
dimensions and relative path. Partial crawls preserve other manifest entries.

Open `/dev/features` on the dev server for workflow storyboards, screen captures,
feature history, diagnostics and staged proposals. Page and API routes return
404 when either `NODE_ENV` or `VERCEL_ENV` is production. Snapshot serving checks
real paths so traversal and symlink escapes cannot expose other local files.

`npm run test:e2e` passively records telemetry and mapped feature evidence.
Only tests importing the shared fixtures attach browser telemetry. Retries replace
earlier attempts; individual tests are aggregated so a passing sibling cannot
erase a failure. Desktop evidence does not verify mobile coverage.

Crawls stage proposals without creating Beads issues. Review diagnostics before
using the dashboard's **Approve → Create Bead** button or the CLI:

```sh
npm run features:proposals -- --approve 123
npm run features:proposals -- --dismiss 123
```

Approval uses a stable external reference to recover an already-created issue,
and a SQLite transaction to serialize competing approvals. Dismissed and approved
fingerprints stay resolved when diagnostics recur. Frozen entries never stage
proposals. Historical failures and diagnostics are retained for inspection.

Some inventory states require setup recipes beyond the current crawler. These
are explicitly recorded as `skipped`, with a reason, and never count as verified.
Cataloged workflows besides `first-visit-to-archive` remain inventory entries;
only the flagship workflow currently executes. A failed assertion or runtime 5xx
is broken; warning telemetry, geometry or naming findings degrade health. Both
viewports must have passing evidence before a target is verified.
