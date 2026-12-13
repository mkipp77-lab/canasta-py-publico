import {
  normalizeText,
  matchScore,
  extractSizes,
  sizesCompatible,
  typeCompatible,
} from "./price.js";
import {
  searchSuperseis,
  searchStock,
  searchCasaRica,
  searchFortis,
  searchArete,
  searchSanCayetano,
  searchSupermas,
  searchLosJardines,
  searchBiggie,
  searchSalemma,
} from "../connectors/index.js";
import { resolveCanastaSlug } from "./resolve.js";
import { cacheGet, cachePut, cacheQueryKey, SEARCH_CACHE_TTL_SEC } from "./searchCache.js";
import { safeHttpUrl } from "./sanitize.js";
import { exploreSearchQueries, tokenCoveredBy } from "./synonyms.js";
import { persistExploreSuggestions } from "./suggest.js";
import { offersFromGoogleLinks } from "./productPage.js";
import { STORE_URL_HOSTS, safeStoreOfferUrl } from "./sanitize.js";
import { looksLikeStoreProductUrl } from "./googleImageSearch.js";

const STORES = [
  { id: "superseis", name: "Superseis", search: searchSuperseis },
  { id: "stock", name: "Stock", search: searchStock },
  { id: "casarica", name: "Casa Rica", search: searchCasaRica },
  { id: "fortis", name: "Fortis", search: searchFortis },
  { id: "arete", name: "Areté", search: searchArete },
  { id: "sancayetano", name: "San Cayetano", search: searchSanCayetano },
  { id: "supermas", name: "Supermas", search: searchSupermas },
  { id: "losjardines", name: "Los Jardines", search: searchLosJardines },
  { id: "biggie", name: "Biggie", search: searchBiggie },
  { id: "salemma", name: "Salemma", search: searchSalemma },
];

/** How many storefronts to scrape at once (avoids hammering all sites). */
const STORE_CONCURRENCY = 4;

/**
 * Run async work over items with a fixed concurrency limit.
 * Preserves input order in the returned settled results.
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<PromiseSettledResult<R>[]>}
 */
export async function mapPool(items, concurrency, fn) {
  const n = items.length;
  /** @type {PromiseSettledResult<R>[]} */
  const results = new Array(n);
  if (!n) return results;
  const limit = Math.max(1, Math.min(concurrency, n));
  let next = 0;

  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (true) {
        const i = next++;
        if (i >= n) return;
        try {
          results[i] = { status: "fulfilled", value: await fn(items[i], i) };
        } catch (reason) {
          results[i] = { status: "rejected", reason };
        }
      }
    }),
  );
  return results;
}

/**
 * Light relevance for explore: token overlap (with synonyms) + size when asked.
 * @param {string} query
 * @param {string} name
 */
export function isRelatedOffer(query, name) {
  const q = normalizeText(query);
  const n = normalizeText(name);
  if (!q || !n) return false;
  if (!sizesCompatible(query, name)) return false;
  if (!typeCompatible(query, name)) return false;
  const tokens = q.split(" ").filter((t) => t.length > 2);
  if (!tokens.length) return tokenCoveredBy(q, n);
  const hits = tokens.filter((t) => tokenCoveredBy(t, n)).length;
  return hits >= Math.min(tokens.length, 1) && hits / tokens.length >= 0.4;
}

/**
 * Explore ranking: product-name overlap + boost when size matches the query.
 * (matchScore alone ignores "kilo"/"kg", so extractos used to outrank fresco.)
 * @param {string} query
 * @param {string} name
 */
export function exploreRelevance(query, name) {
  let score = matchScore(query, name);
  if (extractSizes(query).length) {
    score += sizesCompatible(query, name) ? 0.55 : -0.25;
  }
  return score;
}

/**
 * Scrape + cache one storefront query string.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{ id: string, search: Function }} store
 * @param {string} query
 */
async function searchStoreOnce(env, store, query) {
  const qKey = cacheQueryKey(query);
  const hit = await cacheGet(env, "store-search-v5", { store: store.id, q: qKey });
  if (Array.isArray(hit?.offers)) {
    return { offers: hit.offers, from_cache: true };
  }
  const offers = await store.search(query);
  const safe = (offers || [])
    .filter((o) => o?.name && o?.external_id != null && Number.isFinite(Number(o.price_gs)))
    .slice(0, 40)
    .map((o) => ({
      external_id: String(o.external_id),
      name: String(o.name).slice(0, 240),
      price_gs: Math.round(Number(o.price_gs)),
      url: o.url ? String(o.url).slice(0, 500) : null,
      image_url: safeHttpUrl(o.image_url),
    }));
  await cachePut(env, "store-search-v5", { store: store.id, q: qKey }, {
    offers: safe,
    cached_at: new Date().toISOString(),
  });
  return { offers: safe, from_cache: false };
}

/**
 * Shared store search: try a few query variants (kilo→kg, head noun) and merge.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{ id: string, search: Function }} store
 * @param {string} query
 */
async function searchStoreCached(env, store, query) {
  const variants = exploreSearchQueries(query);
  const wantSize = extractSizes(query).length > 0;
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  let anyLive = false;

  for (const q of variants) {
    let offers = [];
    let from_cache = false;
    try {
      ({ offers, from_cache } = await searchStoreOnce(env, store, q));
    } catch (e) {
      // One bad variant (403/timeout) must not abort the whole store search.
      console.error("store_search_variant_failed", store.id, q, e?.message || e);
      continue;
    }
    if (!from_cache) anyLive = true;
    for (const o of offers || []) {
      const key = String(o.external_id || o.url || o.name);
      if (!byId.has(key)) byId.set(key, o);
    }
    if (wantSize) {
      const sized = [...byId.values()].filter((o) => sizesCompatible(query, String(o.name || "")));
      if (sized.length >= 6) break;
    } else if (byId.size >= 24) {
      break;
    }
  }

  return { offers: [...byId.values()], from_cache: !anyLive && byId.size > 0 };
}

/**
 * Sanitize client-supplied Google seed links (allowlisted hosts only).
 * @param {unknown} raw
 */
export function sanitizePreferUrls(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {Array<{ store_id: string, url: string, name: string|null, price_gs: number|null }>} */
  const out = [];
  for (const item of raw.slice(0, 12)) {
    const store_id = String(item?.store_id || "").trim().slice(0, 40);
    if (!STORE_URL_HOSTS[store_id]) continue;
    const url = safeStoreOfferUrl(store_id, item?.url);
    if (!url) continue;
    if (!looksLikeStoreProductUrl(store_id, url)) continue;
    const name = String(item?.name || "").replace(/\s+/g, " ").trim().slice(0, 240) || null;
    const priceNum = Number(item?.price_gs);
    const price_gs = Number.isFinite(priceNum) && priceNum > 0 ? Math.round(priceNum) : null;
    out.push({ store_id, url, name, price_gs });
  }
  return out;
}

/**
 * Scrape all stores for related products (user will pick).
 * Results are shared in KV for all users/platforms.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} query
 * @param {{ limitPerStore?: number, bypassCache?: boolean, preferUrls?: Array<Record<string, unknown>> }} [opts]
 */
export async function exploreRelatedOffers(env, query, opts = {}) {
  const limitPerStore = Math.min(opts.limitPerStore || 12, 20);
  const q = String(query || "").trim();
  const qKey = cacheQueryKey(q);
  const preferUrls = sanitizePreferUrls(opts.preferUrls);

  // Seed URLs from Google image search must not be served from a shared text
  // cache that never saw those product pages.
  if (!opts.bypassCache && !preferUrls.length) {
    const cached = await cacheGet(env, "explore-v5", { q: qKey });
    if (cached?.candidates) {
      return { ...cached, cached: true, cache_ttl_sec: SEARCH_CACHE_TTL_SEC };
    }
  }

  const suggested = resolveCanastaSlug(q);
  /** @type {Array<Record<string, unknown>>} */
  const candidates = [];
  const errors = [];
  let anyLive = false;

  /** @type {Array<Record<string, unknown>>} */
  let googleOffers = [];
  /** @type {Promise<Array<Record<string, unknown>>>} */
  const googlePromise = preferUrls.length
    ? offersFromGoogleLinks(preferUrls).catch((e) => {
        errors.push({ store_id: "google", error: String(e?.message || e).slice(0, 120) });
        return [];
      })
    : Promise.resolve([]);

  // Scrape stores in parallel with Google URL fetch (don't wait on bad links).
  const settled = await mapPool(STORES, STORE_CONCURRENCY, async (store) => {
    const { offers, from_cache } = await searchStoreCached(env, store, q);
    const related = offers
      .filter((o) => o?.name && isRelatedOffer(q, o.name))
      .map((o) => ({
        ...o,
        store_id: store.id,
        store_name: store.name,
        // Boost rows that match a Google-discovered product URL for this store.
        relevance:
          exploreRelevance(q, o.name) +
          (preferUrls.some(
            (p) => p.store_id === store.id && p.url && o.url && String(o.url) === p.url,
          )
            ? 0.4
            : 0),
      }))
      .sort((a, b) => b.relevance - a.relevance || a.price_gs - b.price_gs)
      .slice(0, limitPerStore);
    return { related, from_cache };
  });

  googleOffers = await googlePromise;
  if (googleOffers.length) anyLive = true;
  const googleByStore = new Set(googleOffers.map((o) => String(o.store_id || "")));

  for (let i = 0; i < settled.length; i++) {
    const store = STORES[i];
    const outcome = settled[i];
    if (outcome.status === "rejected") {
      errors.push({
        store_id: store.id,
        error: String(outcome.reason?.message || outcome.reason).slice(0, 120),
      });
      continue;
    }
    const { related, from_cache } = outcome.value;
    if (!from_cache) anyLive = true;
    for (const o of related) {
      candidates.push({
        id: `${store.id}:${o.external_id}`,
        store_id: store.id,
        store_name: store.name,
        external_id: String(o.external_id),
        name: o.name,
        price_gs: o.price_gs,
        url: o.url,
        image_url: o.image_url || null,
        relevance: o.relevance,
      });
    }
  }

  // Inject Google product-page offers (prefer over weaker search hits).
  for (const go of googleOffers) {
    const storeId = String(go.store_id || "");
    const ext = String(go.external_id || "");
    const idx = candidates.findIndex(
      (c) => c.store_id === storeId && (c.external_id === ext || c.url === go.url),
    );
    if (idx >= 0) {
      candidates[idx] = {
        ...candidates[idx],
        ...go,
        relevance: Math.max(Number(candidates[idx].relevance) || 0, Number(go.relevance) || 0),
      };
    } else if (googleByStore.has(storeId)) {
      candidates.push(go);
    }
  }

  candidates.sort((a, b) => b.relevance - a.relevance || a.price_gs - b.price_gs);

  const result = {
    query: q,
    suggested_slug: suggested?.slug || null,
    suggested_name: suggested?.name || null,
    count: candidates.length,
    candidates,
    errors,
    cached: false,
    cache_ttl_sec: SEARCH_CACHE_TTL_SEC,
    scraped_at: new Date().toISOString(),
  };

  // Only persist a full explore payload if we got something useful
  if (candidates.length || !anyLive) {
    await cachePut(env, "explore-v5", { q: qKey }, {
      query: result.query,
      suggested_slug: result.suggested_slug,
      suggested_name: result.suggested_name,
      count: result.count,
      candidates: result.candidates,
      errors: result.errors,
      scraped_at: result.scraped_at,
    });
  }

  // Feed autocomplete: user query + top cleaned offer titles (phrases only).
  if (candidates.length > 0) {
    try {
      await persistExploreSuggestions(env, q, candidates);
    } catch (e) {
      console.error("suggest_persist_failed", e?.message || e);
    }
  }

  return result;
}
