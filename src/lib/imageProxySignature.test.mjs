import assert from "node:assert/strict";
import test from "node:test";

import {
  PREVIEW_IMAGE_SIGNATURE_BUCKET_MS,
  signArticleCardImages,
  signPreviewImageUrl,
  signReaderViewImages,
  verifyPreviewImageUrl,
} from "./imageProxySignature.server.ts";

const SECRET = "test-image-proxy-secret";
const REMOTE = "https://publisher.example/og.png";

test("a signature minted for a URL verifies for that same URL", () => {
  const now = Date.now();
  const { expires, signature } = signPreviewImageUrl(REMOTE, SECRET, now);
  assert.equal(verifyPreviewImageUrl(REMOTE, expires, signature, SECRET, now), true);
});

test("a signature does not verify for a different URL", () => {
  const now = Date.now();
  const { expires, signature } = signPreviewImageUrl(REMOTE, SECRET, now);
  assert.equal(verifyPreviewImageUrl("https://evil.example/steal", expires, signature, SECRET, now), false);
});

test("a signature signed with a different secret is rejected", () => {
  const now = Date.now();
  const { expires, signature } = signPreviewImageUrl(REMOTE, SECRET, now);
  assert.equal(verifyPreviewImageUrl(REMOTE, expires, signature, "wrong-secret", now), false);
});

test("an expired signature is rejected", () => {
  const now = Date.now();
  const { expires, signature } = signPreviewImageUrl(REMOTE, SECRET, now);
  assert.equal(verifyPreviewImageUrl(REMOTE, expires, signature, SECRET, expires + 1), false);
});

test("a forged expiry is rejected even with a well-formed signature for that expiry", () => {
  const now = Date.now();
  const { expires, signature } = signPreviewImageUrl(REMOTE, SECRET, now);
  assert.equal(verifyPreviewImageUrl(REMOTE, expires + 10_000, signature, SECRET, now), false);
});

test("a malformed signature is rejected without throwing", () => {
  const now = Date.now();
  const { expires } = signPreviewImageUrl(REMOTE, SECRET, now);
  assert.equal(verifyPreviewImageUrl(REMOTE, expires, "not-base64url!!", SECRET, now), false);
});

test("a non-finite expiry is rejected", () => {
  assert.equal(verifyPreviewImageUrl(REMOTE, Number.NaN, "anything", SECRET), false);
});

test("signatures are quantized into cache-friendly time buckets", () => {
  const base = 1_700_000_000_000;
  const bucketStart = Math.floor(base / PREVIEW_IMAGE_SIGNATURE_BUCKET_MS) * PREVIEW_IMAGE_SIGNATURE_BUCKET_MS;
  const first = signPreviewImageUrl(REMOTE, SECRET, bucketStart + 1_000);
  const second = signPreviewImageUrl(REMOTE, SECRET, bucketStart + 60_000);
  assert.equal(first.expires, second.expires);
  assert.equal(first.signature, second.signature);
});

test("signReaderViewImages signs leadImage and inline contentHtml proxy URLs", () => {
  const now = 1_700_000_000_000;
  const encoded = encodeURIComponent(REMOTE);
  const reader = {
    leadImage: `/api/article-preview/image?url=${encoded}`,
    contentHtml: `<p>Hello <img src="/api/article-preview/image?url=${encoded}" alt="lead" loading="lazy"></p>`,
  };
  const signed = signReaderViewImages(reader, SECRET, now);
  assert.ok(signed.leadImage);
  const leadParams = new URL(signed.leadImage, "https://coeus.invalid").searchParams;
  assert.equal(
    verifyPreviewImageUrl(
      leadParams.get("url"),
      Number(leadParams.get("expires")),
      leadParams.get("signature"),
      SECRET,
      now,
    ),
    true,
  );
  const match = /src="([^"]+)"/.exec(signed.contentHtml);
  assert.ok(match?.[1]);
  const inlineParams = new URL(match[1].replaceAll("&amp;", "&"), "https://coeus.invalid").searchParams;
  assert.equal(
    verifyPreviewImageUrl(
      inlineParams.get("url"),
      Number(inlineParams.get("expires")),
      inlineParams.get("signature"),
      SECRET,
      now,
    ),
    true,
  );
});

test("signArticleCardImages signs imageUrl and faviconUrl and preserves nulls", () => {
  const now = 1_700_000_000_000;
  const signed = signArticleCardImages({ imageUrl: REMOTE, faviconUrl: null }, SECRET, now);
  assert.equal(signed.faviconUrl, null);
  assert.ok(signed.imageUrl);
  const params = new URL(signed.imageUrl, "https://coeus.invalid").searchParams;
  assert.equal(
    verifyPreviewImageUrl(
      params.get("url"),
      Number(params.get("expires")),
      params.get("signature"),
      SECRET,
      now,
    ),
    true,
  );
});
