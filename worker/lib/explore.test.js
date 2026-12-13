import assert from "node:assert/strict";
import { test } from "node:test";
import { isRelatedOffer, exploreRelevance, mapPool } from "./explore.js";
import { exploreSearchQueries } from "./synonyms.js";

test("mapPool respects concurrency and preserves order", async () => {
  let inflight = 0;
  let peak = 0;
  const started = [];
  const settled = await mapPool([10, 20, 30, 40, 50], 2, async (n, i) => {
    started.push(i);
    inflight++;
    peak = Math.max(peak, inflight);
    await new Promise((r) => setTimeout(r, 15));
    inflight--;
    return n * 2;
  });
  assert.equal(peak, 2);
  assert.deepEqual(
    settled.map((r) => (r.status === "fulfilled" ? r.value : null)),
    [20, 40, 60, 80, 100],
  );
  assert.equal(settled.filter((r) => r.status === "fulfilled").length, 5);
});

test("mapPool captures rejections per item", async () => {
  const settled = await mapPool(["ok", "bad", "ok2"], 3, async (x) => {
    if (x === "bad") throw new Error("boom");
    return x;
  });
  assert.equal(settled[0].status, "fulfilled");
  assert.equal(settled[1].status, "rejected");
  assert.equal(settled[2].status, "fulfilled");
  assert.equal(settled[2].value, "ok2");
});

test("exploreSearchQueries prefers tomate kg / tomate for x kilo", () => {
  const qs = exploreSearchQueries("tomate x kilo");
  assert.ok(qs[0] === "tomate kg" || qs.includes("tomate kg"));
  assert.ok(qs.includes("tomate"));
  assert.ok(qs.indexOf("tomate kg") < qs.indexOf("tomate x kilo") || qs[0] === "tomate kg");
});

test("isRelatedOffer keeps kg tomatoes and drops extractos for tomate x kilo", () => {
  const q = "tomate x kilo";
  assert.ok(isRelatedOffer(q, "GENERAL TOMATE SANTA CRUZ X KG"));
  assert.ok(isRelatedOffer(q, "TOMATE SANTA CRUZ POR KILO"));
  assert.equal(isRelatedOffer(q, "EXTRACTO DE TOMATE BON GUSTO 70GR"), false);
  assert.equal(isRelatedOffer(q, "Puré de tomate Norte 210 gramos"), false);
});

test("exploreRelevance ranks kg tomato above extracto", () => {
  const q = "tomate x kilo";
  const kg = exploreRelevance(q, "TOMATE SANTA CRUZ POR KILO");
  const paste = exploreRelevance(q, "EXTRACTO DE TOMATE BON GUSTO 70GR");
  assert.ok(kg > paste);
});

test("isRelatedOffer rejects bicarbonato for carbón / carbon", () => {
  assert.equal(isRelatedOffer("carbon", "BICARBONATO DE SODIO ARCOR 500G"), false);
  assert.equal(isRelatedOffer("carbón", "BICARBONATO DE SODIO"), false);
  assert.equal(isRelatedOffer("carbon vegetal", "BICARBONATO LA PARAGUAYA 1KG"), false);
  assert.ok(isRelatedOffer("carbon", "CARBON VEGETAL X KG"));
  assert.ok(isRelatedOffer("carbón vegetal", "CARBON VEGETAL BOLSA 3KG"));
});

test("isRelatedOffer rejects salsa for sal and majao for ajo", () => {
  assert.equal(isRelatedOffer("sal", "SALSA DE TOMATE HELLMANNS 340G"), false);
  assert.ok(isRelatedOffer("sal", "SAL FINA DOS ANCLAS 1KG"));
  assert.equal(isRelatedOffer("ajo", "MAJAO TRADICIONAL X KG"), false);
  assert.ok(isRelatedOffer("ajo", "AJO EN MALLA X 3 UND"));
});
