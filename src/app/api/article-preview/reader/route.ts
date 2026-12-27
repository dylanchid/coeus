import { after } from "next/server";
import { createReaderView } from "@/lib/articles/articlePreview.server";
import { consumePreviewBudget } from "@/lib/feeds/feedRefreshGuard.server";
import { signArticleCardImages, signReaderViewImages } from "@/lib/imageProxySignature.server";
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

/**
 * SPIKE (bareaga_web-0bs.3): returns a sanitised, excerpt-length reader view for
 * a blocked / unknown embed, or the OpenGraph card fallback in the same response
 * when reader extraction yields no article body.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url).searchParams.get("url");
  if (!url || url.length > 2_000) return unavailable("invalid-url", 400);

  const budget = consumePreviewBudget(request, 1);
  if (!budget.allowed) return unavailable("rate-limited", 429);

  const result = await instrument(
    { route: "article-preview-reader", operation: "createReaderView", correlationId: requestCorrelationId(request) },
    () => createReaderView(url, { includeCardFallback: true, scheduleBackground: (task) => after(task) }),
  );
  const secret = requiredEnvironment("ARTICLE_PREVIEW_IMAGE_SECRET");
  if (result.reader) {
    return Response.json(
      { ok: true, kind: "reader", reader: signReaderViewImages(result.reader, secret) },
      { headers: { "Cache-Control": PUBLIC_PREVIEW_CACHE_CONTROL } },
    );
  }
  if (result.card) {
    return Response.json(
      { ok: true, kind: "card", card: signArticleCardImages(result.card, secret) },
      { headers: { "Cache-Control": PUBLIC_PREVIEW_CACHE_CONTROL } },
    );
  }
  if (result.decision.allowed === false) return unavailable(result.decision.reason);
  return unavailable("unavailable");
}
