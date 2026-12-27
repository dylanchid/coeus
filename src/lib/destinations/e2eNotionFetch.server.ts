import { e2eTestOverridesEnabled } from "@/lib/devAuth.server";

/**
 * Deterministic Notion API responses for the disposable Playwright stack.
 * Armed only when {@link e2eTestOverridesEnabled} (local dev / CI e2e).
 */
export function e2eNotionFetchOrUndefined(): typeof fetch | undefined {
  if (!e2eTestOverridesEnabled()) return undefined;
  return e2eNotionFetch;
}

const e2eNotionFetch: typeof fetch = async (input) => {
  const url = String(input);
  if (url.endsWith("/oauth/token")) {
    return Response.json({ access_token: "e2e-notion-token", workspace_name: "E2E Workspace" });
  }
  if (url.endsWith("/search")) return Response.json({ results: [{ id: "e2e-notion-database" }] });
  if (/^https:\/\/api\.notion\.com\/v1\/databases\/[^/]+$/.test(url)) {
    return Response.json({ id: "e2e-database" });
  }
  if (/^https:\/\/api\.notion\.com\/v1\/databases\/[^/]+\/query$/.test(url)) {
    return Response.json({ results: [] });
  }
  if (url.startsWith("https://api.notion.com/v1/pages")) {
    return Response.json({ id: `e2e-page-${url.split("/").at(-1) ?? "new"}` });
  }
  return new Response(null, { status: 404 });
};