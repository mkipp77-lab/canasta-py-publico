import assert from "node:assert/strict";
import { test } from "node:test";
import {
  visionTokens,
  tokenOverlapScore,
  captionToQuery,
  mergeVisionSignals,
  labelsToQuery,
  isPromptEcho,
  parseGoogleVisionResponse,
  buildNvidiaVisionPrompt,
  isWeakPackagingQuery,
  resolvedNameTrusted,
  titleSufficientForMatch,
} from "./imageSearch.js";

test("visionTokens keeps brand/product words", () => {
  const toks = visionTokens("Polyengui queso crema sin lactosa 290g");
  assert.ok(toks.some((t) => t.includes("poly") || t.includes("poli")));
  assert.ok(toks.includes("queso") || toks.includes("crema"));
});

test("tokenOverlapScore links similar OCR labels", () => {
  const a = visionTokens("serenisima leche zero lactosa 1l");
  const b = visionTokens("la serenisima leche deslactosada 1 litro");
  assert.ok(tokenOverlapScore(a, b) >= 0.3);
});

test("captionToQuery strips filler", () => {
  assert.match(captionToQuery("This image shows Coca Cola 2L bottle"), /coca/i);
});

test("captionToQuery extracts VLM bold / after-es answers", () => {
  assert.match(
    captionToQuery("El producto de supermercado en la imagen es: **Caramelos de goma**."),
    /caramelo|goma/i,
  );
  assert.doesNotMatch(
    captionToQuery("El producto de supermercado en la imagen es: **Caramelos de goma**."),
    /supermercado|imagen/i,
  );
  assert.match(
    captionToQuery("El producto es **El Corte Inglés gominolas surtidas**"),
    /corte|gominola/i,
  );
  assert.equal(
    captionToQuery("en la imagen es caramelos de goma"),
    "caramelos de goma",
  );
});

test("mergeVisionSignals prefers logo + OCR", () => {
  const q = mergeVisionSignals({
    logos: ["La Serenísima"],
    ocrText: "LECHE ZERO LACTOSA\n1 Litro",
  });
  assert.match(q, /seren/i);
});

test("mergeVisionSignals skips adjustable grinder cap noise for Carmencita salt", () => {
  const q = mergeVisionSignals({
    logos: ["Carmencita"],
    ocrText: [
      "adjustable grinder",
      "Carmencita",
      "Sal",
      "ROSA DEL HIMALAYA",
      "molinillo",
      "DOBLE MOLIENDA",
      "PESO NETO 3.88 OZ. (110g)",
    ].join("\n"),
  });
  assert.match(q, /carmencita/i);
  assert.match(q, /sal|rosa|himalaya|molinillo/i);
  assert.doesNotMatch(q, /adjustable|justable|grinder/i);
  assert.doesNotMatch(q, /doble molienda/i);
});

test("mergeVisionSignals prefers Vivo Protein Berries over marketing claims", () => {
  const q = mergeVisionSignals({
    logos: ["VIVO"],
    ocrText: [
      "Casa Rica",
      "Vivo",
      "PROTEIN",
      "SABOR BERRIES",
      "Solo 9 INGREDIENTES",
      "Apto para VEGANOS",
      "15g PROTEINAS",
      "ORIGEN VEGETAL",
      "CONT. NETO 40g | 1.4oz",
      "Barra con Proteinas, Cacao y Cranberries",
    ].join("\n"),
  });
  assert.match(q, /^vivo\b/i);
  assert.match(q, /protein|barra/i);
  assert.match(q, /berr/i);
  assert.doesNotMatch(q, /veganos|solo 9|casa rica/i);
});

test("mergeVisionSignals keeps logo brand even with sparse OCR", () => {
  const q = mergeVisionSignals({
    logos: ["VIVO"],
    ocrText: "PROTEIN\nSABOR BERRIES\n40g | 1.4oz",
  });
  assert.match(q, /^vivo\b/i);
  assert.match(q, /berries|protein/i);
  assert.match(q, /40g/i);
  assert.doesNotMatch(q, /\b1\b/);
});

test("mergeVisionSignals recovers brand from first OCR line when logo score missing", () => {
  const q = mergeVisionSignals({
    logos: [],
    ocrText: "Vivo\nPROTEIN\nSABOR BERRIES\n40g | 1.4oz",
  });
  assert.match(q, /^vivo\b/i);
  assert.match(q, /berries|protein/i);
});

test("resolvedNameTrusted rejects OCR junk like hc 13", () => {
  const title = "Yogurt sin lactosa sabor arándano pote Los Colonos 190 ml";
  assert.equal(resolvedNameTrusted("hc 13 190 ml", title), false);
  assert.equal(resolvedNameTrusted("HC13", title), false);
  assert.equal(
    resolvedNameTrusted("Yogur Los Colonos sin lactosa arandano 190ml", title),
    true,
  );
});

test("resolvedNameTrusted rejects tomate 2kg over SANTA CRUZ title", () => {
  const title = "TOMATE SANTA CRUZ KG";
  assert.equal(resolvedNameTrusted("tomate 2kg", title), false);
  assert.equal(resolvedNameTrusted("tomate 2 kg", title), false);
  assert.equal(titleSufficientForMatch(title), true);
  assert.equal(
    resolvedNameTrusted("Tomate Santa Cruz por kilo", title),
    true,
  );
});

test("labelsToQuery maps apple labels to manzana", () => {
  assert.equal(
    labelsToQuery([
      { description: "Food", score: 0.95 },
      { description: "Fruit", score: 0.92 },
      { description: "Apple", score: 0.9 },
      { description: "Produce", score: 0.88 },
    ]),
    "manzana",
  );
  assert.equal(
    labelsToQuery([
      { description: "Fruit", score: 0.94 },
      { description: "Apple", score: 0.91 },
      { description: "Red", score: 0.72 },
    ]),
    "manzana roja",
  );
  assert.equal(
    labelsToQuery([{ description: "Red apple", score: 0.87 }]),
    "manzana roja",
  );
  assert.equal(
    labelsToQuery([{ description: "Green apple", score: 0.8 }]),
    "manzana verde",
  );
});

test("isPromptEcho detects LLaVA instruction copy", () => {
  assert.equal(
    isPromptEcho(
      "Mirá el envase del producto de supermercado. Priorizá el LOGO",
    ),
    true,
  );
  assert.equal(
    isPromptEcho("Identificá el producto de supermercado en la imagen"),
    true,
  );
  assert.equal(isPromptEcho("manzana roja"), false);
  // Normal VLM answers that mention "producto/imagen" are NOT echoes.
  assert.equal(
    isPromptEcho(
      "El producto de supermercado en la imagen es **Golosinas** de **frutilla**.",
    ),
    false,
  );
});

test("parseGoogleVisionResponse falls back to labels when OCR empty", () => {
  const parsed = parseGoogleVisionResponse({
    responses: [
      {
        labelAnnotations: [
          { description: "Apple", score: 0.91 },
          { description: "Fruit", score: 0.88 },
        ],
      },
    ],
  });
  assert.deepEqual(
    parsed.labels.map((l) => l.description),
    ["Apple", "Fruit"],
  );
  assert.equal(labelsToQuery(parsed.labels), "manzana");
});

test("buildNvidiaVisionPrompt includes OCR/logo hints", () => {
  const p = buildNvidiaVisionPrompt({
    logos: ["Carmencita"],
    ocrText: "Sal rosa\n110g",
    labelQuery: "manzana roja",
  });
  assert.match(p, /Carmencita/);
  assert.match(p, /110g|Sal rosa/i);
  assert.match(p, /manzana roja/);
  assert.match(p, /supermercado|marca/i);
});

test("isWeakPackagingQuery flags OCR junk and diet-stamp queries", () => {
  assert.equal(
    isWeakPackagingQuery("resivas gluten sin find el corte jingle s"),
    true,
  );
  assert.equal(isWeakPackagingQuery("gluten goma sin el corte ingles"), true);
  assert.equal(isWeakPackagingQuery("carmencita sal rosa himalaya 110g"), false);
  assert.equal(isWeakPackagingQuery("vivo protein berries 40g"), false);
  assert.equal(
    isWeakPackagingQuery("caramelos de goma de la marca el corte"),
    false,
  );
});
