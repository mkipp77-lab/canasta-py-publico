import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SUPPORT_TURNSTILE_ACTION,
  normalizeTurnstileToken,
  verifyTurnstileToken,
} from "./turnstile.js";

test("normalizeTurnstileToken trims", () => {
  assert.equal(normalizeTurnstileToken("  abc  "), "abc");
  assert.equal(normalizeTurnstileToken(""), "");
  assert.equal(normalizeTurnstileToken(null), "");
});

test("verifyTurnstileToken requires secret", async () => {
  const result = await verifyTurnstileToken({}, "token-value", {
    expectedAction: SUPPORT_TURNSTILE_ACTION,
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(result.reason, "missing_secret");
});

test("verifyTurnstileToken requires token", async () => {
  const result = await verifyTurnstileToken(
    { TURNSTILE_SECRET_KEY: "test-secret" },
    "   ",
    { expectedAction: SUPPORT_TURNSTILE_ACTION },
  );
  assert.equal(result.ok, false);
  assert.equal(result.status, 400);
  assert.equal(result.reason, "missing_token");
});

test("verifyTurnstileToken rejects failed siteverify", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async (url, init) => {
    called = true;
    assert.match(String(url), /siteverify/);
    assert.equal(init.method, "POST");
    const body = String(init.body);
    assert.match(body, /secret=test-secret/);
    assert.match(body, /response=bad-token/);
    assert.doesNotMatch(body, /test-secret.*test-secret/); // not duplicated oddly
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: false, "error-codes": ["invalid-input-response"] }),
    };
  };
  try {
    const result = await verifyTurnstileToken(
      { TURNSTILE_SECRET_KEY: "test-secret" },
      "bad-token",
      { expectedAction: SUPPORT_TURNSTILE_ACTION, remoteip: "1.2.3.4" },
    );
    assert.equal(called, true);
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
    assert.equal(result.reason, "failed");
    assert.deepEqual(result.codes, ["invalid-input-response"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("verifyTurnstileToken rejects unexpected action", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      action: "canasta-auth",
      hostname: "canastapy.com",
    }),
  });
  try {
    const result = await verifyTurnstileToken(
      { TURNSTILE_SECRET_KEY: "test-secret" },
      "good-token",
      { expectedAction: SUPPORT_TURNSTILE_ACTION },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "bad_action");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("verifyTurnstileToken rejects unexpected hostname", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      success: true,
      action: SUPPORT_TURNSTILE_ACTION,
      hostname: "evil.example",
    }),
  });
  try {
    const result = await verifyTurnstileToken(
      { TURNSTILE_SECRET_KEY: "test-secret" },
      "good-token",
      { expectedAction: SUPPORT_TURNSTILE_ACTION },
    );
    assert.equal(result.ok, false);
    assert.equal(result.reason, "bad_hostname");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("verifyTurnstileToken succeeds with action and hostname", async () => {
  const originalFetch = globalThis.fetch;
  let remoteipSent = false;
  globalThis.fetch = async (_url, init) => {
    remoteipSent = String(init.body).includes("remoteip=9.9.9.9");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        action: SUPPORT_TURNSTILE_ACTION,
        hostname: "www.canastapy.com",
      }),
    };
  };
  try {
    const result = await verifyTurnstileToken(
      { TURNSTILE_SECRET_KEY: "test-secret" },
      "good-token",
      { expectedAction: SUPPORT_TURNSTILE_ACTION, remoteip: "9.9.9.9" },
    );
    assert.equal(remoteipSent, true);
    assert.equal(result.ok, true);
    assert.equal(result.action, SUPPORT_TURNSTILE_ACTION);
    assert.equal(result.hostname, "www.canastapy.com");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
