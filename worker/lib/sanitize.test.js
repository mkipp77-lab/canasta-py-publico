import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sanitizeQuery,
  sanitizeSlugs,
  safeHttpUrl,
  safeStoreOfferUrl,
  sanePriceGs,
  extractHtmlImageUrl,
  formatGs,
  STORE_URL_HOSTS,
} from "./sanitize.js";

test("sanitizeQuery strips controls and truncates", () => {
  assert.equal(sanitizeQuery("  leche\u0000 entera  "), "leche entera");
  assert.equal(sanitizeQuery("a".repeat(100), 10).length, 10);
});

test("sanitizeSlugs keeps safe ids only", () => {
  assert.deepEqual(sanitizeSlugs(["Leche-1L", "../x", "arroz-5kg", "arroz-5kg"]), [
    "leche-1l",
    "arroz-5kg",
  ]);
});

test("safeHttpUrl rejects non-http", () => {
  assert.equal(safeHttpUrl("javascript:alert(1)"), null);
  assert.ok(safeHttpUrl("https://stock.com.py/x"));
});

test("STORE_URL_HOSTS covers all 10 live stores", () => {
  assert.deepEqual(
    Object.keys(STORE_URL_HOSTS).sort(),
    [
      "arete",
      "biggie",
      "casarica",
      "fortis",
      "losjardines",
      "salemma",
      "sancayetano",
      "stock",
      "superseis",
      "supermas",
    ].sort(),
  );
});

test("safeStoreOfferUrl allows store hosts and rejects others", () => {
  assert.ok(safeStoreOfferUrl("stock", "https://stock.com.py/products/1"));
  assert.ok(safeStoreOfferUrl("superseis", "https://www.superseis.com.py/p/1"));
  assert.ok(safeStoreOfferUrl("salemma", "https://salemmaonline.com.py/producto/x"));
  assert.ok(safeStoreOfferUrl("fortis", "https://www.fortis.com.py/p/1"));
  assert.ok(safeStoreOfferUrl("biggie", "https://app.biggie.com.py/p/1"));
  assert.equal(safeStoreOfferUrl("stock", "https://evil.example/phish"), null);
  assert.equal(safeStoreOfferUrl("stock", "https://stock.com.py.evil.example/x"), null);
  assert.equal(safeStoreOfferUrl("casarica", "https://user:pass@casarica.com.py/x"), null);
  assert.equal(safeStoreOfferUrl("unknown", "https://stock.com.py/x"), null);
});

test("sanePriceGs bounds", () => {
  assert.equal(sanePriceGs(7500), 7500);
  assert.equal(sanePriceGs(50), null);
  assert.equal(sanePriceGs(99_000_000), null);
});

test("extractHtmlImageUrl prefers data-src and skips placeholders", () => {
  const lazy = extractHtmlImageUrl(
    `<img class="lazy" src="" data-src="https://cdn.example.com/p.jpg" alt="x">`,
  );
  assert.equal(lazy, "https://cdn.example.com/p.jpg");
  assert.equal(
    extractHtmlImageUrl(`<img src="/App_Themes/Stock/images/prod-error.png">`, "https://stock.com.py"),
    null,
  );
  assert.equal(
    extractHtmlImageUrl(`<img src="/images/thumbs/1.png">`, "https://stock.com.py"),
    "https://stock.com.py/images/thumbs/1.png",
  );
});

test("extractHtmlImageUrl resolves path-relative data-src (Areté/San Cayetano)", () => {
  const url = extractHtmlImageUrl(
    `<img class="wp-post-image lazy" data-src="userfiles/images/productos/448/abc.jpg" src="">`,
    "https://www.arete.com.py",
  );
  assert.equal(url, "https://www.arete.com.py/userfiles/images/productos/448/abc.jpg");
});

test("extractHtmlImageUrl skips prod-error then uses later thumb", () => {
  const url = extractHtmlImageUrl(
    `<img src="/App_Themes/Stock/images/prod-error.png"><img src="/images/thumbs/0161556_500.png">`,
    "https://stock.com.py",
  );
  assert.equal(url, "https://stock.com.py/images/thumbs/0161556_500.png");
});

test("formatGs", () => {
  assert.match(formatGs(12500), /12/);
});
