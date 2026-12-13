import { cacheQueryKey } from "./searchCache.js";

const FEATURED_KEY = "featured:user-comparisons";
const MAX_ITEMS = 48;
/** Keep user comparisons for 7 days without refresh. */
const FEATURED_TTL_SEC = 7 * 24 * 60 * 60;

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function readList(env) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.get) return [];
  try {
    const raw = await kv.get(FEATURED_KEY, "json");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {Array<Record<string, unknown>>} list
 */
async function writeList(env, list) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.put) return;
  try {
    await kv.put(FEATURED_KEY, JSON.stringify(list), {
      expirationTtl: FEATURED_TTL_SEC,
    });
  } catch {
    /* best-effort */
  }
}

/**
 * Persist a user-driven cross-store comparison for the featured section.
 * Only stores with 2+ priced matches (specific products users already compared).
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{
 *   product_name?: string,
 *   matches?: Array<Record<string, unknown>>,
 *   suggested_slug?: string|null,
 * }} detail
 */
export async function recordUserComparison(env, detail) {
  const name = String(detail?.product_name || "").trim().slice(0, 200);
  if (name.length < 2) return;

  const matches = (Array.isArray(detail.matches) ? detail.matches : [])
    .filter((m) => m && Number(m.price_gs) > 0 && m.store_id)
    .map((m) => ({
      store_id: String(m.store_id).slice(0, 40),
      store_name: String(m.store_name || m.store_id).slice(0, 80),
      external_id: String(m.external_id || "").slice(0, 120),
      name: String(m.name || name).slice(0, 240),
      price_gs: Math.round(Number(m.price_gs)),
      url: m.url ? String(m.url).slice(0, 500) : null,
      is_source: Boolean(m.is_source),
    }));

  // one row per store (cheapest)
  const byStore = new Map();
  for (const m of matches) {
    const prev = byStore.get(m.store_id);
    if (!prev || m.price_gs < prev.price_gs) byStore.set(m.store_id, m);
  }
  const unique = [...byStore.values()];
  if (unique.length < 2) return;

  const prices = unique.map((m) => m.price_gs);
  const best_price_gs = Math.min(...prices);
  const worst_price_gs = Math.max(...prices);
  const savings_gs = worst_price_gs - best_price_gs;
  if (savings_gs <= 0) return;

  const id = cacheQueryKey(name);
  const now = new Date().toISOString();
  const list = await readList(env);
  const existing = list.find((x) => x.id === id);
  const entry = {
    id,
    name,
    slug: detail.suggested_slug || existing?.slug || null,
    best_price_gs,
    worst_price_gs,
    savings_gs,
    store_count: unique.length,
    matches: unique,
    hit_count: (Number(existing?.hit_count) || 0) + 1,
    updated_at: now,
    created_at: existing?.created_at || now,
  };

  const next = [entry, ...list.filter((x) => x.id !== id)]
    .sort((a, b) => {
      const sav = (Number(b.savings_gs) || 0) - (Number(a.savings_gs) || 0);
      if (sav !== 0) return sav;
      return String(b.updated_at || "").localeCompare(String(a.updated_at || ""));
    })
    .slice(0, MAX_ITEMS);

  await writeList(env, next);
}
