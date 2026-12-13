/**
 * Lightweight search suggestions (autocomplete).
 * Sources: canasta catalog + curated aliases + popular phrases from Supabase.
 * Does not scrape supermarket sites for suggest.
 */

import { CANASTA_PRODUCTS } from "../data/canasta.js";
import { normalizeText } from "./price.js";
import { BRAND_SPELLINGS, SYNONYM_GROUPS } from "./synonyms.js";
import { rpc, supabaseConfig } from "./supabase.js";
import { cacheGet, cachePut } from "./searchCache.js";

/**
 * Store-style / common grocery phrases people type in PY.
 * Complements canasta display names (e.g. "tomate perita por kilo").
 */
export const SUGGEST_ALIASES = [
  "tomate perita por kilo",
  "tomate santa cruz",
  "tomate perita",
  "tomate kg",
  "cebolla por kilo",
  "papa por kilo",
  "papa blanca",
  "zanahoria por kilo",
  "banana por kilo",
  "naranja por kilo",
  "limon por kilo",
  "lechuga crespa",
  "ajo en malla",
  "yerba mate pajarito",
  "yerba pajarito",
  "leche entera 1l",
  "leche descremada 1l",
  "arroz tipo 1",
  "harina 000",
  "azucar 1 kg",
  "fideos spaghetti",
  "aceite girasol",
  "coca cola 2l",
  "agua mineral salus",
  "pan lactal",
  "queso paraguay",
  "mandioca por kilo",
  "locote por kilo",
  "zapallo por kilo",
  "huevos docena",
  "dulce de leche",
  "papel higienico",
];

/** KV TTL for DB suggestion prefix lookups. */
export const SUGGEST_DB_CACHE_TTL_SEC = 5 * 60;

/** Max offer titles to persist per successful explore. */
export const SUGGEST_TITLE_PERSIST_MAX = 5;

/**
 * @typedef {"catalog" | "alias" | "popular"} SuggestSource
 * @typedef {{ text: string, norm: string, source: SuggestSource, hit_count?: number }} SuggestPhrase
 */

/** @type {SuggestPhrase[] | null} */
let corpusCache = null;

/**
 * @param {string} text
 * @param {SuggestSource} source
 * @param {Map<string, SuggestPhrase>} map
 * @param {number} [hitCount]
 */
function addPhrase(text, source, map, hitCount) {
  const raw = String(text || "").trim();
  if (!raw || raw.length < 2) return;
  const norm = normalizeText(raw);
  if (!norm || norm.length < 2) return;
  const prev = map.get(norm);
  const rank = { catalog: 3, alias: 2, popular: 1 };
  if (prev) {
    if ((rank[source] || 0) > (rank[prev.source] || 0)) {
      map.set(norm, { text: raw, norm, source, hit_count: hitCount });
    } else if (source === prev.source && raw.length < prev.text.length) {
      map.set(norm, {
        text: raw,
        norm,
        source,
        hit_count: hitCount ?? prev.hit_count,
      });
    } else if (source === "popular" && prev.source === "popular") {
      const prevHits = prev.hit_count || 1;
      const nextHits = hitCount || 1;
      if (nextHits > prevHits) {
        map.set(norm, { text: raw, norm, source, hit_count: nextHits });
      }
    }
    return;
  }
  map.set(norm, { text: raw, norm, source, hit_count: hitCount });
}

/** @returns {SuggestPhrase[]} */
function getCorpus() {
  if (corpusCache) return corpusCache;
  /** @type {Map<string, SuggestPhrase>} */
  const map = new Map();

  for (const p of CANASTA_PRODUCTS) {
    addPhrase(p.name, "catalog", map);
    if (p.search) addPhrase(p.search, "catalog", map);
  }
  for (const a of SUGGEST_ALIASES) {
    addPhrase(a, "alias", map);
  }

  // Preferred brand spellings as soft aliases (people type typos).
  for (const group of BRAND_SPELLINGS) {
    const preferred = group[0];
    if (preferred) addPhrase(preferred, "alias", map);
  }

  corpusCache = [...map.values()];
  return corpusCache;
}

/**
 * Expand query with light synonym / brand variants for matching only.
 * @param {string} term
 * @returns {string[]}
 */
function matchTerms(term) {
  const out = new Set([term]);
  for (const group of SYNONYM_GROUPS) {
    const norms = group.map((g) => normalizeText(g)).filter(Boolean);
    const hit = norms.find((n) => n.length >= 2 && (term === n || term.includes(n)));
    if (!hit) continue;
    for (const n of norms) {
      if (n.length < 2) continue;
      if (term === hit) out.add(n);
      else if (term.includes(hit)) out.add(term.split(hit).join(n));
    }
  }
  for (const group of BRAND_SPELLINGS) {
    const norms = group.map((g) => normalizeText(g)).filter(Boolean);
    const hit = norms.find((n) => n.length >= 3 && (term === n || term.includes(n)));
    if (!hit) continue;
    const preferred = norms[0];
    if (preferred) {
      if (term === hit) out.add(preferred);
      else out.add(term.split(hit).join(preferred));
    }
  }
  return [...out];
}

/**
 * @param {string} hay
 * @param {string} needle
 */
function scoreMatch(hay, needle) {
  if (!hay || !needle) return 0;
  if (hay === needle) return 120;
  if (hay.startsWith(needle)) return 100 + Math.min(needle.length, 20);
  const spaced = ` ${hay}`;
  if (spaced.includes(` ${needle}`)) return 75 + Math.min(needle.length, 15);
  if (hay.includes(needle)) return 45 + Math.min(needle.length, 10);
  return 0;
}

/**
 * Prefer plain produce over extracto/puré when the query has no qualifier.
 * @param {string} term
 * @param {string} hay
 */
function qualifierPenalty(term, hay) {
  if (
    !/\b(extracto|pure|triturado|salsa|congelad|descremad)\b/.test(term) &&
    /\b(extracto|pure|triturado|salsa|congelad)\b/.test(hay)
  ) {
    return 35;
  }
  return 0;
}

/**
 * Clean an offer title into a suggestion-worthy phrase (or null).
 * @param {string} raw
 * @returns {string|null}
 */
export function cleanSuggestionTitle(raw) {
  let t = String(raw || "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t) return null;
  // Drop trailing price / pack noise common in supermarket titles.
  t = t
    .replace(/\s*[-–—]\s*gs\.?\s*[\d.,]+.*$/i, "")
    .replace(/\s*\(\s*cod\.?\s*\d+.*$/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const norm = normalizeText(t);
  if (!norm || norm.length < 4 || norm.length > 70) return null;
  const digits = (norm.match(/\d/g) || []).length;
  if (digits / norm.length > 0.4) return null;
  // Too many distinct tokens → noisy SKU dump.
  if (norm.split(" ").filter(Boolean).length > 10) return null;
  return t;
}

/**
 * @param {string} q
 * @param {{ limit?: number, extra?: SuggestPhrase[] }} [opts]
 * @returns {{ text: string, source: SuggestSource }[]}
 */
export function suggestQueries(q, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 8, 1), 12);
  const term = normalizeText(q);
  if (!term || term.length < 2) return [];

  const terms = matchTerms(term);
  /** @type {Map<string, SuggestPhrase>} */
  const map = new Map();
  for (const phrase of getCorpus()) {
    addPhrase(phrase.text, phrase.source, map, phrase.hit_count);
  }
  for (const phrase of opts.extra || []) {
    addPhrase(phrase.text, phrase.source || "popular", map, phrase.hit_count);
  }

  /** @type {Map<string, { text: string, source: SuggestSource, score: number }>} */
  const best = new Map();

  for (const phrase of map.values()) {
    let score = 0;
    for (const t of terms) {
      score = Math.max(score, scoreMatch(phrase.norm, t));
    }
    if (score < 45) continue;
    score -= qualifierPenalty(term, phrase.norm);
    if (phrase.source === "catalog") score += 2;
    else if (phrase.source === "popular") {
      const hits = Math.max(1, Number(phrase.hit_count) || 1);
      score += Math.min(8, Math.log2(hits + 1) * 2);
    }
    score += Math.max(0, 12 - phrase.norm.length) * 0.15;
    if (score < 40) continue;

    const prev = best.get(phrase.norm);
    if (!prev || score > prev.score) {
      best.set(phrase.norm, { text: phrase.text, source: phrase.source, score });
    }
  }

  return [...best.values()]
    .sort((a, b) => b.score - a.score || a.text.length - b.text.length)
    .slice(0, limit)
    .map(({ text, source }) => ({ text, source }));
}

/**
 * Load popular DB phrases matching the prefix (KV-cached ~5 min).
 * @param {Record<string, string>} env
 * @param {string} q
 * @param {{ limit?: number }} [opts]
 * @returns {Promise<SuggestPhrase[]>}
 */
export async function fetchDbSuggestions(env, q, opts = {}) {
  if (!supabaseConfig(env)) return [];
  const term = normalizeText(q);
  if (!term || term.length < 2) return [];
  const limit = Math.min(Math.max(Number(opts.limit) || 8, 1), 20);
  const prefix = term.slice(0, 40);

  const cached = await cacheGet(env, "suggest-db-v1", { p: prefix });
  if (Array.isArray(cached?.rows)) {
    return cached.rows;
  }

  try {
    const rows = (await rpc(env, "match_search_suggestions", {
      p_prefix: prefix,
      p_limit: limit,
    })) || [];
    /** @type {SuggestPhrase[]} */
    const phrases = [];
    for (const row of rows) {
      const text = String(row?.phrase || "").trim();
      if (!text) continue;
      const norm = String(row?.normalized || normalizeText(text));
      if (!norm) continue;
      phrases.push({
        text,
        norm,
        source: "popular",
        hit_count: Math.max(1, Number(row?.hit_count) || 1),
      });
    }
    await cachePut(env, "suggest-db-v1", { p: prefix }, { rows: phrases }, SUGGEST_DB_CACHE_TTL_SEC);
    return phrases;
  } catch (e) {
    console.error("suggest_db_failed", e?.message || e);
    return [];
  }
}

/**
 * Catalog + aliases + Supabase popular phrases.
 * @param {Record<string, string>} env
 * @param {string} q
 * @param {{ limit?: number }} [opts]
 */
export async function suggestQueriesLive(env, q, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 8, 1), 12);
  const extra = await fetchDbSuggestions(env, q, { limit: Math.max(limit, 10) });
  return suggestQueries(q, { limit, extra });
}

/**
 * After a successful explore, upsert the user query + top offer titles.
 * Best-effort; never throws to the caller.
 * @param {Record<string, string>} env
 * @param {string} query
 * @param {Array<{ name?: string, relevance?: number }>} candidates
 */
export async function persistExploreSuggestions(env, query, candidates) {
  if (!supabaseConfig(env)) return;
  const q = String(query || "").trim().slice(0, 80);
  const qNorm = normalizeText(q);
  if (!qNorm || qNorm.length < 3) return;
  if (!Array.isArray(candidates) || candidates.length === 0) return;

  /** @type {{ phrase: string, source: "query" | "offer_title" }[]} */
  const items = [{ phrase: q, source: "query" }];
  /** @type {Map<string, string>} */
  const seen = new Map([[qNorm, q]]);

  const ranked = [...candidates]
    .filter((c) => c?.name)
    .sort((a, b) => (Number(b.relevance) || 0) - (Number(a.relevance) || 0));

  for (const c of ranked) {
    if (items.length > SUGGEST_TITLE_PERSIST_MAX) break;
    const cleaned = cleanSuggestionTitle(c.name);
    if (!cleaned) continue;
    const norm = normalizeText(cleaned);
    if (!norm || norm.length < 4 || seen.has(norm)) continue;
    // Skip titles that are just the query repeated.
    if (norm === qNorm) continue;
    seen.set(norm, cleaned);
    items.push({ phrase: cleaned, source: "offer_title" });
  }

  await Promise.allSettled(
    items.map((item) =>
      rpc(env, "upsert_search_suggestion", {
        p_phrase: item.phrase,
        p_source: item.source,
      }),
    ),
  );
}

/** Test helper: clear memoized corpus. */
export function resetSuggestCorpus() {
  corpusCache = null;
}
