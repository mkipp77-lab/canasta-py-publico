/**
 * Regression cases from real CanastaPY compare failures.
 * Keeps brand/flavor/line gates + recall queries + Vision junk rejection honest.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  typeCompatible,
  brandCompatible,
  guessBrandAliasesFromTitle,
  sizesCompatible,
  matchScore,
} from "./price.js";
import { softFilterOffers, passesHardGate } from "./aiMatch.js";
import { expandSearchQueries, buildRecallQueries } from "./synonyms.js";
import { resolvedNameTrusted } from "./imageSearch.js";

const COLONOS_ARANDANO =
  "Yogurt sin lactosa sabor arándano pote Los Colonos 190 ml";
const COLONOS_HIPER =
  "YOGUR LOS COLONOS HIPERPROTEICO FRUTOS ROJOS 190GR";

const WRONG_COLONOS = [
  "BEBIDA LACTEA LOS COLONOS SABOR VAINILLA 140G",
  "FLAN SABOR VAINILLA LOS COLONOS 120GR POT",
  "Yoghurt vainilla semidescremado sin lactosa Lactolanda 190 ml",
  "Yogurt Los Colonos Dietetico sabor Vainilla de 200 gr.",
];

const RIGHT_ARANDANO = [
  "YOGHURT S/LACT ARANDANO LOS COLONOS 190G",
  "YOGUR LOS COLONOS SIN LACTOSA ARANDANO 190GR",
  "Yogurt Los Colonos Sin Lactosa Arandano de 190 gr.",
  "YOGHURT SIN LACTOSA ARANDANO LOS COLONOS 190 GR",
  "YOGUR SIN LACTOSA ARANDANO LOS COLONOS 190GR.",
];

test("regression: refuse wrong Los Colonos dairy SKUs", () => {
  for (const bad of WRONG_COLONOS) {
    assert.equal(
      typeCompatible(COLONOS_ARANDANO, bad) && typeCompatible(COLONOS_HIPER, bad),
      false,
      `should reject: ${bad}`,
    );
  }
});

test("regression: accept same Los Colonos sin lactosa arándano across stores", () => {
  const aliases = guessBrandAliasesFromTitle(COLONOS_ARANDANO);
  assert.ok(aliases.some((a) => /colonos/i.test(a)));
  for (const good of RIGHT_ARANDANO) {
    assert.equal(typeCompatible(COLONOS_ARANDANO, good), true, good);
    assert.equal(brandCompatible(good, aliases), true, good);
    assert.equal(sizesCompatible(COLONOS_ARANDANO, good), true, good);
    assert.ok(matchScore(COLONOS_ARANDANO, good) >= 0.55, `${good} score`);
    assert.equal(
      passesHardGate(COLONOS_ARANDANO, { name: good }, { brandAliases: aliases }),
      true,
      good,
    );
  }
});

test("regression: softFilter keeps Stock S/LACT and drops Lactolanda", () => {
  const aliases = guessBrandAliasesFromTitle(COLONOS_ARANDANO);
  const soft = softFilterOffers(
    COLONOS_ARANDANO,
    [
      { name: "Yoghurt vainilla semidescremado sin lactosa Lactolanda 190 ml", price_gs: 2950 },
      { name: "YOGHURT S/LACT ARANDANO LOS COLONOS 190G", price_gs: 3500 },
      { name: "FLAN SABOR VAINILLA LOS COLONOS 120GR POT", price_gs: 3100 },
      { name: "Yogurt Los Colonos Sin Lactosa Arandano de 190 gr.", price_gs: 3500 },
    ],
    aliases,
    null,
    [],
  );
  assert.ok(soft.length >= 1);
  assert.ok(soft.every((o) => /colonos/i.test(o.name)));
  assert.ok(soft.every((o) => !/lactolanda/i.test(o.name)));
  assert.ok(soft.every((o) => !/\bflan\b/i.test(o.name)));
});

test("regression: recall queries lead with short brand+flavor", () => {
  const qs = expandSearchQueries(COLONOS_ARANDANO);
  assert.ok(qs[0] === "los colonos arandano" || qs.includes("los colonos arandano"));
  const recall = buildRecallQueries(COLONOS_ARANDANO);
  assert.ok(recall.some((q) => q.includes("los colonos") && q.includes("arandano")));
  assert.ok(recall.some((q) => q.includes("sin lactosa")));
});

test("regression: Vision junk must not replace the picked title", () => {
  assert.equal(resolvedNameTrusted("hc 13 190 ml", COLONOS_ARANDANO), false);
  assert.equal(resolvedNameTrusted("HC 13", COLONOS_ARANDANO), false);
  assert.equal(
    resolvedNameTrusted("Yogur Los Colonos sin lactosa arandano 190 ml", COLONOS_ARANDANO),
    true,
  );
});

test("regression: hiperproteico frutos rojos ≠ vainilla / flan / bebida", () => {
  assert.equal(typeCompatible(COLONOS_HIPER, WRONG_COLONOS[0]), false);
  assert.equal(typeCompatible(COLONOS_HIPER, WRONG_COLONOS[1]), false);
  assert.equal(
    typeCompatible(COLONOS_HIPER, "Yogur Los Colonos Hiperproteico Frutos Rojos 190g"),
    true,
  );
});

/** Real thumbs-down: share sg4f5d / bad ae9f92e3 — Stock 293367 deslactosada. */
const SERENISIMA_DESLACT =
  "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT";

test("regression: deslactosada ≠ descremada (sg4f5d Fortis/Superseis)", () => {
  const wrong = [
    "Leche descremada uht la serenisima 1 L",
    "Leche descremada larga vida en botella La Serenísima 1 litro",
    "LECHE LA SERENISIMA DESCREMADA CARTON UAT 1L",
    "LECHE UAT LA SERENISIMA DESCREMADA FCH BOTELLA 1L",
  ];
  for (const bad of wrong) {
    assert.equal(typeCompatible(SERENISIMA_DESLACT, bad), false, `should reject: ${bad}`);
    assert.equal(
      passesHardGate(SERENISIMA_DESLACT, { name: bad }, {
        brandAliases: guessBrandAliasesFromTitle(SERENISIMA_DESLACT),
      }),
      false,
      `hard gate should reject: ${bad}`,
    );
  }

  const right = [
    "LECHE LA SERENISIMA UAT DESLACTOSADA BOTELLA 1LT",
    "LECHE LA SERENISIMA DESLACTOSADA EN BOTELLA 1LT.",
    "LA SERENISIMA LECHE LA SEREN DESLACTOSADA 0% BT X 1 LT",
    "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT",
  ];
  const aliases = guessBrandAliasesFromTitle(SERENISIMA_DESLACT);
  for (const good of right) {
    assert.equal(typeCompatible(SERENISIMA_DESLACT, good), true, good);
    assert.equal(sizesCompatible(SERENISIMA_DESLACT, good), true, good);
    assert.equal(
      passesHardGate(SERENISIMA_DESLACT, { name: good }, { brandAliases: aliases }),
      true,
      good,
    );
  }

  // Vice versa: skim seed must not match lactose-free-only
  assert.equal(
    typeCompatible(
      "Leche descremada uht la serenisima 1 L",
      "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT",
    ),
    false,
  );
  // Both attrs on candidate is fine for a skim seed
  assert.equal(
    typeCompatible(
      "Leche descremada uht la serenisima 1 L",
      "Leche deslactosada descremada la serenisima 1 L",
    ),
    true,
  );
});

test("regression: tomate santa cruz variants pass soft filter", () => {
  const q = "TOMATE SANTA CRUZ KG";
  assert.equal(
    guessBrandAliasesFromTitle(q).some((a) => /fanta/i.test(a)),
    false,
    "must not invent Fanta from Santa",
  );
  const soft = softFilterOffers(
    q,
    [
      { name: "TOMATE SANTA CRUZ POR KILO", price_gs: 14950 },
      { name: "Tomate perita-santacruz x kg.", price_gs: 14950 },
      { name: "TOMATE STA CRUZ X KG", price_gs: 16950 },
      { name: "Tomate santa cruz por kilo", price_gs: 15950 },
      { name: "Pure de tomate 210 gramos", price_gs: 5000 },
      { name: "Gaseosa Fanta 2 litros", price_gs: 9000 },
    ],
    guessBrandAliasesFromTitle(q).length ? guessBrandAliasesFromTitle(q) : null,
    null,
    [],
  );
  assert.ok(soft.length >= 3, `soft=${soft.map((o) => o.name).join(" | ")}`);
  assert.ok(soft.every((o) => /tomate/i.test(o.name)));
  assert.ok(soft.every((o) => /santa|sta\s*cruz|santacruz/i.test(o.name)));
  assert.ok(!soft.some((o) => /pure|fanta/i.test(o.name)));
});
