/**
 * User star ratings on cross-store comparisons — training signal for match quality.
 * Live store: Workers KV. Local mirror: worker/data/match-feedback.json (via npm run feedback:pull).
 * ★≤2 auto-blocks those product↔offer pairs (see matchDeny.js).
 */

import {
  applyFeedbackToMatchDenies,
  rebuildMatchDeniesFromEntries,
} from "./matchDeny.js";
import {
  applyFeedbackToLearnedRules,
  rebuildLearnedRulesFromEntries,
} from "./matchLearn.js";

const FEEDBACK_KEY = "feedback:match-ratings";
const MAX_ENTRIES = 400;

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 */
async function readEntries(env) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.get) return [];
  try {
    const raw = await kv.get(FEEDBACK_KEY, "json");
    return Array.isArray(raw?.entries) ? raw.entries : Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {Array<Record<string, unknown>>} entries
 */
async function writeEntries(env, entries) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.put) return;
  const payload = {
    updated_at: new Date().toISOString(),
    count: entries.length,
    entries,
  };
  await kv.put(FEEDBACK_KEY, JSON.stringify(payload), {
    expirationTtl: 60 * 60 * 24 * 180, // ~6 months
  });
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{
 *   rating: number,
 *   product_name: string,
 *   search_query?: string,
 *   matches?: Array<Record<string, unknown>>,
 *   missing?: Array<Record<string, unknown>>,
 *   comment?: string,
 * }} body
 */
export async function saveMatchFeedback(env, body) {
  const rating = Math.round(Number(body.rating));
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    return { ok: false, error: "Calificación inválida (1 a 5)." };
  }
  const product_name = String(body.product_name || "").trim().slice(0, 240);
  if (product_name.length < 2) {
    return { ok: false, error: "Falta el nombre del producto." };
  }

  const matches = (Array.isArray(body.matches) ? body.matches : [])
    .slice(0, 6)
    .map((m) => ({
      store_id: String(m.store_id || "").slice(0, 40),
      store_name: String(m.store_name || m.store_id || "").slice(0, 80),
      name: String(m.name || "").slice(0, 240),
      price_gs: Number(m.price_gs) || null,
      external_id: String(m.external_id || "").slice(0, 120),
      url: m.url ? String(m.url).slice(0, 500) : null,
      is_source: Boolean(m.is_source),
    }))
    .filter((m) => m.store_id && m.name);

  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const entry = {
    id,
    rating,
    product_name,
    search_query: String(body.search_query || "").slice(0, 160) || null,
    matches,
    missing: Array.isArray(body.missing)
      ? body.missing.slice(0, 6).map((m) => ({
          store_id: String(m.store_id || "").slice(0, 40),
          store_name: String(m.store_name || "").slice(0, 80),
          status: String(m.status || "").slice(0, 40),
        }))
      : [],
    comment: String(body.comment || "").trim().slice(0, 300) || null,
    created_at: new Date().toISOString(),
    reviewed: false,
  };

  const prev = await readEntries(env);
  const next = [entry, ...prev].slice(0, MAX_ENTRIES);
  await writeEntries(env, next);

  let denied = 0;
  let learned = { conflicts_added: 0, goods_added: 0 };
  if (rating <= 2) {
    const applied = await applyFeedbackToMatchDenies(env, entry);
    denied = applied.denied || 0;
  }
  try {
    learned = await applyFeedbackToLearnedRules(env, entry);
  } catch {
    /* best-effort */
  }

  return {
    ok: true,
    id,
    rating,
    auto_denied: denied,
    learned_conflicts: learned.conflicts_added || 0,
    learned_goods: learned.goods_added || 0,
  };
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{ maxRating?: number, limit?: number }} [opts]
 */
export async function exportMatchFeedback(env, opts = {}) {
  const entries = await readEntries(env);
  const maxRating = opts.maxRating != null ? Number(opts.maxRating) : null;
  const limit = Math.min(Math.max(Number(opts.limit) || 400, 1), 500);
  let list = entries;
  if (Number.isFinite(maxRating)) {
    list = list.filter((e) => Number(e.rating) <= maxRating);
  }
  list = list.slice(0, limit);

  const low = entries.filter((e) => Number(e.rating) <= 2);
  // Keep deny-list + learned rules in sync with stored ratings.
  try {
    await rebuildMatchDeniesFromEntries(env, entries);
    await rebuildLearnedRulesFromEntries(env, entries);
  } catch {
    /* best-effort */
  }
  return {
    updated_at: new Date().toISOString(),
    total: entries.length,
    low_rating_count: low.length,
    entries: list,
    /** Convenience: only ★1–★2 for training fixes */
    needs_review: low.filter((e) => !e.reviewed).slice(0, 100),
  };
}
