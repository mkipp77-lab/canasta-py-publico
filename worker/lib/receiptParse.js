/**
 * Deterministic supermarket receipt OCR → structured lines (Paraguay Gs.).
 * Handles digital table tickets: CÓDIGO · PRODUCTO · PRECIO · CANT. · SUBTOTAL
 * and weight rows like `1 (580 Gr.)` / `Gs. 24.150 el KG.`.
 */

import { normalizeText, parseGs } from "./price.js";

/** Strip promo / noise tokens for explore queries (keep size/pack cues). */
const PROMO_STRIP =
  /\b(pague\s*\d+\s*lleve\s*\d+|oferta|promo(cion)?|descuento|ahorra)\b/gi;

/**
 * Classify product code: EAN-13 vs store-internal PLU.
 * @param {string|null|undefined} code
 * @returns {'ean13'|'internal'|'unknown'}
 */
export function classifyReceiptCode(code) {
  const c = String(code || "").replace(/\D/g, "");
  if (/^\d{13}$/.test(c)) return "ean13";
  if (/^\d{4,8}$/.test(c)) return "internal";
  return "unknown";
}

/**
 * Parse a weight amount. Grams use PY thousands dots (`1.119` → 1119);
 * kilograms stay decimal (`0,580` / `0.580` → 0.58 kg).
 * @param {string} raw
 * @param {string} unit
 * @returns {number|null} grams
 */
function parseWeightToGrams(raw, unit) {
  const u = String(unit || "").toLowerCase();
  const num = String(raw || "").trim();
  if (!num) return null;
  let amount;
  if (u.startsWith("kg")) {
    amount = Number(num.replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return Math.round(amount * 1000);
  }
  // Grams: `1.119` / `2.097` are thousands-separated integers on Stock tickets.
  if (/^\d{1,3}(?:\.\d{3})+$/.test(num)) {
    amount = Number(num.replace(/\./g, ""));
  } else {
    amount = Number(num.replace(",", "."));
  }
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round(amount);
}

/**
 * Parse quantity cell: `30` | `1 (580 Gr.)` | `3 (1.119 Gr.)` | `1000 Gr.` | `0,580`
 * @param {string} raw
 * @returns {{ qty: number|null, weight_g: number|null, sold_by: 'unit'|'weight' }}
 */
export function parseReceiptQty(raw) {
  const s = String(raw || "").trim();
  if (!s) return { qty: null, weight_g: null, sold_by: "unit" };

  // `1 (580 Gr.)` or `10 (590 Gr.)` or `3 (1.119 Gr.)`
  const nested = s.match(
    /^(\d+(?:[.,]\d+)?)\s*\(\s*(\d+(?:[.,]\d+)?)\s*(gr|g|kg|gramos?)\.?\s*\)$/i,
  );
  if (nested) {
    const pieces = Number(String(nested[1]).replace(",", "."));
    const grams = parseWeightToGrams(nested[2], nested[3]);
    return {
      qty: Number.isFinite(pieces) ? pieces : 1,
      weight_g: grams,
      sold_by: "weight",
    };
  }

  // Bare weight: `1000 Gr.` / `1.119 Gr.` / `0.580 kg`
  const bare = s.match(/^(\d+(?:[.,]\d+)?)\s*(gr|g|kg|gramos?)\.?$/i);
  if (bare) {
    return {
      qty: 1,
      weight_g: parseWeightToGrams(bare[1], bare[2]),
      sold_by: "weight",
    };
  }

  const n = Number(s.replace(",", ".").replace(/[^\d.]/g, ""));
  if (Number.isFinite(n) && n > 0) {
    return { qty: n, weight_g: null, sold_by: "unit" };
  }
  return { qty: null, weight_g: null, sold_by: "unit" };
}

/**
 * Parse price cell; detect per-kg.
 * @param {string} raw
 * @returns {{ unit_price_gs: number|null, per_kg: boolean }}
 */
export function parseReceiptPrice(raw) {
  const s = String(raw || "").trim();
  const per_kg = /\bel\s*kg\.?\b/i.test(s) || /\b\/\s*kg\b/i.test(s);
  const unit_price_gs = parseGs(s);
  return { unit_price_gs, per_kg };
}

/**
 * Build a short explore query from a receipt product name.
 * @param {string} name
 * @returns {string}
 */
export function receiptSearchQuery(name) {
  let s = String(name || "")
    .replace(PROMO_STRIP, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Keep pack cues (PACKX3) — useful for needs_review later.
  const words = s.split(/\s+/).filter(Boolean).slice(0, 10);
  return words.join(" ").slice(0, 120);
}

/**
 * Detect pack / promo mismatch risk in product name.
 * @param {string} name
 * @returns {{ has_pack: boolean, has_promo: boolean, pack_n: number|null }}
 */
export function detectPackPromo(name) {
  const n = normalizeText(name);
  const pack = n.match(/\bpack\s*[x×]\s*(\d+)\b/) || n.match(/\bx\s*(\d+)\b/);
  const has_promo = /pague\s*\d+\s*lleve\s*\d+|lleve\s*\d+\s*pague\s*\d+/.test(n);
  return {
    has_pack: Boolean(pack),
    has_promo,
    pack_n: pack ? Number(pack[1]) : null,
  };
}

/**
 * Validate qty × unit ≈ subtotal (±2% or ±50 Gs).
 * Weight rows: (weight_g/1000) × unit_price ≈ subtotal.
 * @param {{ sold_by?: string, qty?: number|null, weight_g?: number|null, unit_price_gs?: number|null, subtotal_gs?: number|null }} line
 * @returns {boolean}
 */
export function lineTotalsCoherent(line) {
  const unit = Number(line.unit_price_gs);
  const sub = Number(line.subtotal_gs);
  if (!Number.isFinite(unit) || unit <= 0 || !Number.isFinite(sub) || sub <= 0) {
    return false;
  }
  let expected;
  if (line.sold_by === "weight" && line.weight_g) {
    expected = (Number(line.weight_g) / 1000) * unit;
  } else {
    const q = Number(line.qty);
    if (!Number.isFinite(q) || q <= 0) return false;
    expected = q * unit;
  }
  const tol = Math.max(50, expected * 0.02);
  return Math.abs(expected - sub) <= tol;
}

/**
 * Try to parse one OCR text line into a receipt row.
 * @param {string} textLine
 * @returns {Record<string, unknown>|null}
 */
export function parseReceiptTextLine(textLine) {
  const raw = String(textLine || "").replace(/\s+/g, " ").trim();
  if (!raw || raw.length < 8) return null;

  // Skip headers / footers / section titles.
  const upper = raw.toUpperCase();
  if (
    /^(C[OÓ]DIGO|PRODUCTO|PRECIO|CANT|SUBTOTAL|TOTAL|FACTURA|RUC|TIMBRADO)/.test(upper) ||
    /PRODUCTOS?\s+CON\s+VARIACI[OÓ]N/.test(upper) ||
    /SUBTOTAL\s*\(/.test(upper)
  ) {
    return null;
  }

  // Leading code (EAN or PLU). Reject weight-only leftovers like `1000 Gr. …`.
  const codeMatch = raw.match(/^(\d{4,14})\b/);
  if (!codeMatch) return null;
  const code = codeMatch[1];
  const rest = raw.slice(codeMatch[0].length).trim();
  if (/^(gr|g|kg|gramos?)\b/i.test(rest) && !/\bGs\.?\s*/i.test(rest.slice(0, 12))) {
    return null;
  }

  // Collect Gs. amounts from the right.
  const moneyRe = /Gs\.?\s*[\d.]+(?:\s*el\s*KG\.?)?/gi;
  const moneyHits = [...rest.matchAll(moneyRe)];

  let unitRaw = "";
  let subRaw = "";
  let mid = rest;

  if (moneyHits.length >= 2) {
    const first = moneyHits[0];
    const last = moneyHits[moneyHits.length - 1];
    unitRaw = first[0];
    subRaw = last[0];
    // Name = between code and first price; qty = between first and last price.
    const namePart = rest.slice(0, first.index).trim();
    const afterUnit = rest.slice(first.index + first[0].length, last.index).trim();
    mid = afterUnit;
    const name = namePart.replace(/\s+/g, " ").trim();
    if (name.length < 2) return null;

    const { unit_price_gs, per_kg } = parseReceiptPrice(unitRaw);
    const subtotal_gs = parseGs(subRaw);
    const qtyParsed = parseReceiptQty(mid);
    const sold_by = per_kg || qtyParsed.sold_by === "weight" ? "weight" : "unit";

    const line = {
      code,
      code_kind: classifyReceiptCode(code),
      name_raw: name.slice(0, 240),
      name_norm: normalizeText(name),
      search_query: receiptSearchQuery(name),
      unit_price_gs,
      qty: qtyParsed.qty ?? (sold_by === "unit" ? 1 : null),
      weight_g: qtyParsed.weight_g,
      sold_by,
      subtotal_gs,
      pack: detectPackPromo(name),
    };
    return line;
  }

  // Single money amount — treat as unit=subtotal, qty=1 (weak).
  if (moneyHits.length === 1) {
    const only = moneyHits[0];
    const name = rest.slice(0, only.index).trim();
    if (name.length < 2) return null;
    const price = parseGs(only[0]);
    return {
      code,
      code_kind: classifyReceiptCode(code),
      name_raw: name.slice(0, 240),
      name_norm: normalizeText(name),
      search_query: receiptSearchQuery(name),
      unit_price_gs: price,
      qty: 1,
      weight_g: null,
      sold_by: /\bel\s*kg/i.test(only[0]) ? "weight" : "unit",
      subtotal_gs: price,
      pack: detectPackPromo(name),
      weak: true,
    };
  }

  // OCR sometimes drops "Gs." — try: NAME 7.250 1 7.250
  const bare = rest.match(
    /^(.+?)\s+(\d{1,3}(?:\.\d{3})+|\d{3,})\s+(\d+(?:[.,]\d+)?|\d+\s*\([^)]+\))\s+(\d{1,3}(?:\.\d{3})+|\d{3,})$/,
  );
  if (bare) {
    const name = bare[1].replace(/\s+/g, " ").trim();
    if (name.length < 2) return null;
    const unit_price_gs = parseGs(bare[2]);
    const subtotal_gs = parseGs(bare[4]);
    const qtyParsed = parseReceiptQty(bare[3]);
    const sold_by = qtyParsed.sold_by === "weight" ? "weight" : "unit";
    return {
      code,
      code_kind: classifyReceiptCode(code),
      name_raw: name.slice(0, 240),
      name_norm: normalizeText(name),
      search_query: receiptSearchQuery(name),
      unit_price_gs,
      qty: qtyParsed.qty ?? (sold_by === "unit" ? 1 : null),
      weight_g: qtyParsed.weight_g,
      sold_by,
      subtotal_gs,
      pack: detectPackPromo(name),
      weak: true,
    };
  }

  return null;
}

/**
 * Parse full OCR text into structured receipt lines.
 * @param {string} ocrText
 * @param {{ maxLines?: number }} [opts]
 * @returns {{ lines: Array<Record<string, unknown>>, paid_total_gs: number|null, warnings: string[] }}
 */
function receiptOcrRowLooksComplete(row) {
  const s = String(row || "");
  const gs = s.match(/Gs\.?\s*[\d.]+/gi);
  if (gs && gs.length >= 2) return true;
  // Without "Gs.": code + name + two thousand-separated amounts.
  if (/^\d{4,14}\b/.test(s) && /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(s)) {
    const amounts = s.match(/\b\d{1,3}(?:\.\d{3})+\b/g) || s.match(/\b\d{4,7}\b/g);
    if (amounts && amounts.length >= 2) return true;
  }
  return false;
}

function receiptOcrRowIsNoise(row) {
  const upper = String(row || "").toUpperCase();
  return (
    /^(C[OÓ]DIGO|PRODUCTO|PRECIO|CANT|SUBTOTAL|TOTAL|FACTURA|RUC|TIMBRADO)/.test(upper) ||
    /PRODUCTOS?\s+CON\s+VARIACI/.test(upper) ||
    /SUBTOTAL\s*\(/.test(upper)
  );
}

/** Qty / price fragments Vision often emits on their own line under a product. */
function receiptOcrRowIsContinuation(row) {
  const s = String(row || "").trim();
  if (!s || receiptOcrRowIsNoise(s)) return false;
  if (/^Gs\.?\s*[\d.]+/i.test(s)) return true;
  if (/^\d+(?:[.,]\d+)?\s*(\(|$)/.test(s)) return true; // `1` / `1 (580 Gr.)` / `1000 Gr.`
  if (/^\d+(?:[.,]\d+)?\s*(gr|g|kg)\.?$/i.test(s)) return true;
  // Bare name wrap: no leading code, not only digits
  if (!/^\d/.test(s) && /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(s)) return true;
  return false;
}

/**
 * Vision often wraps product rows across lines. Merge continuations into the
 * preceding code-leading row so regex parse can see code + prices together.
 * @param {string} ocrText
 */
export function coalesceReceiptOcrLines(ocrText) {
  const rows = String(ocrText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  /** @type {string[]} */
  const out = [];
  let buf = "";
  for (const row of rows) {
    // Vision often puts bare weights on their own line (`1000 Gr.`). That
    // matches a PLU-shaped token — keep it as a qty continuation, not a code.
    if (
      buf &&
      !receiptOcrRowLooksComplete(buf) &&
      /^\d{3,6}\s*(gr|g|kg|gramos?)\.?$/i.test(row)
    ) {
      buf = `${buf} ${row}`;
      continue;
    }
    const codeMatch = row.match(/^(\d{4,14})\b/);
    if (codeMatch) {
      const code = codeMatch[1];
      const after = row.slice(codeMatch[0].length);
      // Bare prices (`7250`) must NOT open a new product — that was splitting
      // names from codes into "Producto EAN" + orphan title rows.
      if (isLikelyReceiptProductCode(code, after)) {
        if (buf) out.push(buf);
        buf = row;
        continue;
      }
      if (buf) {
        buf = `${buf} ${row}`;
        continue;
      }
      out.push(row);
      continue;
    }
    // Glue wrapped name / Gs. / qty fragments onto the open product row.
    if (buf && !receiptOcrRowLooksComplete(buf) && receiptOcrRowIsContinuation(row)) {
      buf = `${buf} ${row}`;
      continue;
    }
    if (buf) {
      out.push(buf);
      buf = "";
    }
    out.push(row);
  }
  if (buf) out.push(buf);
  return out.join("\n");
}

/** Placeholder when OCR had a code but no readable product name. */
export function isPlaceholderReceiptName(name) {
  return /^producto\s+\d{4,14}$/i.test(String(name || "").trim());
}

/**
 * Prefer rows with a real name + paid amount when merging parse strategies.
 * @param {Record<string, unknown>} line
 */
export function receiptLineQuality(line) {
  let q = 0;
  const name = String(line?.name_raw || "");
  if (name && !isPlaceholderReceiptName(name)) q += 5;
  if (Number(line?.subtotal_gs) > 0) q += 3;
  if (Number(line?.unit_price_gs) > 0) q += 1;
  if (line?.code) q += 1;
  if (!line?.weak && !line?.meta?.weak) q += 2;
  return q;
}

/**
 * Merge regex + code-chunk lists by code (or name), keeping the richer row.
 * @param {Array<Record<string, unknown>>} a
 * @param {Array<Record<string, unknown>>} b
 */
export function mergeReceiptLineLists(a, b) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byKey = new Map();
  for (const line of [...(a || []), ...(b || [])]) {
    const code = String(line?.code || "").trim();
    const key = code
      ? `c:${code}`
      : `n:${String(line?.name_norm || line?.name_raw || "").trim()}`;
    if (!key || key === "c:" || key === "n:") continue;
    const prev = byKey.get(key);
    if (!prev || receiptLineQuality(line) > receiptLineQuality(prev)) {
      byKey.set(key, line);
    }
  }
  return [...byKey.values()].map((line, i) => ({
    ...line,
    line_no: i + 1,
  }));
}

export function parseReceiptOcrText(ocrText, opts = {}) {
  const maxLines = Math.min(Math.max(Number(opts.maxLines) || 80, 1), 120);
  const text = coalesceReceiptOcrLines(String(ocrText || "").replace(/\r\n/g, "\n"));
  const warnings = [];
  /** @type {Array<Record<string, unknown>>} */
  const lines = [];

  for (const row of text.split("\n")) {
    if (lines.length >= maxLines) {
      warnings.push("truncated_lines");
      break;
    }
    const parsed = parseReceiptTextLine(row);
    if (!parsed) continue;
    // Dedup consecutive identical codes+names (OCR sometimes duplicates).
    const prev = lines[lines.length - 1];
    if (
      prev &&
      prev.code === parsed.code &&
      prev.name_norm === parsed.name_norm &&
      prev.subtotal_gs === parsed.subtotal_gs
    ) {
      continue;
    }
    const line_no = lines.length + 1;
    const coherent = lineTotalsCoherent(parsed);
    lines.push({
      ...parsed,
      line_no,
      meta: {
        coherent,
        weak: Boolean(parsed.weak),
        pack: parsed.pack || null,
      },
    });
    if (!coherent) warnings.push(`incoherent:${line_no}`);
  }

  let paid = 0;
  for (const l of lines) {
    const s = Number(l.subtotal_gs);
    if (Number.isFinite(s) && s > 0) paid += s;
  }

  return {
    lines,
    paid_total_gs: paid > 0 ? paid : null,
    warnings,
  };
}

/**
 * True when a leading number looks like a product code (EAN / PLU), not a
 * bare price/qty that Vision parked on its own line (`1550`, `46500`, …).
 * Only inspects the same line (+ next non-empty line for short PLUs) so a
 * later product name cannot “bless” a price line.
 * @param {string} code
 * @param {string} [afterText]
 */
export function isLikelyReceiptProductCode(code, afterText = "") {
  const c = String(code || "").replace(/\D/g, "");
  if (!/^\d{4,14}$/.test(c)) return false;

  const lines = String(afterText || "").split(/\n/);
  const sameLine = (lines[0] || "").trim();
  if (/^(gr|g|kg|gramos?)\b/i.test(sameLine)) return false;

  // EAN-8 / UPC / EAN-13 — name may wrap to the next line.
  if (c.length >= 8 && c.length <= 14) return true;

  // Short store PLU (4–7): require a product name on this line or the next
  // non-empty line (not another amount, code, or footer).
  if (/[A-Za-zÁÉÍÓÚÑÜáéíóúñü]/.test(sameLine.slice(0, 48))) return true;
  const next = (lines.slice(1).find((l) => String(l).trim()) || "").trim();
  if (!next) return false;
  if (/^\d{4,14}\b/.test(next)) return false;
  if (/^(subtotal|total|iva|ruc|timbrado|caja|ticket|factura|descuento)\b/i.test(next)) {
    return false;
  }
  return /^[A-Za-zÁÉÍÓÚÑÜáéíóúñü]/.test(next);
}

/**
 * Count OCR rows that look like product codes (EAN / PLU).
 * @param {string} ocrText
 */
export function countReceiptCodeHints(ocrText) {
  const raw = String(ocrText || "").replace(/\r\n/g, "\n");
  const re = /(^|\n)\s*(\d{4,14})\b/g;
  let n = 0;
  let m;
  while ((m = re.exec(raw))) {
    const code = m[2];
    const index = m.index + m[1].length;
    const after = raw.slice(index + code.length, index + code.length + 48);
    if (isLikelyReceiptProductCode(code, after)) n += 1;
  }
  return n;
}

/**
 * Split OCR into one chunk per product code (even when Vision wraps columns).
 * Used to persist the full shopping list before market matching.
 * @param {string} ocrText
 * @returns {string[]}
 */
export function splitReceiptOcrByProductCodes(ocrText) {
  const raw = String(ocrText || "").replace(/\r\n/g, "\n");
  const re = /(^|\n)\s*(\d{4,14})\b/g;
  /** @type {{ code: string, index: number }[]} */
  const starts = [];
  let m;
  while ((m = re.exec(raw))) {
    const code = m[2];
    const index = m.index + m[1].length;
    const after = raw.slice(index + code.length, index + code.length + 48);
    if (!isLikelyReceiptProductCode(code, after)) continue;
    starts.push({ code, index });
  }
  /** @type {string[]} */
  const chunks = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].index;
    const end = i + 1 < starts.length ? starts[i + 1].index : raw.length;
    const chunk = raw
      .slice(start, end)
      .replace(/\s+/g, " ")
      .replace(/\s*SUBTOTAL\s*\([^)]*\)\s*Gs\.?\s*[\d.]+.*$/i, "")
      .trim();
    if (chunk) chunks.push(chunk);
  }
  return chunks;
}

/**
 * Vision often reads Stock digital tickets as columns: all codes, then names,
 * then PRECIO / CANT / SUBTOTAL. Detect that shape before code-chunk splitting.
 * @param {string} ocrText
 */
export function looksLikeColumnarReceiptOcr(ocrText) {
  const rows = String(ocrText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const precio = rows.findIndex((r) => /^PRECIO$/i.test(r));
  if (precio < 6) return false;
  const before = rows.slice(0, precio);
  const codes = before.filter((r) => /^\d{4,14}$/.test(r));
  const names = before.filter(
    (r) =>
      /^[A-Za-zÁÉÍÓÚÑÜáéíóúñü]/.test(r) &&
      !/^(C[OÓ]DIGO|PRODUCTO|PRECIO|CANT|SUBTOTAL)$/i.test(r),
  );
  return (
    codes.length >= 6 &&
    names.length >= 6 &&
    Math.abs(codes.length - names.length) <= 2
  );
}

/**
 * Insert names that appeared above the CÓDIGO header into the UPC/EAN slot
 * so the remaining body names stay aligned with later codes.
 * @param {string[]} codes
 * @param {string[]} bodyNames
 * @param {string[]} leadingNames
 */
function alignColumnarNames(codes, bodyNames, leadingNames = []) {
  const n = codes.length;
  if (!n) return [];
  let list = bodyNames.slice();
  const orphans = leadingNames.slice();
  while (orphans.length && list.length < n) {
    const upcIdx = codes.findIndex((c) => String(c).length === 12);
    const idx = upcIdx >= 0 ? Math.min(upcIdx, list.length) : list.length;
    list = [...list.slice(0, idx), orphans.shift(), ...list.slice(idx)];
  }
  if (list.length + orphans.length === n && orphans.length) {
    list = list.concat(orphans);
  }
  if (list.length + 1 === n) {
    list = [...list, `Producto ${codes[n - 1]}`];
  }
  return list.slice(0, n);
}

/**
 * Tokenize a PRECIO/CANT/SUBTOTAL block into money + qty tokens.
 * @param {string[]} rows
 */
function tokenizeColumnPriceBlock(rows) {
  /** @type {Array<{ type: 'money', gs: number, perKg: boolean } | { type: 'qty', qty: number|null, weight_g: number|null }>} */
  const tokens = [];
  for (const row of rows) {
    if (/^(PRECIO|CANT\.?|SUBTOTAL)$/i.test(row)) continue;
    if (/^SUBTOTAL\s*\(/i.test(row)) continue;
    if (/^Gs[\s.,]/i.test(row)) {
      const gs = parseGs(row);
      if (gs && gs < 500_000) {
        tokens.push({ type: "money", gs, perKg: /\bel\s*kg/i.test(row) });
      }
      continue;
    }
    const q = parseReceiptQty(row);
    if (q.qty != null || q.weight_g != null) {
      tokens.push({ type: "qty", qty: q.qty, weight_g: q.weight_g });
    }
  }
  return tokens;
}

/**
 * Best-effort unit/qty/subtotal parallel arrays for a columnar price block.
 * @param {string[]} priceRows
 * @param {number} n
 */
function extractColumnarPriceColumns(priceRows, n) {
  const tokens = tokenizeColumnPriceBlock(priceRows);
  const units = Array.from({ length: n }, () => null);
  const subs = Array.from({ length: n }, () => null);
  const qtys = Array.from({ length: n }, () => null);
  const weights = Array.from({ length: n }, () => null);
  const perKg = Array.from({ length: n }, () => false);

  let i = 0;
  let p = 0;
  // Leading run of money (no qty yet) → unit prices.
  while (i < tokens.length && tokens[i].type === "money" && p < n) {
    units[p] = tokens[i].gs;
    perKg[p] = tokens[i].perKg;
    p += 1;
    i += 1;
    // Stop if the next token is qty — remaining moneys belong to the mixed phase.
    if (i < tokens.length && tokens[i].type === "qty") break;
  }

  // Mixed phase: fill from product 0 again for subs/qty, and later products' units.
  p = 0;
  let pendingUnit = null;
  while (i < tokens.length && p < n) {
    const t = tokens[i];
    i += 1;
    if (t.type === "money") {
      if (pendingUnit == null && (t.perKg || units[p] == null)) {
        pendingUnit = t;
        continue;
      }
      if (units[p] == null && pendingUnit) {
        units[p] = pendingUnit.gs;
        perKg[p] = pendingUnit.perKg;
        pendingUnit = null;
      } else if (units[p] == null && !pendingUnit) {
        // money then we'll see if next is qty → this is unit; else sub for qty=1
        if (i < tokens.length && tokens[i].type === "qty") {
          units[p] = t.gs;
          perKg[p] = t.perKg;
          continue;
        }
      }
      // Subtotal for current product.
      if (pendingUnit && units[p] == null) {
        units[p] = pendingUnit.gs;
        perKg[p] = pendingUnit.perKg;
        pendingUnit = null;
      }
      subs[p] = t.gs;
      if (qtys[p] == null) qtys[p] = 1;
      p += 1;
      continue;
    }
    // qty
    if (pendingUnit && units[p] == null) {
      units[p] = pendingUnit.gs;
      perKg[p] = pendingUnit.perKg;
      pendingUnit = null;
    }
    qtys[p] = t.qty ?? 1;
    weights[p] = t.weight_g;
  }

  return { units, subs, qtys, weights, perKg };
}

/**
 * Parse Vision column-layout Stock OCR into product lines (names kept!).
 * @param {string} ocrText
 * @param {{ maxLines?: number }} [opts]
 */
export function extractReceiptLinesFromColumnarOcr(ocrText, opts = {}) {
  const maxLines = Math.min(Math.max(Number(opts.maxLines) || 80, 1), 120);
  const rows = String(ocrText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  /** @type {Array<Record<string, unknown>>} */
  const lines = [];
  const warnings = ["columnar_ocr"];

  let offset = 0;
  while (offset < rows.length && lines.length < maxLines) {
    const slice = rows.slice(offset);
    const precioIdx = slice.findIndex((r) => /^PRECIO$/i.test(r));
    if (precioIdx < 0) break;

    const before = slice.slice(0, precioIdx);
    const headerIdx = before.findIndex(
      (r) => /^C[OÓ]DIGO$/i.test(r) || /^PRODUCTO$/i.test(r),
    );
    const isNameRow = (r) =>
      /^[A-Za-zÁÉÍÓÚÑÜáéíóúñü]/.test(r) &&
      !/^(C[OÓ]DIGO|PRODUCTO|PRECIO|CANT|SUBTOTAL)$/i.test(r);
    const codes = before.filter((r) => /^\d{4,14}$/.test(r));
    const leadingNames = headerIdx >= 0 ? before.slice(0, headerIdx).filter(isNameRow) : [];
    const bodyNames =
      headerIdx >= 0 ? before.slice(headerIdx).filter(isNameRow) : before.filter(isNameRow);
    if (codes.length < 3 || bodyNames.length + leadingNames.length < 3) {
      offset += precioIdx + 1;
      continue;
    }

    const names = alignColumnarNames(codes, bodyNames, leadingNames);
    const n = Math.min(codes.length, names.length, maxLines - lines.length);

    // Price block: until next long code run or end (skip ticket total section).
    let priceEnd = slice.length;
    for (let j = precioIdx + 1; j < slice.length; j++) {
      if (/^SUBTOTAL\s*\(/i.test(slice[j])) {
        priceEnd = j;
        break;
      }
      // New columnar/linear code block (EAN) after we already saw money.
      if (
        j > precioIdx + 3 &&
        /^\d{8,14}$/.test(slice[j]) &&
        j + 1 < slice.length &&
        (/^\d{4,14}$/.test(slice[j + 1]) ||
          /^[A-Za-zÁÉÍÓÚÑ]/.test(slice[j + 1]) ||
          /^Gs[\s.,]/i.test(slice[j + 1]))
      ) {
        priceEnd = j;
        break;
      }
    }

    const priceRows = slice.slice(precioIdx, priceEnd);
    const cols = extractColumnarPriceColumns(priceRows, n);

    for (let i = 0; i < n; i++) {
      const code = codes[i];
      const name = String(names[i] || `Producto ${code}`).slice(0, 240);
      const unit = cols.units[i];
      const sub = cols.subs[i] ?? unit;
      const qty = cols.qtys[i] ?? 1;
      const weight_g = cols.weights[i];
      const sold_by = cols.perKg[i] || weight_g ? "weight" : "unit";
      const placeholder = isPlaceholderReceiptName(name);
      lines.push({
        line_no: lines.length + 1,
        code,
        code_kind: classifyReceiptCode(code),
        name_raw: name,
        name_norm: normalizeText(name),
        search_query: placeholder ? "" : receiptSearchQuery(name),
        unit_price_gs: unit,
        qty,
        weight_g,
        sold_by,
        subtotal_gs: sub,
        pack: detectPackPromo(name),
        weak: !unit || !sub,
        meta: {
          coherent: lineTotalsCoherent({
            sold_by,
            qty,
            weight_g,
            unit_price_gs: unit,
            subtotal_gs: sub,
          }),
          weak: !unit || !sub,
          pack: detectPackPromo(name),
          source: "columnar",
        },
      });
    }

    offset += priceEnd;
    // Continue scanning for another columnar block in the remainder.
  }

  // Further columnar groups without a PRECIO header: codes → names → Gs./qty.
  if (offset < rows.length && lines.length < maxLines) {
    const existing = new Set(lines.map((l) => String(l.code || "")));
    const tailRows = rows.slice(offset);
    let i = 0;
    while (i < tailRows.length && lines.length < maxLines) {
      while (
        i < tailRows.length &&
        !/^\d{4,14}$/.test(tailRows[i])
      ) {
        i += 1;
      }
      const codes = [];
      while (i < tailRows.length && /^\d{4,14}$/.test(tailRows[i])) {
        const c = tailRows[i];
        i += 1;
        if (!existing.has(c)) codes.push(c);
      }
      const names = [];
      while (
        i < tailRows.length &&
        /^[A-Za-zÁÉÍÓÚÑÜáéíóúñü]/.test(tailRows[i]) &&
        !/^(C[OÓ]DIGO|PRODUCTO|PRECIO|CANT|SUBTOTAL)/i.test(tailRows[i])
      ) {
        names.push(tailRows[i]);
        i += 1;
      }
      if (codes.length < 1 || names.length < 1) continue;
      const priceRows = [];
      while (
        i < tailRows.length &&
        !/^\d{8,14}$/.test(tailRows[i]) &&
        !/^SUBTOTAL\s*\(/i.test(tailRows[i])
      ) {
        priceRows.push(tailRows[i]);
        i += 1;
        if (priceRows.length > 80) break;
      }
      const n = Math.min(codes.length, names.length, maxLines - lines.length);
      if (n < 1) continue;
      // When counts match (or names==codes), zip in order; if more codes than
      // names, keep only the last n codes (names usually follow the last codes).
      const useCodes = codes.length > names.length ? codes.slice(-n) : codes.slice(0, n);
      const useNames = names.slice(0, n);
      const cols = extractColumnarPriceColumns(priceRows, n);
      for (let k = 0; k < n; k++) {
        const code = useCodes[k];
        if (existing.has(code)) continue;
        const name = String(useNames[k] || `Producto ${code}`).slice(0, 240);
        const unit = cols.units[k];
        const sub = cols.subs[k] ?? unit;
        const qty = cols.qtys[k] ?? 1;
        const weight_g = cols.weights[k];
        const sold_by = cols.perKg[k] || weight_g ? "weight" : "unit";
        const placeholder = isPlaceholderReceiptName(name);
        lines.push({
          line_no: lines.length + 1,
          code,
          code_kind: classifyReceiptCode(code),
          name_raw: name,
          name_norm: normalizeText(name),
          search_query: placeholder ? "" : receiptSearchQuery(name),
          unit_price_gs: unit,
          qty,
          weight_g,
          sold_by,
          subtotal_gs: sub,
          pack: detectPackPromo(name),
          weak: !unit || !sub,
          meta: {
            coherent: lineTotalsCoherent({
              sold_by,
              qty,
              weight_g,
              unit_price_gs: unit,
              subtotal_gs: sub,
            }),
            weak: !unit || !sub,
            pack: detectPackPromo(name),
            source: "columnar_group",
          },
        });
        existing.add(code);
      }
    }
  }

  let paid = 0;
  for (const l of lines) {
    const s = Number(l.subtotal_gs);
    if (Number.isFinite(s) && s > 0) paid += s;
  }

  return {
    lines,
    paid_total_gs: paid > 0 ? paid : null,
    warnings,
    code_hints: lines.length,
  };
}

/**
 * Build a full product list from code-delimited OCR chunks.
 * Prefer strict parse; otherwise keep a weak row so nothing is dropped.
 * @param {string} ocrText
 * @param {{ maxLines?: number }} [opts]
 */
export function extractReceiptLinesFromCodeChunks(ocrText, opts = {}) {
  const maxLines = Math.min(Math.max(Number(opts.maxLines) || 80, 1), 120);

  // Column layout (Stock Vision): zip codes ↔ names before any other strategy.
  if (looksLikeColumnarReceiptOcr(ocrText)) {
    const columnar = extractReceiptLinesFromColumnarOcr(ocrText, { maxLines });
    const named = columnar.lines.filter(
      (l) => l.name_raw && !isPlaceholderReceiptName(l.name_raw),
    ).length;
    if (named >= Math.min(6, Math.ceil((columnar.lines.length || 1) * 0.5))) {
      return columnar;
    }
  }

  // Coalesce first so bare price lines stick to the product code+name row.
  const coalesced = coalesceReceiptOcrLines(ocrText);
  const chunks = splitReceiptOcrByProductCodes(coalesced);
  /** @type {Array<Record<string, unknown>>} */
  const lines = [];
  const warnings = ["code_chunk_dump"];

  for (const chunk of chunks) {
    if (lines.length >= maxLines) {
      warnings.push("truncated_lines");
      break;
    }
    let parsed = parseReceiptTextLine(chunk);
    if (!parsed) {
      const codeMatch = chunk.match(/^(\d{4,14})\b/);
      if (!codeMatch) continue;
      const code = codeMatch[1];
      const rest = chunk.slice(codeMatch[0].length).trim();
      const money = rest.match(/Gs\.?\s*[\d.]+(?:\s*el\s*KG\.?)?/i)
        || rest.match(/\b\d{1,3}(?:\.\d{3})+\b/)
        || rest.match(/\b\d{4,7}\b/);
      let name = (money ? rest.slice(0, money.index) : rest)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 240);
      // Strip trailing qty/amount crumbs left in the name.
      name = name
        .replace(/\s+\d{1,3}(?:\.\d{3})+(?:\s+\d+(?:\s*\([^)]*\))?)?(?:\s+\d{1,3}(?:\.\d{3})+)?\s*$/u, "")
        .replace(/\s+\d+\s*$/u, "")
        .trim();
      const placeholder = name.length < 2;
      if (placeholder) name = `Producto ${code}`;
      const price = money ? parseGs(money[0]) : null;
      const perKg = money ? /\bel\s*kg/i.test(String(money[0])) : false;
      // Try to read a second amount as subtotal when present after qty.
      let subtotal_gs = price;
      if (money) {
        const afterMoney = rest.slice(money.index + String(money[0]).length);
        const amounts = [...afterMoney.matchAll(/\b(\d{1,3}(?:\.\d{3})+|\d{4,7})\b/g)];
        if (amounts.length) {
          const last = amounts[amounts.length - 1][1];
          const sub = parseGs(last);
          if (Number.isFinite(sub) && sub > 0) subtotal_gs = sub;
        }
      }
      parsed = {
        code,
        code_kind: classifyReceiptCode(code),
        name_raw: name,
        name_norm: normalizeText(name),
        // Never explore with "Producto 779…" — that yields garbage matches.
        search_query: placeholder ? "" : receiptSearchQuery(name),
        unit_price_gs: price,
        qty: perKg ? 1 : 1,
        weight_g: null,
        sold_by: perKg ? "weight" : "unit",
        subtotal_gs,
        pack: detectPackPromo(name),
        weak: true,
      };
    } else if (isPlaceholderReceiptName(parsed.name_raw)) {
      parsed = { ...parsed, search_query: "" };
    }

    const prev = lines[lines.length - 1];
    if (
      prev &&
      prev.code === parsed.code &&
      prev.name_norm === parsed.name_norm
    ) {
      continue;
    }
    const line_no = lines.length + 1;
    const coherent = lineTotalsCoherent(parsed);
    lines.push({
      ...parsed,
      line_no,
      meta: {
        coherent,
        weak: Boolean(parsed.weak),
        pack: parsed.pack || null,
        source: "code_chunk",
      },
    });
    if (!coherent) warnings.push(`incoherent:${line_no}`);
  }

  let paid = 0;
  for (const l of lines) {
    const s = Number(l.subtotal_gs);
    if (Number.isFinite(s) && s > 0) paid += s;
  }

  return {
    lines,
    paid_total_gs: paid > 0 ? paid : null,
    warnings,
    code_hints: chunks.length,
  };
}

/**
 * Optional NVIDIA text structuring when regex yields too few lines.
 * @param {{ NVIDIA_API_KEY?: string }} env
 * @param {string} ocrText
 * @param {(env: any, messages: any[], opts?: any) => Promise<{ok:boolean,text?:string,error?:string}>} nvidiaChatFn
 * @returns {Promise<Array<Record<string, unknown>>|null>}
 */
export async function structureReceiptWithNvidia(env, ocrText, nvidiaChatFn) {
  // Keep enough of a long ticket for ~30–40 product rows.
  const snippet = String(ocrText || "").slice(0, 14000);
  if (!snippet || typeof nvidiaChatFn !== "function") return null;

  const res = await nvidiaChatFn(
    env,
    [
      {
        role: "system",
        content:
          "Extraé TODOS los ítems de una factura de supermercado paraguayo. " +
          "Incluí cada fila de producto (código + nombre + precio); no resumas. " +
          "Respondé SOLO un JSON array. Cada objeto: " +
          '{"code":"","name":"","unit_price_gs":0,"qty":1,"weight_g":null,"sold_by":"unit|weight","subtotal_gs":0}. ' +
          "Precios enteros en guaraníes sin puntos ni Gs. Máximo 80 ítems.",
      },
      { role: "user", content: snippet },
    ],
    { max_tokens: 4500, temperature: 0 },
  );
  if (!res?.ok || !res.text) return null;

  const jsonMatch = String(res.text).match(/\[[\s\S]*\]/);
  if (!jsonMatch) return null;
  let arr;
  try {
    arr = JSON.parse(jsonMatch[0]);
  } catch {
    return null;
  }
  if (!Array.isArray(arr) || !arr.length) return null;

  return arr.slice(0, 80).map((row, i) => {
    const name = String(row?.name || "").trim().slice(0, 240);
    const code = String(row?.code || "").replace(/\D/g, "").slice(0, 14);
    const sold_by = String(row?.sold_by || "").toLowerCase() === "weight" ? "weight" : "unit";
    return {
      line_no: i + 1,
      code: code || null,
      code_kind: classifyReceiptCode(code),
      name_raw: name || `ítem ${i + 1}`,
      name_norm: normalizeText(name),
      search_query: receiptSearchQuery(name),
      unit_price_gs: Number(row?.unit_price_gs) || null,
      qty: Number(row?.qty) || (sold_by === "unit" ? 1 : null),
      weight_g: Number(row?.weight_g) || null,
      sold_by,
      subtotal_gs: Number(row?.subtotal_gs) || null,
      meta: { source: "nvidia", pack: detectPackPromo(name) },
    };
  });
}
