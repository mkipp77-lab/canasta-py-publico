import assert from "node:assert/strict";
import { test } from "node:test";
import { extractDattamaxPrice, parseDattamaxHtml } from "./dattamax.js";

test("extractDattamaxPrice prefers ins sale over del list price", () => {
  const block = `
    <span class="price">
      <del><span class="amount">₲. 8.200</span></del>
      <ins><span class="amount">₲. 7.600</span></ins>
      <span class="amount"> </span>
    </span>
  `;
  assert.equal(extractDattamaxPrice(block), 7600);
});

test("extractDattamaxPrice skips empty ins placeholder", () => {
  const block = `
    <span class="price">
      <ins><span class="amount"></span></ins>
      <span class="amount">₲. 23.200</span>
    </span>
  `;
  assert.equal(extractDattamaxPrice(block), 23200);
});

test("parseDattamaxHtml reads San Cayetano sale card", () => {
  const html = `
<div class="product">
  <a href="tomate-perita-x-kilo-18-p12428" class="ecommercepro-LoopProduct-link">
    <span class="onsaleoferta"><span class="ecommercepro-Price-amount amount">OFERTA</span></span>
    <img alt="TOMATE PERITA X KILO(18)..">
    <span class="price">
      <del><span class="amount">₲. 8.200</span></del>
      <ins><span class="amount">₲. 7.600</span></ins>
      <span class="amount"> </span>
    </span>
    <h2 class="ecommercepro-loop-product__title">TOMATE PERITA X KILO(18)..</h2>
  </a>
  <a class="button add_to_cart_button" data-product_id="12428" data-product_price="8200.00"></a>
</div>
`;
  const offers = parseDattamaxHtml(html, "https://www.sancayetano.com.py");
  assert.equal(offers.length, 1);
  assert.equal(offers[0].external_id, "12428");
  assert.equal(offers[0].price_gs, 7600);
  assert.match(offers[0].name, /TOMATE PERITA/i);
});
