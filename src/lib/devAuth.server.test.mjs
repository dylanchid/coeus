import test from "node:test";
import assert from "node:assert/strict";

function restoreEnv(snapshot) {
  for (const key of ["E2E_TEST_LOGIN", "VERCEL_ENV", "NODE_ENV"]) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
}

function snapshotEnv() {
  return {
    E2E_TEST_LOGIN: process.env.E2E_TEST_LOGIN,
    VERCEL_ENV: process.env.VERCEL_ENV,
    NODE_ENV: process.env.NODE_ENV,
  };
}

test("e2eTestOverridesEnabled is off on Vercel preview and production when E2E_TEST_LOGIN=1", async () => {
  const before = snapshotEnv();
  const { e2eTestOverridesEnabled } = await import("./devAuth.server.ts");
  const { e2eNotionFetchOrUndefined } = await import("./destinations/e2eNotionFetch.server.ts");
  try {
    process.env.E2E_TEST_LOGIN = "1";
    process.env.NODE_ENV = "development";

    process.env.VERCEL_ENV = "preview";
    assert.equal(e2eTestOverridesEnabled(), false);
    assert.equal(e2eNotionFetchOrUndefined(), undefined);

    process.env.VERCEL_ENV = "production";
    assert.equal(e2eTestOverridesEnabled(), false);
    assert.equal(e2eNotionFetchOrUndefined(), undefined);

    delete process.env.VERCEL_ENV;
    assert.equal(e2eTestOverridesEnabled(), true);
    assert.equal(typeof e2eNotionFetchOrUndefined(), "function");
  } finally {
    restoreEnv(before);
  }
});