import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  fetchValidatedHttps,
  fetchValidatedHttpsWithRedirects,
  isUnsafeIp,
  OutboundResponseTooLargeError,
  UnsafeOutboundUrlError,
} from "./safeOutboundFetch.server.ts";

async function withServer(handler, run) {
  const directory = await mkdtemp(join(tmpdir(), "coeus-https-"));
  const keyPath = join(directory, "key.pem");
  const certPath = join(directory, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath, "-out", certPath, "-subj", "/CN=localhost", "-days", "1"], { stdio: "ignore" });
  const server = createServer({ key: await readFile(keyPath), cert: await readFile(certPath) }, handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const prior = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  try {
    await run(new URL(`https://localhost:${port}`));
  } finally {
    if (prior === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prior;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(directory, { recursive: true, force: true });
  }
}

test("fetchValidatedHttps reads a real HTTPS response inside its byte limit", async () => {
  await withServer((_request, response) => response.end("hello"), async (url) => {
    const response = await fetchValidatedHttps(url, "127.0.0.1", 4, {}, 5);
    assert.equal(await response.text(), "hello");
  });
});

test("fetchValidatedHttps with maxBytes 0 returns headers and a discarded body", async () => {
  await withServer((_request, response) => {
    response.setHeader("x-frame-options", "DENY");
    response.end("a body that the caller never needs");
  }, async (url) => {
    const response = await fetchValidatedHttps(url, "127.0.0.1", 4, { method: "GET" }, 0);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(await response.text(), "");
  });
});

test("fetchValidatedHttps aborts a real streaming response once its byte limit is exceeded", async () => {
  await withServer((_request, response) => {
    response.write("1234");
    response.end("5678");
  }, async (url) => {
    await assert.rejects(() => fetchValidatedHttps(url, "127.0.0.1", 4, {}, 4), OutboundResponseTooLargeError);
  });
});

test("isUnsafeIp blocks NAT64, 6to4, Teredo, and dotted IPv4-mapped private addresses (F-30/F-39)", () => {
  for (const unsafe of [
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:169.254.169.254",
    "64:ff9b::7f00:1",
    "64:ff9b::10.0.0.1",
    "64:ff9b:1::8.8.8.8",
    "2002:7f00:0001::1",
    "2002:0a00:0001::1",
    "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
  ]) {
    assert.equal(isUnsafeIp(unsafe), true, `expected ${unsafe} to be unsafe`);
  }
  for (const safe of [
    "::ffff:93.184.216.34",
    "64:ff9b::5db8:d822",
    "2002:5db8:d822::1",
    "2606:4700:4700::1111",
  ]) {
    assert.equal(isUnsafeIp(safe), false, `expected ${safe} to be safe`);
  }
});

test("fetchValidatedHttpsWithRedirects re-validates redirect targets and blocks unsafe hops", async () => {
  const resolve = async (hostname) => {
    if (hostname === "public.example") return [{ address: "93.184.216.34", family: 4 }];
    if (hostname === "internal.example") return [{ address: "127.0.0.1", family: 4 }];
    return [];
  };
  await assert.rejects(
    () =>
      fetchValidatedHttpsWithRedirects("https://public.example/start", {
        resolve,
        fetcher: async () =>
          new Response(null, { status: 302, headers: { location: "https://internal.example/secret" } }),
      }),
    UnsafeOutboundUrlError,
  );
});
