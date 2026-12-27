import "server-only";

import { lookup } from "node:dns/promises";
import { fetchValidatedHttpsWithRedirects, type AddressResolver } from "./safeOutboundFetch.server.ts";
import { UnsafeFeedUrlError } from "./safeFeedFetch.server.ts";

const MAX_REDIRECTS = 5;
const MAX_CONTENT_BYTES = 5 * 1024 * 1024;

export interface CapturedContent {
  body: Uint8Array;
  mediaType: string;
  fetchedUrl: string;
  /** Response policy headers used by downstream capture consumers. */
  responseHeaders: Headers;
}

/** Fetch document bytes for private capture without allowing internal-network requests. */
export async function fetchSafeContent(
  initialUrl: string,
  fetcher: typeof fetch | undefined = undefined,
  resolve: AddressResolver = lookup,
): Promise<CapturedContent> {
  const { response, url } = await fetchValidatedHttpsWithRedirects(initialUrl, {
    maxBytes: MAX_CONTENT_BYTES,
    maxRedirects: MAX_REDIRECTS,
    timeoutMs: 10_000,
    fetcher,
    resolve,
    onUnsafeUrl: (error) => new UnsafeFeedUrlError(error.message),
    tooManyRedirectsMessage: "Too many content redirects",
    init: {
      headers: { "User-Agent": "coeus/1.0 (+private archive capture)", Accept: "text/html, text/plain;q=0.9, application/xhtml+xml;q=0.8" },
    },
  });
  if (!response.ok) throw new Error(`Content request failed with status ${response.status}`);
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_CONTENT_BYTES) throw new Error("Captured content is too large");
  const body = new Uint8Array(await response.arrayBuffer());
  if (body.byteLength > MAX_CONTENT_BYTES) throw new Error("Captured content is too large");
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "application/octet-stream";
  if (!new Set(["text/html", "text/plain", "application/xhtml+xml"]).has(mediaType)) {
    throw new Error("Only HTML and plain-text content can be captured");
  }
  return { body, mediaType, fetchedUrl: url.toString(), responseHeaders: new Headers(response.headers) };
}
