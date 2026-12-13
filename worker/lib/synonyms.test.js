import assert from "node:assert/strict";
import { test } from "node:test";
import {
  expandSearchQueries,
  exploreSearchQueries,
  buildRecallQueries,
  fuzzyIncludes,
  tokenCoveredBy,
  expandBrandSpellings,
  levenshtein,
} from "./synonyms.js";
import {
  brandCompatible,
  guessBrandAliasesFromTitle,
  matchScore,
} from "./price.js";

test("poliengi fuzzy-matches polyengui", () => {
  assert.ok(fuzzyIncludes("queso crema polyengui sin lactosa", "poliengi"));
  assert.ok(levenshtein("poliengi", "poliengui") <= 2);
  assert.ok(expandBrandSpellings("poliengi").includes("polyengui"));
});

test("guessBrandAliasesFromTitle recovers misspelled Polyengui", () => {
  const aliases = guessBrandAliasesFromTitle("queso crema sin lactosa poliengi");
  assert.ok(aliases.some((a) => /polyengui|poliengui|poliengi/i.test(a)));
});

test("brandCompatible accepts typo brand vs correct listing", () => {
  assert.ok(
    brandCompatible("QUESO CREMA POLYENGUI DESLACTOSADO 290G", ["poliengi", "polyengui"]),
  );
});

test("matchScore treats sin lactosa ≈ deslactosada", () => {
  const q = "queso crema sin lactosa polyengui";
  const c = "Queso crema Polyengui deslactosado 290 g";
  assert.ok(matchScore(q, c) >= 0.6);
  assert.ok(tokenCoveredBy("lactosa", c));
});

test("expandSearchQueries includes synonym and brand fixes", () => {
  const qs = expandSearchQueries("queso crema sin lactosa poliengi");
  assert.ok(qs.length >= 2);
  const joined = qs.join(" | ");
  assert.match(joined, /polyengui|poliengui/);
  assert.match(joined, /deslactosad|sin lactosa/);
});

test("expandSearchQueries prioritizes short Los Colonos recall queries", () => {
  const qs = expandSearchQueries("Yogurt Los Colonos Sin Lactosa Arandano de 190 gr.");
  assert.ok(qs.some((q) => /^los colonos arandano$/.test(q) || q === "los colonos arandano"));
  assert.ok(qs.some((q) => q.includes("los colonos") && q.includes("sin lactosa")));
  // Short recall queries should appear before the full long title
  const shortIdx = qs.findIndex((q) => q === "los colonos arandano");
  const longIdx = qs.findIndex((q) => q.includes("190"));
  assert.ok(shortIdx >= 0);
  assert.ok(longIdx < 0 || shortIdx < longIdx);
});

test("buildRecallQueries keeps deslactosada for Casa Rica-style catalogs", () => {
  const recall = buildRecallQueries("LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT");
  assert.ok(recall.some((q) => q.includes("la serenisima") && q.includes("deslactosada")));
  assert.ok(recall.some((q) => q.includes("la serenisima") && q.includes("sin lactosa")));
  assert.ok(recall.some((q) => q.includes("leche") && q.includes("deslactosada")));
});

test("exploreSearchQueries puts short Serenísima forms before the long title", () => {
  const qs = exploreSearchQueries("LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT");
  const shortIdx = qs.findIndex(
    (q) => q.includes("deslactosada") && q.includes("serenisima") && !q.includes("1l bot"),
  );
  const longIdx = qs.findIndex((q) => q.includes("1l bot"));
  assert.ok(shortIdx >= 0, `missing short deslactosada query in ${qs.join(" | ")}`);
  assert.ok(longIdx < 0 || shortIdx < longIdx);
});

test("exploreSearchQueries maps x kilo to kg and head noun", () => {
  const qs = exploreSearchQueries("tomate x kilo");
  assert.ok(qs.includes("tomate kg"));
  assert.ok(qs.includes("tomate"));
});

test("tokenCoveredBy requires whole words (carbon ≠ bicarbonato, sal ≠ salsa)", () => {
  assert.equal(tokenCoveredBy("carbon", "bicarbonato de sodio"), false);
  assert.equal(tokenCoveredBy("carbon", "CARBON VEGETAL X KG"), true);
  assert.equal(tokenCoveredBy("carbón", "BICARBONATO ARCOR 500G"), false);
  assert.equal(tokenCoveredBy("sal", "salsa de tomate"), false);
  assert.equal(tokenCoveredBy("sal", "SAL FINA CELUSAL 1KG"), true);
  assert.equal(tokenCoveredBy("ajo", "majao traditional"), false);
  assert.equal(tokenCoveredBy("ajo", "AJO EN MALLA X 3"), true);
  assert.ok(tokenCoveredBy("tomate", "TOMATES SANTA CRUZ KG"));
});
