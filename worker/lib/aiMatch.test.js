import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAiPickId, softFilterOffers, passesHardGate } from "./aiMatch.js";

test("parseAiPickId reads JSON id", () => {
  assert.equal(parseAiPickId('{"id": 2}'), 2);
  assert.equal(parseAiPickId('Sure\n{"id": null}\n'), null);
  assert.equal(parseAiPickId('{"id": 1, "ok": false}'), null);
  assert.equal(parseAiPickId("id: 1"), null);
});

test("softFilterOffers keeps brand/size but leaves variant choice to AI", () => {
  const soft = softFilterOffers(
    "pasta dental colgate 90 g",
    [
      { name: "Crema dental Colgate Total 90 gramos", price_gs: 19150 },
      { name: "Pasta dental Colgate Bicarbonato 90GR", price_gs: 18600 },
      { name: "Shampoo Sedal 650 ml", price_gs: 24000 },
      { name: "Crema dental Colgate 140 gramos", price_gs: 23900 },
    ],
    ["colgate"],
    ["colgate"],
  );
  assert.equal(soft.length, 2);
  assert.ok(soft.every((o) => /colgate/i.test(o.name) && /90/i.test(o.name)));
});

test("passesHardGate rejects eggs/pasta confusion", () => {
  assert.equal(
    passesHardGate(
      "huevos docena 12 unidades",
      { name: "FIDEO ANITA SPAGHETTINI AL HUEVO 400GR" },
      { requiredTokens: ["huevos"] },
    ),
    false,
  );
});
