/**
 * Auto-adjust matching from star feedback.
 * ★≤2 → deny that product↔offer pair for future Comparar.
 * Trust users for now; /api/feedback already rate-limits by IP.
 */
import { normalizeText } from "./price.js";

const DENY_KEY = "feedback:match-denies";
const DENY_TTL_SEC = 60 * 60 * 24 * 180;
const LOW_RATING_MAX = 2;

/**
 * @param {string} storeId
 * @param {string} [externalId]
 * @param {string} [name]
 */
export function offerDenyKey(storeId, externalId, name) {
  const sid = String(storeId || "").slice(0, 40);
  const eid = String(externalId || "").trim();
  if (sid && eid) return `${sid}:id:${eid.slice(0, 120)}`;
  const n = normalizeText(name || "").slice(0, 160);
  if (sid && n) return `${sid}:name:${n}`;
  return "";
}

/** @param {string} productName */
export function productDenyScope(productName) {
  return normalizeText(productName || "").slice(0, 160);
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @returns {Promise<Record<string, Record<string, { at: string, rating: number, offer_name?: string }>>>}
 */
export async function readMatchDenies(env) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.get) return {};
  try {
    const raw = await kv.get(DENY_KEY, "json");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw.by_product || raw : {};
  } catch {
    return {};
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {Record<string, Record<string, unknown>>} byProduct
 */
async function writeMatchDenies(env, byProduct) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.put) return;
  await kv.put(
    DENY_KEY,
    JSON.stringify({
      updated_at: new Date().toISOString(),
      by_product: byProduct,
    }),
    { expirationTtl: DENY_TTL_SEC },
  );
}

/**
 * @param {{ name?: string, external_id?: string, store_id?: string }} offer
 * @param {Set<string>} denied
 */
export function isOfferDenied(offer, denied) {
  if (!denied?.size) return false;
  const byId = offerDenyKey(offer.store_id, offer.external_id, "");
  if (byId && denied.has(byId)) return true;
  const byName = offerDenyKey(offer.store_id, "", offer.name);
  return Boolean(byName && denied.has(byName));
}

/**
 * Apply ★≤2: block non-source matches for this product name.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{
 *   rating: number,
 *   product_name: string,
 *   matches?: Array<Record<string, unknown>>,
 * }} entry
 * @returns {Promise<{ denied: number }>}
 */
export async function applyFeedbackToMatchDenies(env, entry) {
  const rating = Math.round(Number(entry.rating));
  if (!Number.isFinite(rating) || rating > LOW_RATING_MAX) {
    return { denied: 0 };
  }
  const scope = productDenyScope(entry.product_name);
  if (!scope) return { denied: 0 };

  const matches = Array.isArray(entry.matches) ? entry.matches : [];
  const rejected = matches.filter((m) => m && !m.is_source && m.store_id && (m.external_id || m.name));
  if (!rejected.length) return { denied: 0 };

  const all = await readMatchDenies(env);
  const bag = { ...(all[scope] || {}) };
  const at = new Date().toISOString();
  let denied = 0;
  for (const m of rejected) {
    const key = offerDenyKey(m.store_id, m.external_id, m.name);
    if (!key) continue;
    bag[key] = {
      at,
      rating,
      offer_name: String(m.name || "").slice(0, 240),
      store_id: String(m.store_id),
    };
    denied += 1;
  }
  all[scope] = bag;
  await writeMatchDenies(env, all);
  return { denied };
}

/**
 * Rebuild deny map from all stored low ratings (idempotent).
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {Array<Record<string, unknown>>} entries
 */
export async function rebuildMatchDeniesFromEntries(env, entries) {
  /** @type {Record<string, Record<string, unknown>>} */
  const byProduct = {};
  for (const entry of entries || []) {
    const rating = Math.round(Number(entry.rating));
    if (!Number.isFinite(rating) || rating > LOW_RATING_MAX) continue;
    const scope = productDenyScope(entry.product_name);
    if (!scope) continue;
    const bag = byProduct[scope] || {};
    for (const m of entry.matches || []) {
      if (!m || m.is_source) continue;
      const key = offerDenyKey(m.store_id, m.external_id, m.name);
      if (!key) continue;
      bag[key] = {
        at: entry.created_at || new Date().toISOString(),
        rating,
        offer_name: String(m.name || "").slice(0, 240),
        store_id: String(m.store_id),
      };
    }
    if (Object.keys(bag).length) byProduct[scope] = bag;
  }
  await writeMatchDenies(env, byProduct);
  return { products: Object.keys(byProduct).length };
}
