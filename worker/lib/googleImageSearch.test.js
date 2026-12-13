import assert from "node:assert/strict";
import { test } from "node:test";
import {
  storeIdFromUrl,
  parseGeminiJsonObject,
  normalizeGoogleStoreLinks,
  extractGroundingUrls,
  sniffImageMime,
} from "./googleImageSearch.js";

test("storeIdFromUrl maps PY supermarket hosts", () => {
  assert.equal(storeIdFromUrl("https://www.stock.com.py/products/123-coca.aspx"), "stock");
  assert.equal(storeIdFromUrl("https://superseis.com.py/producto/x"), "superseis");
  assert.equal(storeIdFromUrl("https://salemmaonline.com.py/producto/yerba"), "salemma");
  assert.equal(storeIdFromUrl("https://amazon.com/dp/x"), null);
});

test("parseGeminiJsonObject accepts fenced JSON", () => {
  const obj = parseGeminiJsonObject(`\`\`\`json
{"query":"Coca Cola 2L","offers":[{"store":"stock","url":"https://stock.com.py/products/1","name":"Coca 2L","price_gs":12000}]}
\`\`\``);
  assert.equal(obj.query, "Coca Cola 2L");
  assert.equal(obj.offers.length, 1);
});

test("normalizeGoogleStoreLinks keep allowlisted product URLs only", () => {
  const links = normalizeGoogleStoreLinks(
    [
      {
        store: "stock",
        url: "https://www.stock.com.py/products/99-coca-cola-2l.aspx",
        name: "Coca Cola 2L",
        price_gs: 15000,
      },
      {
        store: "stock",
        // Gemini-style invented path (no /products/ID) — must drop.
        url: "https://www.stock.com.py/cafe-soluble-melitta-tradicional-frasco-200g/p",
        name: "Melitta fake",
        price_gs: 39000,
      },
      { store: "stock", url: "https://evil.example/phish", name: "nope", price_gs: 1 },
      { store: "casarica", url: "https://www.casarica.com.py/", name: "home", price_gs: null },
    ],
    [
      "https://www.superseis.com.py/producto/coca-cola-2l",
      "https://www.superseis.com.py/search?q=coca",
      "https://google.com/search?q=x",
    ],
  );
  assert.equal(links.length, 2);
  assert.ok(links.some((l) => l.store_id === "stock" && l.price_gs === 15000));
  assert.ok(links.some((l) => l.store_id === "superseis" && /producto/.test(l.url)));
  assert.ok(!links.some((l) => /melitta-tradicional-frasco/i.test(l.url)));
});

test("extractGroundingUrls reads groundingMetadata chunks", () => {
  const urls = extractGroundingUrls({
    candidates: [
      {
        groundingMetadata: {
          groundingChunks: [
            { web: { uri: "https://stock.com.py/products/1" } },
            { web: { uri: "https://casarica.com.py/p/2" } },
          ],
        },
      },
    ],
  });
  assert.deepEqual(urls, [
    "https://stock.com.py/products/1",
    "https://casarica.com.py/p/2",
  ]);
});

test("sniffImageMime detects jpeg/png", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]).buffer;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;
  assert.equal(sniffImageMime(jpeg), "image/jpeg");
  assert.equal(sniffImageMime(png), "image/png");
});
