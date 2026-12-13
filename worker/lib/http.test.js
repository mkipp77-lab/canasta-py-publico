import assert from "node:assert/strict";
import { test } from "node:test";
import {
  corsHeaders,
  secretsEqual,
  authorizeCronSecret,
  assetCacheControl,
} from "./http.js";

test("corsHeaders only allows listed origins", () => {
  const env = { CORS_ORIGINS: "https://canastapy.com,https://www.canastapy.com" };
  const ok = corsHeaders(new Request("https://canastapy.com/api/health", {
    headers: { Origin: "https://canastapy.com" },
  }), env);
  assert.equal(ok["Access-Control-Allow-Origin"], "https://canastapy.com");
  assert.equal(ok["Access-Control-Allow-Headers"], "Content-Type, Authorization");
  assert.ok(!String(ok["Access-Control-Allow-Headers"]).includes("X-Cron-Secret"));

  const evil = corsHeaders(new Request("https://canastapy.com/api/health", {
    headers: { Origin: "https://evil.example" },
  }), env);
  assert.equal(evil["Access-Control-Allow-Origin"], undefined);

  const unset = corsHeaders(new Request("https://canastapy.com/api/health", {
    headers: { Origin: "https://evil.example" },
  }), { CORS_ORIGINS: "" });
  assert.equal(unset["Access-Control-Allow-Origin"], undefined);
});

test("secretsEqual is true only for identical non-empty strings", async () => {
  assert.equal(await secretsEqual("abc", "abc"), true);
  assert.equal(await secretsEqual("abc", "abd"), false);
  assert.equal(await secretsEqual("", ""), false);
  assert.equal(await secretsEqual("x", ""), false);
});

test("authorizeCronSecret accepts header only", async () => {
  const env = { CRON_SECRET: "s3cret-value-long" };
  const viaHeader = new Request("https://canastapy.com/internal/ingest", {
    method: "POST",
    headers: { "X-Cron-Secret": "s3cret-value-long" },
  });
  assert.equal(await authorizeCronSecret(viaHeader, env), true);

  const viaQuery = new Request("https://canastapy.com/internal/feedback/export?secret=s3cret-value-long");
  assert.equal(await authorizeCronSecret(viaQuery, env), false);

  const wrong = new Request("https://canastapy.com/internal/ingest", {
    method: "POST",
    headers: { "X-Cron-Secret": "nope" },
  });
  assert.equal(await authorizeCronSecret(wrong, env), false);
});

test("assetCacheControl keeps HTML uncached and versions long-lived", () => {
  assert.equal(assetCacheControl("/"), "no-store");
  assert.equal(assetCacheControl("/index.html"), "no-store");
  assert.equal(assetCacheControl("/sw.js"), "no-cache");
  assert.equal(assetCacheControl("/manifest.webmanifest"), "no-cache");
  assert.equal(
    assetCacheControl("/styles.css", "https://www.canastapy.com/styles.css?v=76"),
    "public, max-age=31536000, immutable",
  );
  assert.equal(
    assetCacheControl("/img/canasta-py-logo-720.webp"),
    "public, max-age=31536000, immutable",
  );
  assert.equal(
    assetCacheControl("/fonts/mulish-700-latin.woff2"),
    "public, max-age=31536000, immutable",
  );
  assert.equal(
    assetCacheControl("/mylist.js", "https://www.canastapy.com/mylist.js"),
    "public, max-age=604800, stale-while-revalidate=2592000",
  );
});
