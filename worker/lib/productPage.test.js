import assert from "node:assert/strict";
import { test } from "node:test";
import {
  externalIdFromUrl,
  extractProductTitle,
  extractProductPriceGs,
  parseProductPageOffer,
} from "./productPage.js";
import { sanitizePreferUrls } from "./explore.js";

test("externalIdFromUrl prefers numeric SKU in path", () => {
  assert.equal(
    externalIdFromUrl("stock", "https://stock.com.py/products/78343-huevos.aspx"),
    "78343",
  );
});

test("extractProductTitle strips store suffix", () => {
  const html = `<html><head><meta property="og:title" content="COCA COLA 2L | Stock"></head></html>`;
  assert.match(extractProductTitle(html), /coca cola 2l/i);
});

test("extractProductPriceGs reads Gs label", () => {
  const html = `<div class="price-label">Gs. 15.900</div>`;
  assert.equal(extractProductPriceGs(html), 15900);
});

test("parseProductPageOffer builds explore candidate", () => {
  const html = `
    <html><head><meta property="og:title" content="Yerba Pajarito 1kg - Superseis"></head>
    <body><span class="price">Gs. 28.500</span>
    <img src="https://www.superseis.com.py/img/yerba.jpg"></body></html>`;
  const offer = parseProductPageOffer(
    "superseis",
    "https://www.superseis.com.py/producto/yerba-pajarito-1kg",
    html,
  );
  assert.ok(offer);
  assert.equal(offer.store_id, "superseis");
  assert.equal(offer.price_gs, 28500);
  assert.match(offer.name, /pajarito/i);
  assert.equal(offer.from_google, true);
});

test("sanitizePreferUrls drops foreign hosts", () => {
  const out = sanitizePreferUrls([
    { store_id: "stock", url: "https://stock.com.py/products/1", name: "A", price_gs: 1000 },
    { store_id: "stock", url: "https://phishing.test/x", name: "B", price_gs: 1000 },
    { store_id: "nope", url: "https://stock.com.py/products/2", name: "C", price_gs: 1000 },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].store_id, "stock");
});
