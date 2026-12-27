import { lookup } from "node:dns/promises";
import { fetchValidatedHttpsWithRedirects, isUnsafeIp, UnsafeOutboundUrlError, type AddressResolver } from "./safeOutboundFetch.server.ts";

const MAX_REDIRECTS = 5;
const MAX_FEED_BYTES = 2 * 1024 * 1024;

export { isUnsafeIp };
/** Backward-compatible name for callers that display feed-specific errors. */
export const UnsafeFeedUrlError = UnsafeOutboundUrlError;

export async function fetchFeedText(initialUrl: string, fetcher: typeof fetch | undefined = undefined, resolve: AddressResolver = lookup): Promise<string> {
  const { response } = await fetchValidatedHttpsWithRedirects(initialUrl, {
    maxBytes: MAX_FEED_BYTES,
    maxRedirects: MAX_REDIRECTS,
    timeoutMs: 6_000,
    fetcher,
    resolve,
    tooManyRedirectsMessage: "Too many feed redirects",
    init: {
      headers: { "User-Agent": "coeus/1.0 (+local news reader)", Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" },
    },
  });
  if (!response.ok) throw new Error(`status ${response.status}`);
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_FEED_BYTES) throw new Error("Feed response is too large");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_FEED_BYTES) throw new Error("Feed response is too large");
  return new TextDecoder().decode(bytes);
}
