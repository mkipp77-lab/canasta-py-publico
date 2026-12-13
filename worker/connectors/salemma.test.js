import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSalemmaHtml } from "../connectors/salemma.js";

const SAMPLE = `
<div class="divproduct  text-left">
  <div class="pimg">
    <img src="https://salemmaonline.com.py/assets/images/no-seleccionado.svg" alt="No seleccionado" class="oncart">
    <a href="https://salemmaonline.com.py/producto/caneca-270-ml-paraguay">
      <picture>
        <img src="https://salemmaonline.com.py/products/7891361851591.png?v=3" alt="7891361851591" class="imgprodts">
      </picture>
    </a>
  </div>
  <h6 class="pprice">Gs. 21.400</h6>
  <h6 class="ptitle">OXFORD</h6>
  <a class="apsubtitle" href="https://salemmaonline.com.py/producto/caneca-270-ml-paraguay">TAZA PARAGUAY X 270ML</a>
  <form class="productsListForm" action="https://salemmaonline.com.py/carrito" method="POST">
    <input type="hidden" name="id" value="36099">
    <input type="hidden" name="name" value="TAZA PARAGUAY X 270ML">
    <input type="hidden" name="price" value="21400.00">
  </form>
</div>
<div class="divproduct  text-left">
  <a href="https://salemmaonline.com.py/producto/fideos-mono-x-500g">
    <img src="https://salemmaonline.com.py/products/111.png" alt="x">
  </a>
  <h6 class="ptitle">MONO</h6>
  <form class="productsListForm">
    <input type="hidden" name="id" value="59254">
    <input type="hidden" name="name" value="FIDEOS MOÑO X 500G">
    <input type="hidden" name="price" value="6000.00">
  </form>
</div>
`;

test("parseSalemmaHtml extracts id, name+brand, price, url, image", () => {
  const offers = parseSalemmaHtml(SAMPLE);
  assert.equal(offers.length, 2);

  const a = offers[0];
  assert.equal(a.external_id, "36099");
  assert.equal(a.price_gs, 21400);
  assert.match(a.url, /producto\/caneca-270-ml-paraguay/);
  assert.equal(a.name, "OXFORD TAZA PARAGUAY X 270ML");
  assert.match(a.image_url || "", /products\/7891361851591/);

  const b = offers[1];
  assert.equal(b.external_id, "59254");
  assert.equal(b.price_gs, 6000);
  assert.equal(b.name, "MONO FIDEOS MOÑO X 500G");
});

test("parseSalemmaHtml skips cards without id/price", () => {
  const empty = parseSalemmaHtml(`<div class="divproduct"><a href="https://salemmaonline.com.py/producto/x">x</a></div>`);
  assert.equal(empty.length, 0);
});
