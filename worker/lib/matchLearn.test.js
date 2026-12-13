import assert from "node:assert/strict";
import test from "node:test";
import {
  extractTokenConflicts,
  learnedCompatible,
  significantTokens,
} from "./matchLearn.js";

test("significantTokens drops stopwords and short noise", () => {
  const t = significantTokens("LECHE CHOCOLATADA TREBOL 200ML");
  assert.ok(t.includes("chocolatada"));
  assert.ok(t.includes("trebol"));
  assert.ok(!t.includes("leche"));
  assert.ok(!t.includes("200ml") && !t.includes("ml"));
});

test("extractTokenConflicts finds chocolatada vs crecimiento", () => {
  const pairs = extractTokenConflicts(
    "LECHE CHOCOLATADA TREBOL 200ML",
    "LECHE LV CRECIMIENTO 200ML TREBOL TETRA",
  );
  assert.ok(pairs.some((p) => p.require === "chocolatada" && p.forbid === "crecimiento"));
});

test("learnedCompatible blocks crecimiento when query wants chocolatada", () => {
  const conflicts = [{ require: "chocolatada", forbid: "crecimiento" }];
  assert.equal(
    learnedCompatible(
      "LECHE CHOCOLATADA TREBOL 200ML",
      "LECHE LV CRECIMIENTO 200ML TREBOL TETRA",
      conflicts,
    ),
    false,
  );
  assert.equal(
    learnedCompatible(
      "LECHE CHOCOLATADA TREBOL 200ML",
      "LECHE CHOCOLATADA TREBOL 200 ML",
      conflicts,
    ),
    true,
  );
});
