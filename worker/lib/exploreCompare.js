/**
 * Build a cross-store comparison from the same explore result set.
 * No scrape, Vision, or LLM — only token overlap + optional confirmed links.
 */

import {
  normalizeText,
  matchScore,
  typeCompatible,
  sizesCompatible,
  guessBrandAliasesFromTitle,
  brandCompatible,
} from "./price.js";
import { pairIsDenied } from "./productLinks.js";

/** Minimum token-overlap to promote a provisional cross-store match. */
export const MIN_COMPARE_SCORE = 0.45;

/**
 * Keep a provisional/suggestion only if size + type + score (+ brand when known) all pass.
 * Confirmed / source rows are never dropped here.
 * @param {string} seedName
 * @param {Record<string, unknown>} row
 * @param {string[]|null} [brandAliases]
 * @returns {boolean}
 */
export function isCoherentCompareMatch(seedName, row, brandAliases = null) {
  if (!row || typeof row !== "object") return false;
  if (row.is_source === true || row.confirmed === true) return true;
  const cand = String(row.name || "");
  if (!cand) return false;
  if (!typeCompatible(seedName, cand)) return false;
  if (!sizesCompatible(seedName, cand)) return false;
  const aliases = brandAliases ?? guessBrandAliasesFromTitle(seedName);
  // When the seed has a detectable brand, do not keep cross-brand provisionals
  // (e.g. Lactolanda / La Pradera for a La Serenísima seed).
  if (aliases.length && !brandCompatible(cand, aliases)) return false;
  const score = Number(row.match_score);
  if (Number.isFinite(score) && score < MIN_COMPARE_SCORE) return false;
  // Cached snapshots sometimes omit score; re-score and enforce min.
  if (!Number.isFinite(score)) {
    return matchScore(seedName, cand) >= MIN_COMPARE_SCORE;
  }
  return true;
}

/**
 * Drop incoherent provisional matches from a cached compare payload (old shares).
 * Recalculates best/worst/savings. Mutates a shallow copy.
 * @param {unknown} compare
 * @returns {Record<string, unknown>|null}
 */
export function revalidateComparePayload(compare) {
  if (!compare || typeof compare !== "object") return null;
  const src = /** @type {Record<string, unknown>} */ (compare);
  const matchesIn = Array.isArray(src.matches) ? src.matches : [];
  const suggestionsIn = Array.isArray(src.suggestions) ? src.suggestions : [];
  const seedRow = matchesIn.find((m) => m && m.is_source === true);
  const seedName = String(
    src.product_name || src.search_query || seedRow?.name || "",
  ).trim();
  if (!seedName) return { ...src };

  const brandAliases = guessBrandAliasesFromTitle(seedName);
  const matches = matchesIn.filter((m) =>
    isCoherentCompareMatch(seedName, m, brandAliases),
  );
  const suggestions = suggestionsIn.filter((s) =>
    isCoherentCompareMatch(seedName, s, brandAliases),
  );

  // Promote best coherent suggestion per store onto the board (e.g. stale share
  // had Lactolanda as match but Serenísima sat in suggestions).
  /** @type {Map<string, Record<string, unknown>>} */
  const bestSug = new Map();
  for (const s of suggestions) {
    if (!s || typeof s !== "object") continue;
    const sid = String(s.store_id || "");
    if (!sid) continue;
    const prev = bestSug.get(sid);
    if (!prev || Number(s.match_score) > Number(prev.match_score)) {
      bestSug.set(sid, s);
    }
  }
  for (const [, s] of bestSug) {
    const sid = String(s.store_id || "");
    if (matches.some((m) => String(m?.store_id || "") === sid)) continue;
    matches.push({ ...s, provisional: true });
  }

  const prices = matches
    .map((m) => Number(m?.price_gs))
    .filter((n) => Number.isFinite(n) && n > 0);
  const best_price_gs = prices.length ? Math.min(...prices) : null;
  const worst_price_gs = prices.length ? Math.max(...prices) : null;

  return {
    ...src,
    matches,
    suggestions,
    best_price_gs,
    worst_price_gs,
    savings_gs:
      best_price_gs != null && worst_price_gs != null
        ? worst_price_gs - best_price_gs
        : 0,
  };
}

/**
 * @param {string} queryName
 * @param {Array<Record<string, unknown>>} candidates
 * @param {{ store_id?: string, external_id?: string, id?: string }} source
 * @param {Array<Record<string, unknown>>} [confirmedLinks]
 * @param {{ SEARCH_CACHE?: KVNamespace }|null} [env]
 */
export async function buildCompareFromExplore(
  queryName,
  candidates,
  source,
  confirmedLinks = [],
  env = null,
) {
  const name = String(queryName || source?.name || "").trim();
  const sourceStore = String(source?.store_id || "");
  const sourceExt = String(source?.external_id || "");
  const sourceId = String(source?.id || `${sourceStore}:${sourceExt}`);
  const brandAliases = guessBrandAliasesFromTitle(name);

  /** @type {Array<Record<string, unknown>>} */
  const matches = [];

  // Source pick first
  const sourceRow = (candidates || []).find((c) => String(c.id) === sourceId) || {
    ...source,
    name,
    is_source: true,
  };
  matches.push({
    id: sourceId,
    store_id: sourceStore,
    store_name: sourceRow.store_name || sourceStore,
    external_id: sourceExt,
    name: String(sourceRow.name || name),
    price_gs: Number(sourceRow.price_gs) || null,
    url: sourceRow.url || null,
    image_url: sourceRow.image_url || null,
    match_via: "user_pick",
    is_source: true,
    confirmed: true,
  });

  const confirmedByStore = new Map();
  for (const link of confirmedLinks || []) {
    const sid = String(link.store_id || "");
    if (!sid || sid === sourceStore) continue;
    confirmedByStore.set(sid, {
      id: `${sid}:${link.external_id}`,
      store_id: sid,
      store_name: link.store_name || sid,
      external_id: String(link.external_id || ""),
      name: String(link.name || ""),
      price_gs: Number(link.price_gs) || null,
      url: link.url || null,
      image_url: link.image_url || null,
      match_via: "user_link",
      is_source: false,
      confirmed: true,
      match_score: 1,
    });
  }

  /** @type {Map<string, Record<string, unknown>[]>} */
  const byStore = new Map();
  for (const c of candidates || []) {
    const sid = String(c.store_id || "");
    if (!sid || sid === sourceStore) continue;
    if (String(c.id) === sourceId) continue;
    const list = byStore.get(sid) || [];
    list.push(c);
    byStore.set(sid, list);
  }

  /** @type {Array<Record<string, unknown>>} */
  const suggestions = [];

  for (const [sid, list] of byStore) {
    if (confirmedByStore.has(sid)) {
      matches.push(confirmedByStore.get(sid));
      continue;
    }

    const ranked = [...list]
      .map((c) => ({
        ...c,
        match_score: matchScore(name, String(c.name || "")),
      }))
      .filter(
        (c) =>
          typeCompatible(name, String(c.name || "")) &&
          sizesCompatible(name, String(c.name || "")) &&
          Number(c.match_score) >= MIN_COMPARE_SCORE,
      )
      .sort(
        (a, b) =>
          b.match_score - a.match_score ||
          Number(a.price_gs) - Number(b.price_gs),
      );

    // If the seed has a brand, only provisional-match same-brand offers.
    // Better leave the store empty than show Lactolanda for La Serenísima.
    const pool = brandAliases.length
      ? ranked.filter((c) => brandCompatible(String(c.name || ""), brandAliases))
      : ranked;

    const top = pool.slice(0, 3);
    for (const c of top) {
      const ref = {
        store_id: sid,
        external_id: String(c.external_id || ""),
        name: String(c.name || ""),
        price_gs: Number(c.price_gs) || null,
        url: c.url || null,
        image_url: c.image_url || null,
      };
      if (env && sourceExt) {
        const denied = await pairIsDenied(
          env,
          { store_id: sourceStore, external_id: sourceExt },
          ref,
        );
        if (denied) continue;
      }
      suggestions.push({
        id: String(c.id || `${sid}:${c.external_id}`),
        store_id: sid,
        store_name: c.store_name || sid,
        external_id: ref.external_id,
        name: ref.name,
        price_gs: ref.price_gs,
        url: ref.url,
        image_url: ref.image_url,
        match_via: "explore_candidate",
        is_source: false,
        confirmed: false,
        match_score: c.match_score,
      });
    }
  }

  // Also surface confirmed links whose store had no explore hits
  for (const [sid, row] of confirmedByStore) {
    if (!matches.some((m) => m.store_id === sid && m.confirmed)) {
      matches.push(row);
    }
  }

  // Best suggestion per store → provisional "matches" for price board
  /** @type {Map<string, Record<string, unknown>>} */
  const bestSug = new Map();
  for (const s of suggestions) {
    const prev = bestSug.get(s.store_id);
    if (!prev || s.match_score > prev.match_score) bestSug.set(s.store_id, s);
  }
  for (const [, s] of bestSug) {
    if (!matches.some((m) => m.store_id === s.store_id)) {
      matches.push({ ...s, provisional: true });
    }
  }

  matches.sort((a, b) => {
    const pa = Number(a.price_gs);
    const pb = Number(b.price_gs);
    if (!Number.isFinite(pa)) return 1;
    if (!Number.isFinite(pb)) return -1;
    return pa - pb;
  });

  const prices = matches
    .map((m) => Number(m.price_gs))
    .filter((n) => Number.isFinite(n) && n > 0);
  const best_price_gs = prices.length ? Math.min(...prices) : null;
  const worst_price_gs = prices.length ? Math.max(...prices) : null;

  return {
    ok: true,
    paradigm: "explore_compare",
    product_name: name,
    resolved_name: name,
    resolved_via: "title",
    search_query: name,
    query: normalizeText(name),
    matches,
    suggestions,
    missing: [],
    errors: [],
    best_price_gs,
    worst_price_gs,
    savings_gs:
      best_price_gs != null && worst_price_gs != null ? worst_price_gs - best_price_gs : 0,
    cached: false,
  };
}
