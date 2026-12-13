/**
 * Match receipt lines to market offers via explore + compare heuristics.
 * Savings: paid subtotal vs best market line total (Gs/kg for weight items).
 */

import { exploreRelatedOffers, mapPool } from "./explore.js";
import {
  isCoherentCompareMatch,
  MIN_COMPARE_SCORE,
} from "./exploreCompare.js";
import {
  matchScore,
  normalizeText,
  sizesCompatible,
  typeCompatible,
} from "./price.js";
import { detectPackPromo, isPlaceholderReceiptName } from "./receiptParse.js";
import { cacheGet, cachePut, cacheQueryKey } from "./searchCache.js";

/** Lines per /match stream tick (client keeps calling until remaining=0). */
export const RECEIPT_MATCH_BATCH = 2;
/** How many receipt lines to explore at once inside a batch. */
export const RECEIPT_MATCH_CONCURRENCY = 1;
/** Hard cap so one slow store scrape cannot freeze the whole batch. */
const RECEIPT_EXPLORE_TIMEOUT_MS = 12_000;
export const RECEIPT_MATCH_MIN_SCORE = Math.max(MIN_COMPARE_SCORE, 0.45);
const MATCH_CACHE_NS = "receipt-match-v1";

/**
 * Market line total for a receipt row given a best unit (or per-kg) price.
 * @param {{ sold_by?: string, qty?: number|null, weight_g?: number|null, subtotal_gs?: number|null }} line
 * @param {number} bestUnitOrKgGs
 * @returns {number|null}
 */
export function marketLineTotalGs(line, bestUnitOrKgGs) {
  const best = Number(bestUnitOrKgGs);
  if (!Number.isFinite(best) || best <= 0) return null;
  if (line.sold_by === "weight") {
    const g = Number(line.weight_g);
    if (!Number.isFinite(g) || g <= 0) return null;
    return Math.round((g / 1000) * best);
  }
  const q = Number(line.qty);
  if (!Number.isFinite(q) || q <= 0) return null;
  return Math.round(q * best);
}

/**
 * Savings = max(0, paid − market). Negative → already cheap (0).
 * @param {number|null|undefined} paidGs
 * @param {number|null|undefined} marketGs
 * @returns {number}
 */
export function lineSavingsGs(paidGs, marketGs) {
  const paid = Number(paidGs);
  const market = Number(marketGs);
  if (!Number.isFinite(paid) || paid <= 0) return 0;
  if (!Number.isFinite(market) || market <= 0) return 0;
  return Math.max(0, Math.round(paid - market));
}

/**
 * Candidate looks like a pack when the seed asks for a pack (or vice versa).
 * @param {string} seedName
 * @param {string} candName
 * @returns {boolean} true when pack mismatch is risky
 */
export function packMismatch(seedName, candName) {
  const seed = detectPackPromo(seedName);
  const cand = detectPackPromo(candName);
  if (seed.has_pack && !cand.has_pack) return true;
  if (seed.has_pack && cand.has_pack && seed.pack_n && cand.pack_n && seed.pack_n !== cand.pack_n) {
    return true;
  }
  if (seed.has_promo && !cand.has_promo) {
    // Soft: promo seed without promo candidate — still ok if sizes match.
  }
  return false;
}

/**
 * Pick best candidate from explore results for a receipt line.
 * @param {string} query
 * @param {Array<Record<string, unknown>>} candidates
 * @param {{ sold_by?: string, name_raw?: string }} line
 * @returns {{
 *   status: 'matched'|'needs_review'|'unmatched',
 *   score: number,
 *   best: Record<string, unknown>|null,
 *   top: Array<Record<string, unknown>>,
 *   reason?: string
 * }}
 */
export function pickReceiptMatch(query, candidates, line = {}) {
  const q = String(query || line.name_raw || "").trim();
  const list = Array.isArray(candidates) ? candidates : [];
  if (!q || !list.length) {
    return { status: "unmatched", score: 0, best: null, top: [], reason: "no_candidates" };
  }

  const scored = list
    .map((c) => {
      const name = String(c?.name || "");
      let score = Number(c?.relevance);
      if (!Number.isFinite(score)) score = matchScore(q, name);
      // Size/type gates — soft penalty rather than hard drop for weight produce.
      if (!typeCompatible(q, name)) score -= 0.35;
      if (!sizesCompatible(q, name) && line.sold_by !== "weight") score -= 0.25;
      if (packMismatch(q, name)) score -= 0.4;
      return { ...c, match_score: score };
    })
    .filter((c) => Number(c.match_score) >= 0.25)
    .sort((a, b) => Number(b.match_score) - Number(a.match_score) || Number(a.price_gs) - Number(b.price_gs));

  const top = scored.slice(0, 5);
  const best = top[0] || null;
  if (!best) {
    return { status: "unmatched", score: 0, best: null, top: [], reason: "low_score" };
  }

  const score = Number(best.match_score) || 0;
  const packBad = packMismatch(q, String(best.name || ""));
  const coherent = isCoherentCompareMatch(q, {
    name: best.name,
    match_score: score,
    store_id: best.store_id,
  });

  if (score < RECEIPT_MATCH_MIN_SCORE || packBad || !coherent) {
    return {
      status: "needs_review",
      score,
      best,
      top,
      reason: packBad ? "pack_mismatch" : score < RECEIPT_MATCH_MIN_SCORE ? "weak_score" : "incoherent",
    };
  }

  // Ambiguous: second candidate within 0.05 and different store/name.
  const second = top[1];
  if (
    second &&
    Math.abs(Number(second.match_score) - score) < 0.05 &&
    normalizeText(String(second.name)) !== normalizeText(String(best.name))
  ) {
    return { status: "needs_review", score, best, top, reason: "ambiguous" };
  }

  return { status: "matched", score, best, top };
}

/**
 * @param {Record<string, unknown>} line
 * @param {ReturnType<typeof pickReceiptMatch>} pick
 * @param {{ best_price_gs?: number|null, best_store_id?: string|null }} [compare]
 */
export function buildLineMatchPatch(line, pick, compare = {}) {
  const best = pick.best;
  const bestPrice =
    Number(compare.best_price_gs) ||
    Number(best?.price_gs) ||
    null;
  const marketTotal = marketLineTotalGs(line, bestPrice);
  const savings = lineSavingsGs(line.subtotal_gs, marketTotal);

  return {
    match_status: pick.status,
    match_score: pick.score,
    match_name: best ? String(best.name || "").slice(0, 240) : null,
    match_store_id: best ? String(best.store_id || "") : null,
    match_external_id: best ? String(best.external_id || "") : null,
    match_url: best?.url ? String(best.url).slice(0, 500) : null,
    match_image_url: best?.image_url ? String(best.image_url).slice(0, 500) : null,
    best_price_gs: bestPrice,
    best_store_id: compare.best_store_id || (best ? String(best.store_id || "") : null),
    market_unit_price_gs: bestPrice,
    market_line_total_gs: marketTotal,
    savings_gs: savings,
    candidates: (pick.top || []).slice(0, 5).map((c) => ({
      store_id: c.store_id,
      store_name: c.store_name,
      external_id: c.external_id,
      name: c.name,
      price_gs: c.price_gs,
      match_score: c.match_score,
      url: c.url || null,
      image_url: c.image_url || null,
    })),
    meta: {
      reason: pick.reason || null,
      disclaimer: "online_vs_ticket",
    },
  };
}

/**
 * Explore + pick for one line (uses KV explore cache).
 * @param {Record<string, any>} env
 * @param {Record<string, unknown>} line
 */
export async function matchReceiptLine(env, line) {
  const rawName = String(line.name_raw || "").trim();
  const query = String(line.search_query || rawName || "").trim();
  // Placeholder "Producto 779…" must not hit explore — yields unrelated herbs/spices.
  if (!query || query.length < 2 || isPlaceholderReceiptName(rawName) || isPlaceholderReceiptName(query)) {
    return buildLineMatchPatch(line, {
      status: "needs_review",
      score: 0,
      best: null,
      top: [],
      reason: isPlaceholderReceiptName(rawName) || isPlaceholderReceiptName(query)
        ? "missing_name"
        : "empty_query",
    });
  }

  const cacheKey = cacheQueryKey(`${query}|${line.sold_by || "unit"}`);
  const cached = await cacheGet(env, MATCH_CACHE_NS, { q: cacheKey });
  if (cached?.patch && cached?.query === query) {
    return { ...cached.patch, meta: { ...(cached.patch.meta || {}), cache_hit: true } };
  }

  let explore;
  let exploreTimer = null;
  try {
    // Smaller per-store cap — receipts need speed more than deep recall.
    explore = await Promise.race([
      exploreRelatedOffers(env, query, { limitPerStore: 3 }),
      new Promise((_, reject) => {
        exploreTimer = setTimeout(
          () => reject(new Error("explore_timeout")),
          RECEIPT_EXPLORE_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (e) {
    return buildLineMatchPatch(line, {
      status: "unmatched",
      score: 0,
      best: null,
      top: [],
      reason: String(e?.message || e).slice(0, 80),
    });
  } finally {
    if (exploreTimer) clearTimeout(exploreTimer);
  }

  const candidates = Array.isArray(explore?.candidates) ? explore.candidates : [];
  const pick = pickReceiptMatch(query, candidates, line);

  // Skip buildCompareFromExplore (extra work). Among near-tied matches, use
  // the cheapest price so savings still reflect the best online offer.
  let compare = {};
  if (pick.best) {
    const floor = Number(pick.score) - 0.08;
    const pool = (pick.top || []).filter((c) => {
      const s = Number(c.match_score);
      const p = Number(c.price_gs);
      return Number.isFinite(s) && s >= floor && Number.isFinite(p) && p > 0;
    });
    const cheapest =
      pool.sort((a, b) => Number(a.price_gs) - Number(b.price_gs))[0] || pick.best;
    compare = {
      best_price_gs: Number(cheapest.price_gs) || Number(pick.best.price_gs) || null,
      best_store_id: String(cheapest.store_id || pick.best.store_id || "") || null,
    };
  }

  const patch = buildLineMatchPatch(line, pick, compare);
  try {
    await cachePut(env, MATCH_CACHE_NS, { q: cacheKey }, {
      query,
      patch,
      cached_at: new Date().toISOString(),
    });
  } catch {
    /* KV optional */
  }
  return patch;
}

/**
 * Match a batch of pending lines; calls onProgress per item.
 * @param {Record<string, any>} env
 * @param {Array<Record<string, unknown>>} lines
 * @param {{
 *   limit?: number,
 *   skip?: number[],
 *   onProgress?: (ev: Record<string, unknown>) => Promise<void>|void,
 *   updateLine?: (lineNo: number, patch: Record<string, unknown>) => Promise<void>,
 * }} [opts]
 */
export async function matchReceiptLinesBatch(env, lines, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || RECEIPT_MATCH_BATCH, 1), 4);
  const skip = new Set((opts.skip || []).map(Number));
  const pending = (lines || []).filter(
    (l) =>
      !skip.has(Number(l.line_no)) &&
      (!l.match_status || l.match_status === "pending"),
  );
  const batch = pending.slice(0, limit);
  let matched = 0;
  let needsReview = 0;
  let unmatched = 0;

  // Fire item_start up front so the UI lists work in flight, then explore in parallel.
  if (opts.onProgress) {
    for (const line of batch) {
      await opts.onProgress({
        type: "item_start",
        line_no: Number(line.line_no),
        name: line.name_raw,
      });
    }
  }

  const settled = await mapPool(batch, RECEIPT_MATCH_CONCURRENCY, async (line) => {
    const lineNo = Number(line.line_no);
    let patch;
    try {
      patch = await matchReceiptLine(env, line);
    } catch (e) {
      patch = {
        match_status: "unmatched",
        match_score: 0,
        savings_gs: 0,
        meta: { reason: String(e?.message || e).slice(0, 80) },
      };
    }
    if (opts.updateLine) await opts.updateLine(lineNo, patch);
    return { line, lineNo, patch };
  });

  for (const outcome of settled) {
    if (outcome.status !== "fulfilled") {
      unmatched += 1;
      continue;
    }
    const { line, lineNo, patch } = outcome.value;
    if (patch.match_status === "matched" || patch.match_status === "confirmed") matched += 1;
    else if (patch.match_status === "needs_review") needsReview += 1;
    else unmatched += 1;

    if (opts.onProgress) {
      await opts.onProgress({
        type: "item_done",
        line_no: lineNo,
        name: line.name_raw,
        match_status: patch.match_status,
        match_name: patch.match_name,
        match_score: patch.match_score,
        paid_gs: line.subtotal_gs,
        market_gs: patch.market_line_total_gs,
        savings_gs: patch.savings_gs,
        best_store_id: patch.best_store_id,
        meta: patch.meta || null,
      });
    }
  }

  return {
    attempted: batch.length,
    matched,
    needs_review: needsReview,
    unmatched,
    remaining: Math.max(0, pending.length - batch.length),
    done_line_nos: batch.map((l) => Number(l.line_no)),
  };
}
