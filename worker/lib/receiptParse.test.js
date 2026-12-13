import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyReceiptCode,
  parseReceiptQty,
  parseReceiptPrice,
  parseReceiptTextLine,
  parseReceiptOcrText,
  coalesceReceiptOcrLines,
  countReceiptCodeHints,
  extractReceiptLinesFromCodeChunks,
  extractReceiptLinesFromColumnarOcr,
  isLikelyReceiptProductCode,
  isPlaceholderReceiptName,
  looksLikeColumnarReceiptOcr,
  lineTotalsCoherent,
  mergeReceiptLineLists,
  receiptSearchQuery,
  detectPackPromo,
} from "./receiptParse.js";
import {
  marketLineTotalGs,
  lineSavingsGs,
  pickReceiptMatch,
  packMismatch,
  buildLineMatchPatch,
} from "./receiptMatch.js";
import {
  receiptQuotaForSubscription,
  receiptAccessOk,
  RECEIPT_QUOTA_TRIAL,
  RECEIPT_QUOTA_PAID,
  RECEIPT_MAX_LINES_TRIAL,
  RECEIPT_MAX_LINES_PAID,
} from "./receipts.js";


test("classifyReceiptCode ean13 vs internal", () => {
  assert.equal(classifyReceiptCode("7840005012362"), "ean13");
  assert.equal(classifyReceiptCode("20561"), "internal");
  assert.equal(classifyReceiptCode("abc"), "unknown");
});

test("parseReceiptQty nested weight and bare grams", () => {
  const a = parseReceiptQty("1 (580 Gr.)");
  assert.equal(a.sold_by, "weight");
  assert.equal(a.qty, 1);
  assert.equal(a.weight_g, 580);

  const b = parseReceiptQty("10 (590 Gr.)");
  assert.equal(b.weight_g, 590);
  assert.equal(b.qty, 10);

  // Stock tickets use PY thousands dots inside grams: 1.119 Gr. → 1119 g
  const dotted = parseReceiptQty("3 (1.119 Gr.)");
  assert.equal(dotted.sold_by, "weight");
  assert.equal(dotted.qty, 3);
  assert.equal(dotted.weight_g, 1119);

  const c = parseReceiptQty("1000 Gr.");
  assert.equal(c.sold_by, "weight");
  assert.equal(c.weight_g, 1000);

  const d = parseReceiptQty("30");
  assert.equal(d.sold_by, "unit");
  assert.equal(d.qty, 30);
});

test("parseReceiptPrice detects per-kg", () => {
  const a = parseReceiptPrice("Gs. 24.150 el KG.");
  assert.equal(a.per_kg, true);
  assert.equal(a.unit_price_gs, 24150);

  const b = parseReceiptPrice("Gs. 1.550");
  assert.equal(b.per_kg, false);
  assert.equal(b.unit_price_gs, 1550);
});

test("parseReceiptTextLine unit and weight rows", () => {
  const unit = parseReceiptTextLine(
    "7840005012362 LECHE TREBOL UAT CRECIMIENTO 200ML Gs. 1.550 30 Gs. 46.500",
  );
  assert.ok(unit);
  assert.equal(unit.code_kind, "ean13");
  assert.match(String(unit.name_raw), /LECHE TREBOL/i);
  assert.equal(unit.unit_price_gs, 1550);
  assert.equal(unit.qty, 30);
  assert.equal(unit.subtotal_gs, 46500);
  assert.equal(unit.sold_by, "unit");
  assert.equal(lineTotalsCoherent(unit), true);

  const weight = parseReceiptTextLine(
    "20561 UVA ROSADA BRAS. Gs. 24.150 el KG. 1 (580 Gr.) Gs. 14.007",
  );
  assert.ok(weight);
  assert.equal(weight.code_kind, "internal");
  assert.equal(weight.sold_by, "weight");
  assert.equal(weight.weight_g, 580);
  assert.equal(weight.unit_price_gs, 24150);
  assert.equal(weight.subtotal_gs, 14007);
  assert.equal(lineTotalsCoherent(weight), true);
});

test("parseReceiptOcrText extracts multiple lines and skips headers", () => {
  const ocr = [
    "CÓDIGO PRODUCTO PRECIO CANT. SUBTOTAL",
    "7794440338822 ESPONJA VIRULANA MULTIUSO PACKX3 Gs. 7.250 1 Gs. 7.250",
    "7840005012362 LECHE TREBOL UAT CRECIMIENTO 200ML Gs. 1.550 30 Gs. 46.500",
    "20561 UVA ROSADA BRAS. Gs. 24.150 el KG. 1 (580 Gr.) Gs. 14.007",
    "SUBTOTAL (SIN VARIACIÓN) Gs. 863.803",
    "PRODUCTOS CON VARIACIÓN",
    "21052 LIMON TAHITI NACIONAL Gs. 2.850 1000 Gr. Gs. 2.850",
  ].join("\n");

  const parsed = parseReceiptOcrText(ocr);
  assert.ok(parsed.lines.length >= 4);
  assert.ok(parsed.paid_total_gs > 50000);
  const pack = parsed.lines.find((l) => /VIRULANA/i.test(String(l.name_raw)));
  assert.ok(pack?.meta?.pack?.has_pack);
});

// Datos inventados: ningún identificador ni total de un ticket real.
test("recibo sintético: lee nombres, cantidades y total", () => {
  const ocr = [
    "SUPERMERCADO DE PRUEBA",
    "88011 ARROZ DEMO Gs. 3.500 1 Gs. 3.500",
    "88012 LECHE DEMO Gs. 6.000 2 Gs. 12.000",
    "TOTAL Gs. 15.500",
  ].join("\n");
  const parsed = parseReceiptOcrText(ocr);
  assert.ok(parsed.lines.some((line) => /ARROZ/i.test(String(line.name_raw))));
  assert.ok(parsed.lines.some((line) => /LECHE/i.test(String(line.name_raw))));
  assert.equal(Number(parsed.paid_total_gs), 15500);
});

test("mergeReceiptLineLists prefers named priced rows over placeholders", () => {
  const merged = mergeReceiptLineLists(
    [
      {
        code: "7794440333622",
        name_raw: "Producto 7794440333622",
        name_norm: "producto 7794440333622",
        subtotal_gs: 0,
        weak: true,
      },
    ],
    [
      {
        code: "7794440333622",
        name_raw: "ESPONJA VIRULANA MULTIUSO PACKX3",
        name_norm: "esponja virulana",
        subtotal_gs: 7250,
      },
    ],
  );
  assert.equal(merged.length, 1);
  assert.match(String(merged[0].name_raw), /ESPONJA/i);
  assert.equal(Number(merged[0].subtotal_gs), 7250);
});

test("coalesceReceiptOcrLines merges wrapped product rows", () => {
  const wrapped = [
    "7794440338822 ESPONJA VIRULANA",
    "MULTIUSO PACKX3 Gs. 7.250 1 Gs. 7.250",
    "7840005012362 LECHE TREBOL UAT",
    "CRECIMIENTO 200ML Gs. 1.550 30 Gs. 46.500",
  ].join("\n");
  const merged = coalesceReceiptOcrLines(wrapped);
  assert.equal(merged.split("\n").length, 2);
  const parsed = parseReceiptOcrText(wrapped);
  assert.equal(parsed.lines.length, 2);
  assert.match(String(parsed.lines[0].name_raw), /VIRULANA/i);
});

test("parseReceiptTextLine accepts rows without Gs. prefix", () => {
  const row = parseReceiptTextLine("7794440338822 ESPONJA VIRULANA PACKX3 7.250 1 7.250");
  assert.ok(row);
  assert.equal(row.unit_price_gs, 7250);
  assert.equal(row.subtotal_gs, 7250);
});

test("receiptSearchQuery strips promo wording", () => {
  const q = receiptSearchQuery("ROLLO DE COCINA ELITE MULTIUSO PAGUE 2 LLEVE 3");
  assert.ok(!/pague/i.test(q));
  assert.match(q, /ELITE/i);
});

test("detectPackPromo and packMismatch", () => {
  const p = detectPackPromo("ESPONJA VIRULANA MULTIUSO PACKX3");
  assert.equal(p.has_pack, true);
  assert.equal(p.pack_n, 3);
  assert.equal(packMismatch("ESPONJA VIRULANA PACKX3", "ESPONJA VIRULANA UNIDAD"), true);
  assert.equal(packMismatch("LECHE 200ML", "LECHE TREBOL 200ML"), false);
});

test("marketLineTotalGs and lineSavingsGs", () => {
  assert.equal(
    marketLineTotalGs({ sold_by: "unit", qty: 30 }, 2250),
    67500,
  );
  assert.equal(
    marketLineTotalGs({ sold_by: "weight", weight_g: 580 }, 27800),
    Math.round(0.58 * 27800),
  );
  // Paid less than market → savings 0
  assert.equal(lineSavingsGs(46500, 67500), 0);
  assert.equal(lineSavingsGs(20000, 15000), 5000);
});

test("pickReceiptMatch marks pack mismatch as needs_review", () => {
  const pick = pickReceiptMatch(
    "ESPONJA VIRULANA MULTIUSO PACKX3",
    [
      {
        name: "Esponja Virulana Multiuso",
        store_id: "casarica",
        external_id: "1",
        price_gs: 2900,
        relevance: 0.9,
      },
    ],
    { sold_by: "unit", name_raw: "ESPONJA VIRULANA MULTIUSO PACKX3" },
  );
  assert.equal(pick.status, "needs_review");
  assert.equal(pick.reason, "pack_mismatch");
});

test("buildLineMatchPatch computes savings", () => {
  const line = { sold_by: "unit", qty: 2, subtotal_gs: 20000 };
  const patch = buildLineMatchPatch(
    line,
    {
      status: "matched",
      score: 0.8,
      best: {
        name: "Producto X",
        store_id: "arete",
        external_id: "9",
        price_gs: 8000,
      },
      top: [],
    },
    { best_price_gs: 8000, best_store_id: "arete" },
  );
  assert.equal(patch.market_line_total_gs, 16000);
  assert.equal(patch.savings_gs, 4000);
  assert.equal(patch.match_status, "matched");
});

test("receipt entitlement quotas", () => {
  assert.equal(receiptAccessOk({ has_access: true }), true);
  assert.equal(receiptAccessOk({ has_access: false }), false);

  const trial = receiptQuotaForSubscription({ status: "trialing", has_access: true });
  assert.equal(trial.monthly, RECEIPT_QUOTA_TRIAL);
  assert.equal(trial.max_lines, RECEIPT_MAX_LINES_TRIAL);

  const paid = receiptQuotaForSubscription({
    status: "active",
    has_access: true,
    current_period_end: new Date(Date.now() + 86400000).toISOString(),
  });
  assert.equal(paid.monthly, RECEIPT_QUOTA_PAID);
  assert.equal(paid.max_lines, RECEIPT_MAX_LINES_PAID);
});
