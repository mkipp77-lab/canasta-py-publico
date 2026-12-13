/**
 * Query / title variants for cross-store matching.
 * People misspell brands; stores label the same SKU differently
 * (e.g. "sin lactosa" vs "deslactosada" vs "zero lactosa").
 *
 * Uses a local normalize helper to avoid a circular import with price.js.
 */

function norm(text) {
  return String(text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Phrase-level synonym groups. Longer phrases first in each group. */
export const SYNONYM_GROUPS = [
  [
    "sin lactosa",
    "s lactosa",
    "s lact",
    "zero lactosa",
    "0 lactosa",
    "cero lactosa",
    "deslactosada",
    "deslactosado",
    "lactose free",
    "zero lactose",
  ],
  ["queso crema", "cream cheese", "queso untable", "queso para untar"],
  ["larga vida", "uat", "uht", "ultra pasteurizada", "ultrapasteurizada"],
  ["entera", "whole"],
  ["descremada", "descremado", "skim", "skimmed"],
  ["chocolatada", "chocolateada", "achocolatada"],
  ["yogur", "yogurt", "yoghurt"],
  ["frutos rojos", "frutos del bosque", "berries"],
  ["vainilla", "vanilla"],
  ["arandano", "arándano", "blueberry"],
  ["frutilla", "fresa", "strawberry"],
  ["hiperproteico", "alto en proteina", "high protein", "protein"],
  ["santa cruz", "sta cruz", "santacruz"],
  ["por kilo", "x kg", "x kilo", "x kl", "kg"],
  ["etilico", "rectificado", "alcohol etilico", "alcohol rectificado"],
];

/** Brand spellings / typos (first entry is preferred for search). */
export const BRAND_SPELLINGS = [
  ["polyengui", "poliengui", "poliengi", "polyengi", "poliengy"],
  ["serenisima", "la serenisima", "serennisima"],
  ["los colonos", "colonos"],
  ["coca cola", "cocacola"],
  ["hellmann", "hellmans", "helmans", "hellman"],
  ["parmalat", "parmalad"],
  ["lactolanda", "lactlanda"],
];

/**
 * @param {string} a
 * @param {string} b
 */
export function levenshtein(a, b) {
  const s = String(a || "");
  const t = String(b || "");
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  /** @type {number[]} */
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    /** @type {number[]} */
    const cur = [i];
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[t.length];
}

/** @param {number} len */
function maxBrandEdits(len) {
  if (len >= 8) return 2;
  if (len >= 5) return 1;
  return 0;
}

/** Escape a string for use inside a RegExp. */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whole-token hit (not raw substring). Prevents carbon⊂bicarbonato, sal⊂salsa.
 * Allows simple Spanish plurals (tomate↔tomates) for tokens length ≥ 4.
 * @param {string} hay
 * @param {string} needle
 */
export function tokenAsWholeWord(hay, needle) {
  const h = norm(hay);
  const n = norm(needle);
  if (!h || !n) return false;
  if (new RegExp(`(?:^|\\s)${escapeRe(n)}(?:\\s|$)`).test(h)) return true;
  if (n.length < 4) return false;
  for (const w of h.split(" ").filter(Boolean)) {
    if (w === n) return true;
    if (w === `${n}s` || w === `${n}es`) return true;
    if (n === `${w}s` || n === `${w}es`) return true;
  }
  return false;
}

/**
 * @param {string} hay
 * @param {string} needle
 */
export function fuzzyIncludes(hay, needle) {
  const h = norm(hay);
  const n = norm(needle);
  if (!h || !n || n.length < 3) return false;
  // Whole-word first (avoid carbon⊂bicarbonato-style substring hits).
  if (tokenAsWholeWord(h, n)) return true;
  const max = maxBrandEdits(n.length);
  if (max <= 0) return false;
  for (const w of h.split(" ")) {
    if (w.length < 4) continue;
    if (Math.abs(w.length - n.length) > max) continue;
    if (levenshtein(w, n) <= max) return true;
  }
  return false;
}

/**
 * @param {string} brand
 * @returns {string[]}
 */
export function expandBrandSpellings(brand) {
  const n = norm(brand);
  if (!n) return [];
  const out = new Set([n]);
  for (const group of BRAND_SPELLINGS) {
    const norms = group.map((g) => norm(g));
    if (norms.some((g) => g === n || fuzzyIncludes(n, g) || fuzzyIncludes(g, n))) {
      for (const g of norms) out.add(g);
    }
  }
  return [...out];
}

/**
 * @param {string} text
 */
export function applySynonymCanonical(text) {
  let n = norm(text);
  if (!n) return "";
  for (const group of SYNONYM_GROUPS) {
    const norms = group.map((g) => norm(g)).filter(Boolean);
    if (norms.length < 2) continue;
    const canonical = norms[0];
    for (const alt of norms.slice(1)) {
      if (alt.length < 3) continue;
      if (n.includes(alt)) n = n.split(alt).join(canonical);
    }
  }
  return n.replace(/\s+/g, " ").trim();
}

/**
 * @param {string} token
 * @param {string} candidateNorm
 */
export function tokenCoveredBy(token, candidateNorm) {
  const t = norm(token);
  const c = norm(candidateNorm);
  if (!t || !c) return false;
  // Whole-word / plural — never raw substring (carbon ≠ bicarbonato).
  if (tokenAsWholeWord(c, t)) return true;
  // Fuzzy only against individual candidate words (brands), not substrings.
  if (t.length >= 5) {
    const max = maxBrandEdits(t.length);
    for (const w of c.split(" ").filter(Boolean)) {
      if (w.length < 4) continue;
      if (Math.abs(w.length - t.length) > max) continue;
      if (levenshtein(w, t) <= max) return true;
    }
  }
  for (const group of SYNONYM_GROUPS) {
    const norms = group.map((g) => norm(g));
    const tokenInGroup = norms.some((g) => g === t || g.split(" ").includes(t));
    if (!tokenInGroup) continue;
    if (norms.some((g) => g.length >= 3 && (tokenAsWholeWord(c, g) || (g.includes(" ") && c.includes(g))))) {
      return true;
    }
  }
  if (t === "lactosa" && /deslactosad|sin lactosa|zero lactosa|0 lactosa|\bs lact\b|s lactosa/.test(c)) {
    return true;
  }
  if (
    (t === "sin" || t === "zero" || t === "cero") &&
    /deslactosad|sin lactosa|zero lactosa|\bs lact\b|s lactosa/.test(c)
  ) {
    return true;
  }
  return false;
}

const SIZE_OR_STOP = new Set([
  "de",
  "del",
  "con",
  "por",
  "para",
  "x",
  "gr",
  "g",
  "ml",
  "kg",
  "lt",
  "l",
  "cc",
  "pote",
  "pot",
]);

/**
 * Short storefront queries that actually return hits (brand + flavor/line).
 * Full titles with size often miss on Stock / Casa Rica / etc.
 * @param {string} canon normalized canonical title
 * @returns {string[]}
 */
export function buildRecallQueries(canon) {
  const n = norm(canon);
  if (!n) return [];
  const rawToks = n.split(" ").filter(Boolean);
  const toks = rawToks.filter((t) => !SIZE_OR_STOP.has(t) && !/^\d+([.,]\d+)?$/.test(t));
  /** @type {string[]} */
  const out = [];
  const add = (q) => {
    const s = norm(q);
    if (s.length >= 4 && !out.includes(s)) out.push(s);
  };

  // Keep "los"/"la" for brand detection (Los Colonos, La Serenísima).
  let brand = "";
  if (/\blos\s+colonos\b/.test(n)) brand = "los colonos";
  else if (/\bla\s+serenisima\b/.test(n)) brand = "la serenisima";
  else if (rawToks[0] === "los" && rawToks[1]) brand = `${rawToks[0]} ${rawToks[1]}`;
  else if (rawToks[0] === "la" && rawToks[1]) brand = `${rawToks[0]} ${rawToks[1]}`;
  else if (toks.length >= 2 && ["yogur", "yogurt", "yoghurt", "leche", "queso"].includes(toks[0])) {
    const i = rawToks.indexOf(toks[0]);
    if (rawToks[i + 1] === "los" && rawToks[i + 2]) brand = `${rawToks[i + 1]} ${rawToks[i + 2]}`;
    else if (rawToks[i + 1] === "la" && rawToks[i + 2]) brand = `${rawToks[i + 1]} ${rawToks[i + 2]}`;
    else if (toks[1]) brand = toks[1];
  }

  const flavor =
    toks.find((t) =>
      /^(arandano|frutilla|vainilla|durazno|banana|mango|chocolate|coco|ciruela)$/.test(t),
    ) ||
    (n.includes("frutos rojos")
      ? "frutos rojos"
      : n.includes("frutos del bosque")
        ? "frutos del bosque"
        : "");

  const isLactoseFree =
    n.includes("sin lactosa") ||
    /\bs lact\b/.test(n) ||
    /deslactosad/.test(n) ||
    /zero lactosa|0 lactosa|cero lactosa/.test(n);

  const line = isLactoseFree
    ? "sin lactosa"
    : n.includes("hiperproteico")
      ? "hiperproteico"
      : n.includes("griego")
        ? "griego"
        : n.includes("dietetico") || /\bdiet\b/.test(n)
          ? "dietetico"
          : "";

  const kind = toks.find((t) => /^(yogur|yogurt|yoghurt|leche|queso|flan)$/.test(t)) || "";

  if (brand && flavor) add(`${brand} ${flavor}`);
  if (brand && line) add(`${brand} ${line}`);
  if (brand && line && flavor) add(`${brand} ${line} ${flavor}`);
  if (kind && brand && flavor) add(`${kind} ${brand} ${flavor}`);
  if (kind && brand && line) add(`${kind} ${brand} ${line}`);
  // Casa Rica / several stores index "deslactosada", not "sin lactosa".
  if (brand && isLactoseFree) {
    add(`${brand} deslactosada`);
    if (kind) add(`${kind} ${brand} deslactosada`);
  }
  if (brand) add(brand);
  // Abbreviated lactose label used by Stock
  if (brand && line === "sin lactosa" && flavor) {
    add(`${brand} s lact ${flavor}`);
    add(`yoghurt s lact ${flavor}`);
  }

  return out.slice(0, 8);
}

/**
 * @param {string} productName
 * @returns {string[]}
 */
export function expandSearchQueries(productName) {
  const raw = String(productName || "").trim();
  if (raw.length < 2) return [];

  const base = norm(raw);
  const canon = applySynonymCanonical(raw);
  /** @type {string[]} */
  const ordered = [];
  /** @type {Set<string>} */
  const seen = new Set();

  const add = (q) => {
    const n = norm(q);
    if (n.length < 2 || seen.has(n)) return;
    seen.add(n);
    ordered.push(n);
  };

  // 1) Short brand+attr queries first — these are what store search engines hit.
  for (const q of buildRecallQueries(canon)) add(q);
  for (const q of buildRecallQueries(base)) add(q);

  add(base);
  add(canon);

  for (const group of BRAND_SPELLINGS) {
    const norms = group.map((g) => norm(g));
    let hit = false;
    for (const spell of norms) {
      if (spell.length < 4) continue;
      if (fuzzyIncludes(base, spell) || base.includes(spell)) {
        hit = true;
        break;
      }
    }
    if (!hit) continue;
    for (const alt of norms) {
      let q = base;
      for (const s of norms) {
        if (q.includes(s)) q = q.split(s).join(alt);
      }
      if (q === base) q = `${alt} ${base}`;
      add(q);
      add(applySynonymCanonical(q));
    }
  }

  // A few synonym variants — prefer short alts over exploding long titles
  for (const group of SYNONYM_GROUPS) {
    const norms = group.map((g) => norm(g)).filter((g) => g.length >= 3);
    const hit = norms.find((g) => base.includes(g) || canon.includes(g));
    if (!hit) continue;
    // Always try both store-common lactose labels when any lactose synonym hits.
    const lactosePreferred = ["sin lactosa", "deslactosada", "s lact", "zero lactosa"];
    const isLactose = norms.some((g) => lactosePreferred.includes(g));
    const alts = isLactose
      ? [...new Set([hit, ...lactosePreferred.filter((a) => norms.includes(a))])]
      : norms.slice(0, 4);
    for (const alt of alts) {
      if (alt === hit) continue;
      add(base.split(hit).join(alt));
      add(canon.split(norms[0]).join(alt));
    }
  }

  const tokens = canon.split(" ").filter((t) => t.length > 1);
  if (tokens.length >= 2) {
    add(tokens.slice(0, 3).join(" "));
    add(tokens.slice(0, 4).join(" "));
    const dropFirst = ["queso", "leche", "yogur", "yogurt", "yoghurt", "gaseosa", "agua", "pan"];
    if (dropFirst.includes(tokens[0]) && tokens.length >= 3) {
      add(tokens.slice(1, 4).join(" "));
    }
  }

  return ordered.slice(0, 12);
}

/**
 * Storefront-friendly search variants for explore (user typing).
 * Prefer short forms stores actually index ("tomate kg", "tomate").
 * @param {string} query
 * @returns {string[]}
 */
export function exploreSearchQueries(query) {
  const raw = String(query || "").trim();
  if (raw.length < 2) return [];

  /** @type {string[]} */
  const ordered = [];
  /** @type {Set<string>} */
  const seen = new Set();
  const add = (q) => {
    const n = norm(q);
    if (n.length < 2 || seen.has(n)) return;
    seen.add(n);
    ordered.push(n);
  };

  const n = norm(raw);
  const kgForm = n
    .replace(/\b(por\s+)?(x\s*)?(kilos?|kl)\b/g, "kg")
    .replace(/\bx\s*kg\b/g, "kg")
    .replace(/\s+/g, " ")
    .trim();
  const headForm = n
    .replace(/\b(por\s+kilo|por\s+kg|x\s*kilo|x\s*kg|x\s*kl|kilos?|kl|\bkg\b)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Size intent: try store-friendly forms first (Salemma indexes "kg", not "x kilo").
  if (/\b(kilo|kg|kl)\b/.test(n)) {
    add(kgForm);
    add(headForm);
  }
  // Short recall/synonym forms before the raw long title — full titles often
  // 403 or miss on Casa Rica / Stock catalog search.
  for (const q of expandSearchQueries(raw)) add(q);
  add(raw);
  add(kgForm);
  add(headForm);

  return ordered.slice(0, 8);
}
