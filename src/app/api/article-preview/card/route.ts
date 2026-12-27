import { createArticleCard } from "@/lib/articles/articlePreview.server";
import { consumePreviewBudget } from "@/lib/feeds/feedRefreshGuard.server";
import { signArticleCardImages } from "@/lib/imageProxySignature.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";
import { requiredEnvironment } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";

const PUBLIC_PREVIEW_CACHE_CONTROL =
  "public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400";

function unavailable(reason: string, status = 404): Response {
  return Response.json(
    { ok: false, reason },
    { status, headers: { "Cache-Control": "private, no-store, max-age=0" } },
  );
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url).searchParams.get("url");
  if (!url || url.length > 2_000) return unavailable("invalid-url", 400);

  const budget = consumePreviewBudget(request, 1);
  if (!budget.allowed) return unavailable("rate-limited", 429);

  const result = await instrument(
    { route: "article-preview-card", operation: "createArticleCard", correlationId: requestCorrelationId(request) },
    () => createArticleCard(url),
  );
  if (result.decision.allowed === false) return unavailable(result.decision.reason);
  if (!result.card) return unavailable("unavailable");

  const secret = requiredEnvironment("ARTICLE_PREVIEW_IMAGE_SECRET");
  return Response.json(
    { ok: true, card: signArticleCardImages(result.card, secret) },
    { headers: { "Cache-Control": PUBLIC_PREVIEW_CACHE_CONTROL } },
  );
}
