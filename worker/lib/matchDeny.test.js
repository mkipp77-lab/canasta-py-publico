import assert from "node:assert/strict";
import test from "node:test";
import { offerDenyKey, productDenyScope, isOfferDenied } from "./matchDeny.js";

test("offerDenyKey prefers external id", () => {
  assert.equal(offerDenyKey("stock", "136584", "LECHE X"), "stock:id:136584");
});

test("offerDenyKey falls back to normalized name", () => {
  const k = offerDenyKey("stock", "", "LECHE LV CRECIMIENTO 200ML TREBOL TETRA");
  assert.match(k, /^stock:name:/);
  assert.ok(k.includes("crecimiento"));
});

test("isOfferDenied matches id or name key", () => {
  const denied = new Set([
    offerDenyKey("stock", "136584", ""),
    offerDenyKey("casarica", "", "OTRO PRODUCTO"),
  ]);
  assert.equal(
    isOfferDenied({ store_id: "stock", external_id: "136584", name: "x" }, denied),
    true,
  );
  assert.equal(
    isOfferDenied({ store_id: "stock", external_id: "999", name: "LECHE OK" }, denied),
    false,
  );
  assert.equal(
    isOfferDenied({ store_id: "casarica", name: "Otro Producto" }, denied),
    true,
  );
});

test("productDenyScope normalizes", () => {
  assert.equal(
    productDenyScope("LECHE CHOCOLATADA TREBOL 200ML"),
    productDenyScope("leche  chocolatada trebol 200ml"),
  );
});
