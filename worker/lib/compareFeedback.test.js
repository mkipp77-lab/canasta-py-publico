import assert from "node:assert/strict";
import { test } from "node:test";
import { isValidShareId, sharePublicUrl } from "./shareLinks.js";
import { buildBadComparisonEmailMessage } from "./compareFeedback.js";

test("share helpers used by bad-comparison resolve stay valid", () => {
  assert.equal(isValidShareId("x7k2m9"), true);
  assert.equal(sharePublicUrl("AbC123", "https://canastapy.com"), "https://canastapy.com/c/abc123");
});

test("buildBadComparisonEmailMessage includes origin IP and product context", () => {
  const msg = buildBadComparisonEmailMessage({
    product_name: "Leche entera 1L",
    search_query: "leche",
    compare: "superseis:123",
    share_id: "abc123",
    share_url: "https://canastapy.com/c/abc123",
    bad_id: "uuid-1",
    ip: "190.128.1.50",
    country: "PY",
    cf_ray: "abc-ASU",
    user_agent: "Mozilla/5.0 Test",
    created_at: "2026-07-23T12:00:00.000Z",
    seed: {
      store_id: "superseis",
      external_id: "123",
      name: "Leche entera 1L",
      price_gs: 9000,
    },
    matches: [
      {
        store_id: "superseis",
        store_name: "Superseis",
        name: "Leche entera 1L",
        price_gs: 9000,
        external_id: "123",
        url: "https://example.com/a",
        is_source: true,
      },
      {
        store_id: "stock",
        store_name: "Stock",
        name: "Leche otra",
        price_gs: 8500,
        external_id: "999",
        is_source: false,
      },
    ],
    missing: [{ store_id: "fortis", store_name: "Fortis", status: "no_match" }],
  });

  assert.match(msg, /IP: 190\.128\.1\.50/);
  assert.match(msg, /País \(CF\): PY/);
  assert.match(msg, /CF-Ray: abc-ASU/);
  assert.match(msg, /User-Agent: Mozilla\/5\.0 Test/);
  assert.match(msg, /Nombre: Leche entera 1L/);
  assert.match(msg, /Share URL: https:\/\/canastapy\.com\/c\/abc123/);
  assert.match(msg, /\[Superseis\].*\[fuente\]/);
  assert.match(msg, /Fortis: no_match/);
});

test("buildBadComparisonEmailMessage falls back when origin meta is missing", () => {
  const msg = buildBadComparisonEmailMessage({
    product_name: "Yerba",
  });
  assert.match(msg, /IP: unknown/);
  assert.match(msg, /País \(CF\): \(n\/a\)/);
  assert.match(msg, /Nombre: Yerba/);
  assert.match(msg, /\(sin matches\)/);
});
