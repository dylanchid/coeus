import { createHmac, timingSafeEqual } from "node:crypto";

/** Comfortably longer than the card endpoint's own `Cache-Control: max-age=3600`
 *  response so a browser rendering a cached card's <img> never hits an expired link. */
export const PREVIEW_IMAGE_SIGNATURE_TTL_MS = 2 * 60 * 60 * 1000;
/** Quantize signature expiries so repeated requests within a window share identical URLs. */
export const PREVIEW_IMAGE_SIGNATURE_BUCKET_MS = 30 * 60 * 1000;

function hmac(remoteUrl: string, expires: number, secret: string): string {
  return createHmac("sha256", secret).update(`${remoteUrl}.${expires}`).digest("base64url");
}

export interface SignedPreviewImageUrl {
  expires: number;
  signature: string;
}

/** Sign a remote image URL so `/api/article-preview/image` only serves URLs this
 *  server itself minted via `/api/article-preview/card` or `/reader`, closing the open-proxy shape. */
export function signPreviewImageUrl(remoteUrl: string, secret: string, now = Date.now()): SignedPreviewImageUrl {
  const expires =
    Math.ceil((now + PREVIEW_IMAGE_SIGNATURE_TTL_MS) / PREVIEW_IMAGE_SIGNATURE_BUCKET_MS) *
    PREVIEW_IMAGE_SIGNATURE_BUCKET_MS;
  return { expires, signature: hmac(remoteUrl, expires, secret) };
}

/** Signs an unsigned `/api/article-preview/image?url=...` path, or returns null if malformed. */
export function signPreviewImageProxyPath(proxyPath: string, secret: string, now = Date.now()): string | null {
  let parsed: URL;
  try {
    parsed = new URL(proxyPath, "https://coeus.invalid");
  } catch {
    return null;
  }
  if (parsed.pathname !== "/api/article-preview/image") return null;
  const remoteUrl = parsed.searchParams.get("url");
  if (!remoteUrl) return null;
  const { expires, signature } = signPreviewImageUrl(remoteUrl, secret, now);
  const params = new URLSearchParams({ url: remoteUrl, expires: String(expires), signature });
  return `/api/article-preview/image?${params.toString()}`;
}

/** Signs `leadImage` and inline `<img src>` proxy URLs in a cached ReaderView at response time. */
export function signReaderViewImages<T extends { leadImage: string | null; contentHtml: string }>(
  reader: T,
  secret: string,
  now = Date.now(),
): T {
  const leadImage = reader.leadImage
    ? (signPreviewImageProxyPath(reader.leadImage, secret, now) ?? reader.leadImage)
    : null;
  const contentHtml = reader.contentHtml.replace(
    /(<img\b[^>]*\bsrc=["'])(\/api\/article-preview\/image\?url=[^"'&\s]+)(["'])/gi,
    (full, prefix: string, proxyPath: string, quote: string) => {
      const signed = signPreviewImageProxyPath(proxyPath, secret, now);
      return signed ? `${prefix}${signed.replaceAll("&", "&amp;")}${quote}` : full;
    },
  );
  return { ...reader, leadImage, contentHtml };
}

/** Signs `imageUrl` and `faviconUrl` on an ArticleCard for `/api/article-preview/card` or fallback. */
export function signArticleCardImages<T extends { imageUrl: string | null; faviconUrl: string | null }>(
  card: T,
  secret: string,
  now = Date.now(),
): T {
  const proxied = (remote: string | null): string | null => {
    if (!remote) return null;
    const { expires, signature } = signPreviewImageUrl(remote, secret, now);
    const params = new URLSearchParams({ url: remote, expires: String(expires), signature });
    return `/api/article-preview/image?${params.toString()}`;
  };
  return {
    ...card,
    imageUrl: proxied(card.imageUrl),
    faviconUrl: proxied(card.faviconUrl),
  };
}

/** Verify a signed remote image URL, rejecting bad signatures, malformed expiries, and expired links. */
export function verifyPreviewImageUrl(
  remoteUrl: string,
  expires: number,
  signature: string,
  secret: string,
  now = Date.now(),
): boolean {
  if (!Number.isFinite(expires) || expires < now) return false;

  const expected = Buffer.from(hmac(remoteUrl, expires, secret), "base64url");
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return false;
  }
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
