import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT ?? 3100);

/**
 * Supabase wiring for the dev server Playwright starts.
 *
 * Locally, `next dev` reads `.env.local` on its own, so we pass a Supabase var
 * through to the child only when the ambient shell already has one (either the
 * `NEXT_PUBLIC_*`/`SUPABASE_SECRET_KEY` names CI exports or the raw
 * `API_URL`/`PUBLISHABLE_KEY`/`SECRET_KEY` names from `supabase status -o env`).
 * Passing a value here overrides `.env.local`, preventing a stale staging HS256
 * `SUPABASE_SERVICE_ROLE_KEY` in `.env.local` from leaking into local CLI runs.
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.API_URL;
const supabasePublishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.PUBLISHABLE_KEY;
const supabaseSecretKey =
  process.env.SUPABASE_SECRET_KEY ||
  process.env.SECRET_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SERVICE_ROLE_KEY;

export default defineConfig({
  testDir: "./e2e",
  globalTeardown: "./e2e/support/globalTeardown.ts",
  timeout: 30_000,
  retries: process.env.CI ? 2 : 0,
  reporter: [[process.env.CI ? "github" : "list"], ["./e2e/support/verificationReporter.ts"]],
  use: { baseURL: `http://localhost:${port}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run dev -- --port ${port}`,
    // The public shell renders without a Supabase session; the authenticated
    // specs need the disposable stack the CI job (or `.env.local`) provides.
    url: `http://localhost:${port}/`,
    reuseExistingServer: !process.env.CI,
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      // Arms the test-only /api/test/session sign-in route. Never set on a
      // deployed environment.
      E2E_TEST_LOGIN: "1",
      ...(supabaseUrl ? { NEXT_PUBLIC_SUPABASE_URL: supabaseUrl } : {}),
      ...(supabasePublishableKey ? { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: supabasePublishableKey } : {}),
      ...(supabaseSecretKey
        ? { SUPABASE_SECRET_KEY: supabaseSecretKey, SUPABASE_SERVICE_ROLE_KEY: supabaseSecretKey }
        : {}),
    },
  },
});
