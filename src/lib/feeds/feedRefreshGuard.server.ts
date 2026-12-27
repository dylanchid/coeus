import "server-only";

import { e2eTestOverridesEnabled } from "@/lib/devAuth.server";
import { FixedWindowBudget, type BudgetDecision } from "../fixedWindowBudget";

const REFRESH_SOURCE_BUDGET = 80;
const PREVIEW_REQUEST_BUDGET = 120;
const UNAUTH_MISS_SOURCE_BUDGET = 120;
const REFRESH_WINDOW_MS = 60_000;

const refreshBudget = new FixedWindowBudget(REFRESH_SOURCE_BUDGET, REFRESH_WINDOW_MS);
const previewBudget = new FixedWindowBudget(PREVIEW_REQUEST_BUDGET, REFRESH_WINDOW_MS);
const unauthFeedBudget = new FixedWindowBudget(UNAUTH_MISS_SOURCE_BUDGET, REFRESH_WINDOW_MS);

function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "local";
}

export function consumeFeedRefreshBudget(request: Request, sourceCount: number): BudgetDecision {
  if (e2eTestOverridesEnabled()) {
    return { allowed: true, remaining: REFRESH_SOURCE_BUDGET, retryAfterSeconds: 0 };
  }
  return refreshBudget.consume(clientKey(request), sourceCount);
}

/** Dedicated budget for article preview, card, image proxy, and embed-compatibility routes. */
export function consumePreviewBudget(request: Request, cost = 1): BudgetDecision {
  return previewBudget.consume(clientKey(request), cost);
}

/** Rate-limits unauthenticated /api/feeds fan-out without touching Supabase auth. */
export function consumeUnauthFeedMissBudget(request: Request, sourceCount: number): BudgetDecision {
  if (e2eTestOverridesEnabled()) {
    return { allowed: true, remaining: UNAUTH_MISS_SOURCE_BUDGET, retryAfterSeconds: 0 };
  }
  const cookie = request.headers.get("cookie") ?? "";
  if (cookie.includes("sb-")) {
    return { allowed: true, remaining: UNAUTH_MISS_SOURCE_BUDGET, retryAfterSeconds: 0 };
  }
  return unauthFeedBudget.consume(clientKey(request), sourceCount);
}
