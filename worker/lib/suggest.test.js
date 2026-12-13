import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cleanSuggestionTitle,
  resetSuggestCorpus,
  suggestQueries,
} from "./suggest.js";

test("suggestQueries requires at least 2 characters", () => {
  resetSuggestCorpus();
  assert.deepEqual(suggestQueries("t"), []);
  assert.deepEqual(suggestQueries(""), []);
});

test("tomate suggests produce-style phrases and demotes extracto", () => {
  resetSuggestCorpus();
  const texts = suggestQueries("tomate").map((s) => s.text.toLowerCase());
  assert.ok(texts.length >= 3);
  assert.ok(texts.some((t) => t.includes("perita") || t.includes("santa cruz") || t.includes("tomate")));
  const extractoIdx = texts.findIndex((t) => t.includes("extracto"));
  const plainIdx = texts.findIndex(
    (t) => t.includes("perita") || t.includes("santa cruz") || /^tomate/.test(t),
  );
  assert.ok(plainIdx >= 0);
  if (extractoIdx >= 0) assert.ok(plainIdx < extractoIdx);
});

test("prefix match ranks leche before unrelated", () => {
  resetSuggestCorpus();
  const texts = suggestQueries("leche").map((s) => s.text.toLowerCase());
  assert.ok(texts.some((t) => t.includes("leche")));
  assert.ok(texts.every((t) => t.includes("leche")));
});

test("limit caps results", () => {
  resetSuggestCorpus();
  assert.ok(suggestQueries("a", { limit: 3 }).length <= 3);
  // "ar" should still return something from arroz/etc.
  const n = suggestQueries("ar", { limit: 5 }).length;
  assert.ok(n >= 1 && n <= 5);
});

test("popular DB extras merge without displacing catalog", () => {
  resetSuggestCorpus();
  const withExtra = suggestQueries("tomate", {
    limit: 8,
    extra: [
      {
        text: "tomate perita especial mercado",
        norm: "tomate perita especial mercado",
        source: "popular",
        hit_count: 40,
      },
    ],
  });
  const texts = withExtra.map((s) => s.text.toLowerCase());
  assert.ok(texts.some((t) => t.includes("perita especial") || t.includes("perita")));
  assert.ok(withExtra.some((s) => s.source === "popular" || s.source === "alias" || s.source === "catalog"));
});

test("cleanSuggestionTitle filters garbage", () => {
  assert.equal(cleanSuggestionTitle(""), null);
  assert.equal(cleanSuggestionTitle("ab"), null);
  assert.ok(cleanSuggestionTitle("Tomate Perita x kg"));
  assert.equal(cleanSuggestionTitle("12345-67890"), null);
  const long = "a ".repeat(40).trim();
  assert.equal(cleanSuggestionTitle(long), null);
});
