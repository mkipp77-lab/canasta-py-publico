/**
 * Live price refresh for Mi lista (on-demand + weekly cron).
 * Rule: search by product name → same-name / strong match → cheapest offer per store.
 */

import { CANASTA_PRODUCTS } from "../data/canasta.js";
import { sleep } from "./httpFetch.js";
import { pickCheapestSameNameOffer } from "./price.js";
import { rpc } from "./supabase.js";
import { getUserListTrends } from "./userList.js";

const FRESH_MS = 12 * 60 * 1000;
/** Max products scraped per HTTP request (Worker time budget). */
export const LIST_REFRESH_BATCH = 4;
/** Mercado Actualizar: soft-refresh batch per fresh=1 request. */
export const MARKET_REFRESH_BATCH = 4;
/** Admin streamed refresh: products per chunk (Worker subrequest budget). */
export const MARKET_PROGRESS_BATCH = 4;
/** Admin streamed refresh: wall-clock budget before handing back to the client. */
const MARKET_PROGRESS_MS = 45_000;
/** Personal Mi lista streamed refresh: scrape budget per request (cached skips are free). */
export const LIST_PROGRESS_BATCH = 4;
/** Personal Mi lista streamed refresh: wall-clock budget before handing back. */
const LIST_PROGRESS_MS = 45_000;
/** KV lock TTL so two users don't scrape the same canonical slug at once. */
export const PRODUCT_REFRESH_LOCK_TTL_SEC = 90;
const PRODUCT_REFRESH_LOCK_PREFIX = "list-refresh-lock:";
/** How many raw hits to consider per store before same-name filter. */
const HITS_PER_STORE = 18;
/** Minimum token overlap for "same name" during list refresh. */
export const LIST_REFRESH_MIN_SCORE = 0.55;

/**
 * @param {Record<string, any>} env
 */
async function loadStoreSearchers() {
  const {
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
  } = await import("../connectors/index.js");
  return [
    { id: "superseis", search: searchSuperseis },
    { id: "stock", search: searchStock },
    { id: "casarica", search: searchCasaRica },
    { id: "fortis", search: searchFortis },
    { id: "arete", search: searchArete },
    { id: "sancayetano", search: searchSanCayetano },
    { id: "supermas", search: searchSupermas },
    { id: "losjardines", search: searchLosJardines },
    { id: "biggie", search: searchBiggie },
    { id: "salemma", search: searchSalemma },
  ];
}

/**
 * @param {string} slug
 */
export function isCanastaSlug(slug) {
  return CANASTA_PRODUCTS.some((p) => p.slug === slug);
}

/**
 * @param {string} slug
 */
export function canastaRefreshMeta(slug) {
  const item = CANASTA_PRODUCTS.find((p) => p.slug === slug);
  if (!item) return null;
  return {
    slug: item.slug,
    name: item.name,
    searchQuery: item.search || item.match || item.name,
    matchQuery: item.match || item.name,
    brandAliases: item.brandAliases || null,
    requiredTokens: item.requiredTokens || null,
  };
}

/**
 * Unique products from trend rows, oldest live update first.
 * Uses the latest calendar `day` row's `updated_at` (live scraped_at for today),
 * NOT max(updated_at) across days — historical day stamps would mask week-old scrapes.
 * @param {Array<Record<string, any>>} rows
 * @returns {Array<{ product_id: string, slug: string, name: string, updated_at: number, day: string }>}
 */
export function productsFromTrendRows(rows) {
  /** @type {Map<string, { product_id: string, slug: string, name: string, updated_at: number, day: string }>} */
  const map = new Map();
  for (const r of rows || []) {
    const slug = String(r?.slug || "").trim();
    if (!slug) continue;
    const productId = String(r?.product_id || "").trim() || slug;
    const day = r?.day != null ? String(r.day).slice(0, 10) : "";
    const ts = Date.parse(r?.updated_at || 0);
    const updated = Number.isFinite(ts) ? ts : 0;
    const prev = map.get(productId);
    const take =
      !prev ||
      day > prev.day ||
      (day === prev.day && updated > prev.updated_at) ||
      (!day && !prev.day && updated > prev.updated_at);
    if (take) {
      map.set(productId, {
        product_id: productId,
        slug,
        name: String(r?.name || slug).slice(0, 200),
        updated_at: updated,
        day,
      });
    }
  }
  return [...map.values()].sort((a, b) => a.updated_at - b.updated_at);
}

/**
 * Filter store hits to same-name matches and keep the cheapest.
 * Exported for unit tests.
 * @param {string} matchQuery
 * @param {Array<Record<string, any>>} hits
 * @param {{ brandAliases?: string[]|null, requiredTokens?: string[]|null, minScore?: number }} [opts]
 */
export function selectCheapestSameNameHits(matchQuery, hits, opts = {}) {
  const q = String(matchQuery || "").trim();
  if (!q || !Array.isArray(hits) || !hits.length) return [];

  const priced = hits.filter(
    (o) => o?.name && o?.external_id != null && Number(o.price_gs) > 0,
  );
  const best = pickCheapestSameNameOffer(
    q,
    priced,
    opts.minScore ?? LIST_REFRESH_MIN_SCORE,
    opts.brandAliases,
    opts.requiredTokens,
  );
  return best ? [best] : [];
}

/**
 * Soft-search supermarket sites, keep cheapest same-name offer per store,
 * upsert via ensure_tracked_product, and drop stale store matches.
 * @param {Record<string, any>} env
 * @param {{
 *   slug: string,
 *   name: string,
 *   searchQuery?: string,
 *   matchQuery?: string,
 *   brandAliases?: string[]|null,
 *   requiredTokens?: string[]|null,
 * }} product
 */
export async function softRefreshListProduct(env, product) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");

  const displayName = String(product?.name || product?.slug || "").trim();
  const searchQuery = String(product?.searchQuery || displayName).trim();
  const matchQuery = String(product?.matchQuery || displayName).trim();
  if (searchQuery.length < 2 || matchQuery.length < 2) {
    return { ok: false, status: "bad_name", offers: 0 };
  }

  const stores = await loadStoreSearchers();
  /** @type {Array<Record<string, unknown>>} */
  const offers = [];
  /** @type {string[]} */
  const storeErrors = [];
  for (const store of stores) {
    try {
      const hits = await store.search(searchQuery);
      const top = (hits || []).slice(0, HITS_PER_STORE);
      const picked = selectCheapestSameNameHits(matchQuery, top, {
        brandAliases: product.brandAliases,
        requiredTokens: product.requiredTokens,
      });
      for (const o of picked) {
        offers.push({
          store_id: store.id,
          external_id: String(o.external_id),
          name: String(o.name).slice(0, 240),
          price_gs: Math.round(Number(o.price_gs)),
          url: o.url || null,
          in_stock: o.in_stock !== false,
          match_score: o.match_score,
          match_via: o.match_via || "cheapest_same_name",
        });
      }
    } catch (e) {
      storeErrors.push(`${store.id}:${String(e?.message || e).slice(0, 40)}`);
    }
    await sleep(120);
  }
  if (!offers.length) {
    return {
      ok: false,
      status: "no_offers",
      offers: 0,
      store_errors: storeErrors.slice(0, 5),
    };
  }

  const trackedId = await rpc(env, "ensure_tracked_product", {
    p_secret: secret,
    p_slug: product.slug,
    p_name: displayName || product.slug,
    p_offers: offers.slice(0, 30),
    p_brand: null,
    p_size_label: null,
    p_category: "lista",
  });

  // Drop previous wrong-variant matches (e.g. alcohol de quemar) not kept this run.
  // Prefer product_id when ensure_tracked_product remapped u-* → canasta.
  try {
    /** @type {Record<string, unknown>} */
    const clearArgs = {
      p_secret: secret,
      p_slug: product.slug,
      p_keep_stores: offers.map((o) => o.store_id),
    };
    if (trackedId) clearArgs.p_product_id = trackedId;
    await rpc(env, "clear_stale_matches", clearArgs);
  } catch {
    /* optional RPC */
  }

  const cheapest = offers.reduce(
    (best, o) =>
      !best || Number(o.price_gs) < Number(best.price_gs) ? o : best,
    /** @type {Record<string, unknown>|null} */ (null),
  );

  return {
    ok: true,
    status: "ok",
    offers: offers.length,
    best_price_gs: cheapest ? Number(cheapest.price_gs) : null,
    best_store_id: cheapest ? String(cheapest.store_id) : null,
    product_id: trackedId || null,
  };
}

/**
 * Refresh one list product with cheapest-same-name matching.
 * @param {Record<string, any>} env
 * @param {{ slug: string, name: string }} product
 * @param {{ force?: boolean }} [opts]
 */
export async function refreshOneListProduct(env, product, opts = {}) {
  const slug = String(product?.slug || "").trim();
  if (!slug) return { ok: false, slug, status: "bad_slug" };

  if (!opts.force) {
    try {
      const existing = await rpc(env, "get_product_prices", { p_slug: slug });
      const newest = (existing || [])
        .map((r) => Date.parse(r.scraped_at || 0))
        .filter((t) => Number.isFinite(t))
        .sort((a, b) => b - a)[0];
      if (newest && Date.now() - newest < FRESH_MS) {
        return {
          ok: true,
          slug,
          status: "fresh",
          scraped_at: new Date(newest).toISOString(),
        };
      }
    } catch {
      /* continue */
    }
  }

  const canasta = canastaRefreshMeta(slug);
  const target = canasta
    ? {
        slug,
        name: canasta.name,
        searchQuery: canasta.searchQuery,
        matchQuery: canasta.matchQuery,
        brandAliases: canasta.brandAliases,
        requiredTokens: canasta.requiredTokens,
      }
    : {
        slug,
        name: String(product?.name || slug).trim(),
        searchQuery: String(product?.name || slug).trim(),
        matchQuery: String(product?.name || slug).trim(),
      };

  const soft = await softRefreshListProduct(env, target);
  return {
    ...soft,
    slug,
    via: canasta ? "canasta_same_name" : "soft",
  };
}

/**
 * KV key for a short-lived per-slug scrape lock (canonical product, shared).
 * @param {string} slug
 */
export function productRefreshLockKey(slug) {
  return `${PRODUCT_REFRESH_LOCK_PREFIX}${String(slug || "").trim()}`;
}

/**
 * Best-effort acquire: if another refresh already holds the lock, return false.
 * KV is not strongly consistent — enough to cut duplicate concurrent scrapes.
 * @param {Record<string, any>} env
 * @param {string} slug
 * @returns {Promise<boolean>}
 */
export async function tryAcquireProductRefreshLock(env, slug) {
  const clean = String(slug || "").trim();
  if (!clean) return false;
  const kv = env?.SEARCH_CACHE;
  if (!kv) return true;
  const key = productRefreshLockKey(clean);
  try {
    const existing = await kv.get(key);
    if (existing) return false;
    await kv.put(key, String(Date.now()), {
      expirationTtl: PRODUCT_REFRESH_LOCK_TTL_SEC,
    });
    return true;
  } catch {
    return true;
  }
}

/**
 * Early unlock after a failed/errored scrape so another request can retry.
 * Successful scrapes leave the key — KV TTL (~90s) expires it. After a good
 * scrape, waiters already see today's live prices via livePriceFreshness, so
 * an immediate delete only burns Free-plan KV delete quota.
 * @param {Record<string, any>} env
 * @param {string} slug
 */
export async function releaseProductRefreshLock(env, slug) {
  const kv = env?.SEARCH_CACHE;
  const clean = String(slug || "").trim();
  if (!kv?.delete || !clean) return;
  try {
    await kv.delete(productRefreshLockKey(clean));
  } catch {
    /* best-effort */
  }
}

/**
 * Live prices for a canonical slug are "fresh enough" once scraped since
 * Asunción midnight (same day rule as Admin Mercado). Shared across users —
 * list membership stays user-scoped; the scrape cache is product-scoped.
 * @param {Record<string, any>} env
 * @param {string} slug
 * @param {number} [trendUpdatedAt]
 * @returns {Promise<{
 *   fresh: boolean,
 *   scraped_at?: number,
 *   offers?: number,
 *   best_price_gs?: number|null,
 *   best_store_id?: string|null,
 *   via?: string,
 * }>}
 */
export async function livePriceFreshness(env, slug, trendUpdatedAt = 0) {
  const dayStart = asuncionDayStartMs();
  const trendTs = Number(trendUpdatedAt) || 0;
  if (trendTs >= dayStart) {
    return { fresh: true, scraped_at: trendTs, via: "trends" };
  }
  try {
    const existing = await rpc(env, "get_product_prices", { p_slug: slug });
    const rows = Array.isArray(existing) ? existing : [];
    let newest = 0;
    let best = /** @type {Record<string, any>|null} */ (null);
    for (const r of rows) {
      const ts = Date.parse(r?.scraped_at || 0);
      if (Number.isFinite(ts) && ts > newest) newest = ts;
      const price = Number(r?.price_gs);
      if (!(price > 0)) continue;
      if (!best || price < Number(best.price_gs)) best = r;
    }
    if (newest >= dayStart) {
      return {
        fresh: true,
        scraped_at: newest,
        offers: rows.length,
        best_price_gs: best ? Math.round(Number(best.price_gs)) : null,
        best_store_id: best?.store_id != null ? String(best.store_id) : null,
        via: "prices",
      };
    }
  } catch {
    /* continue as stale */
  }
  return { fresh: false };
}

/**
 * Soft-refresh target for a list product (canasta metadata when available).
 * @param {{ slug: string, name: string }} product
 */
function listRefreshTarget(product) {
  const slug = String(product?.slug || "").trim();
  const canasta = canastaRefreshMeta(slug);
  if (canasta) {
    return {
      slug,
      name: canasta.name,
      searchQuery: canasta.searchQuery,
      matchQuery: canasta.matchQuery,
      brandAliases: canasta.brandAliases,
      requiredTokens: canasta.requiredTokens,
    };
  }
  const name = String(product?.name || slug).trim();
  return {
    slug,
    name,
    searchQuery: name,
    matchQuery: name,
  };
}

/**
 * Personal Mi lista refresh with install-style progress events.
 * Emits plan / item_start / item_cached / item_done / … so the UI can narrate
 * each product. Freshness is canonical (slug, Asunción midnight + live prices):
 * if Admin or another user already scraped today, we emit `item_cached` and
 * do not scrape again. A short KV lock per slug cuts concurrent duplicate
 * scrapes when two users hit Actualizar at once.
 *
 * Bounded per call (scrape batch + wall clock); the client re-posts with
 * `skip` = slugs already attempted. Cached items are cheap and counted toward
 * progress in the same chunk.
 *
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {{ limit?: number, skip?: string[], force?: boolean }} [opts]
 * @param {(event: Record<string, unknown>) => (void|Promise<void>)} [onEvent]
 */
export async function refreshUserListProductsProgress(
  env,
  userId,
  opts = {},
  onEvent = () => {},
) {
  const scrapeLimit = Math.min(
    Math.max(Number(opts.limit) || LIST_PROGRESS_BATCH, 1),
    6,
  );
  const force = Boolean(opts.force);
  const skip = new Set(
    (opts.skip || []).map((s) => String(s || "").trim()).filter(Boolean),
  );
  const day = asuncionDateString();
  const dayStart = asuncionDayStartMs();

  const rows = await getUserListTrends(env, userId, 14);
  const products = productsFromTrendRows(rows);
  const queue = products.filter((p) => !skip.has(p.slug));

  let pendingScrapes = 0;
  if (!force) {
    for (const p of queue) {
      if (!p.updated_at || p.updated_at < dayStart) pendingScrapes += 1;
    }
  } else {
    pendingScrapes = queue.length;
  }

  await onEvent({
    type: "plan",
    day,
    total: products.length,
    pending: queue.length,
    pending_scrapes: pendingScrapes,
  });

  const startedAt = Date.now();
  let attempted = 0;
  let refreshed = 0;
  let cached = 0;
  let failed = 0;
  let scrapes = 0;

  for (const p of queue) {
    if (attempted > 0 && Date.now() - startedAt >= LIST_PROGRESS_MS) break;

    try {
      // Cache/freshness first — does not consume the scrape budget, so one
      // chunk can mark the whole list "ya al día" without re-scraping.
      if (!force) {
        const freshness = await livePriceFreshness(env, p.slug, p.updated_at);
        if (freshness.fresh) {
          attempted += 1;
          await onEvent({ type: "item_start", slug: p.slug, name: p.name });
          cached += 1;
          await onEvent({
            type: "item_cached",
            slug: p.slug,
            name: p.name,
            ok: true,
            status: "fresh",
            offers: Number(freshness.offers) || 0,
            best_price_gs: freshness.best_price_gs ?? null,
            best_store_id: freshness.best_store_id ?? null,
            scraped_at: freshness.scraped_at
              ? new Date(freshness.scraped_at).toISOString()
              : null,
          });
          continue;
        }
      }

      if (scrapes >= scrapeLimit) break;

      attempted += 1;
      await onEvent({ type: "item_start", slug: p.slug, name: p.name });

      let acquired = await tryAcquireProductRefreshLock(env, p.slug);
      if (!acquired) {
        // Another user/admin is scraping this slug — wait briefly for their result.
        let resolved = false;
        for (let i = 0; i < 3 && !resolved; i += 1) {
          await sleep(1200);
          const again = await livePriceFreshness(env, p.slug, 0);
          if (again.fresh) {
            cached += 1;
            resolved = true;
            await onEvent({
              type: "item_cached",
              slug: p.slug,
              name: p.name,
              ok: true,
              status: "fresh",
              offers: Number(again.offers) || 0,
              best_price_gs: again.best_price_gs ?? null,
              best_store_id: again.best_store_id ?? null,
              scraped_at: again.scraped_at
                ? new Date(again.scraped_at).toISOString()
                : null,
            });
            break;
          }
          acquired = await tryAcquireProductRefreshLock(env, p.slug);
          if (acquired) break;
        }
        if (resolved) continue;
        if (!acquired) {
          // Still locked and not fresh — skip without a second scrape.
          cached += 1;
          await onEvent({
            type: "item_cached",
            slug: p.slug,
            name: p.name,
            ok: true,
            status: "busy",
            offers: 0,
          });
          continue;
        }
      }

      scrapes += 1;
      try {
        const soft = await softRefreshListProduct(env, listRefreshTarget(p));
        if (soft.ok) refreshed += 1;
        else failed += 1;
        await onEvent({
          type: "item_done",
          slug: p.slug,
          name: p.name,
          ok: Boolean(soft.ok),
          status: soft.status || (soft.ok ? "ok" : "failed"),
          offers: Number(soft.offers) || 0,
          best_price_gs: soft.best_price_gs ?? null,
          best_store_id: soft.best_store_id ?? null,
        });
        // Success: let the lock expire via TTL (avoid KV delete churn).
        // Failure: unlock early so another chunk/user can retry.
        if (!soft.ok) await releaseProductRefreshLock(env, p.slug);
      } catch (softErr) {
        failed += 1;
        console.error("list_progress_item", p.slug, softErr?.message || softErr);
        await releaseProductRefreshLock(env, p.slug);
        await onEvent({
          type: "item_done",
          slug: p.slug,
          name: p.name,
          ok: false,
          status: "error",
          offers: 0,
        });
      }
    } catch (e) {
      failed += 1;
      console.error("list_progress_item", p.slug, e?.message || e);
      await onEvent({
        type: "item_done",
        slug: p.slug,
        name: p.name,
        ok: false,
        status: "error",
        offers: 0,
      });
    }
  }

  return {
    day,
    total: products.length,
    pending: queue.length,
    attempted,
    refreshed,
    cached,
    failed,
    remaining: Math.max(0, queue.length - attempted),
  };
}

/**
 * On-demand: refresh up to `limit` products on this user's Mi lista.
 * `offset` rotates past failed/stuck items so one no_offers product cannot
 * block the rest of the list across batched client rounds.
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {{ limit?: number, force?: boolean, offset?: number }} [opts]
 */
export async function refreshUserListProducts(env, userId, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || LIST_REFRESH_BATCH, 1), 8);
  const offset = Math.max(0, Math.floor(Number(opts.offset) || 0));
  const rows = await getUserListTrends(env, userId, 14);
  const products = productsFromTrendRows(rows);
  if (!products.length) {
    return {
      ok: true,
      total: 0,
      attempted: 0,
      refreshed: 0,
      skipped: 0,
      failed: 0,
      remaining: 0,
      offset: 0,
      next_offset: 0,
      items: [],
    };
  }

  const start = offset % products.length;
  const queue = [...products.slice(start), ...products.slice(0, start)];

  /** @type {Array<Record<string, unknown>>} */
  const items = [];
  let refreshed = 0;
  let skipped = 0;
  let failed = 0;
  let attempted = 0;

  for (const p of queue) {
    if (attempted >= limit) break;
    attempted += 1;
    try {
      const result = await refreshOneListProduct(env, p, { force: opts.force });
      items.push(result);
      if (result.status === "fresh") skipped += 1;
      else if (result.ok) refreshed += 1;
      else failed += 1;
    } catch (e) {
      failed += 1;
      items.push({
        ok: false,
        slug: p.slug,
        status: "error",
        error: String(e?.message || e).slice(0, 120),
      });
      console.error("list_refresh_item", p.slug, e?.message || e);
    }
  }

  const nextOffset = (start + attempted) % products.length;
  // remaining = products not yet visited this full pass from original offset 0;
  // client drives offset until a full cycle (next_offset wraps to 0 with attempted>0).
  const remaining = Math.max(0, products.length - attempted);

  return {
    ok: true,
    total: products.length,
    attempted,
    refreshed,
    skipped,
    failed,
    remaining,
    offset: start,
    next_offset: nextOffset,
    items,
  };
}

/**
 * Market trend rows (canasta + productos en listas), newest day first.
 * p_days=2 is enough for "latest day" selection; avoid max() across a week
 * of day-stamps masking live scraped_at.
 * @param {Record<string, any>} env
 * @returns {Promise<Array<Record<string, any>>>}
 */
async function marketTrendRows(env) {
  try {
    return (await rpc(env, "get_market_trends", { p_days: 2 })) || [];
  } catch {
    try {
      return (await rpc(env, "get_canasta_trends", { p_days: 2 })) || [];
    } catch {
      return [];
    }
  }
}

/**
 * Soft-refresh one market product, using canasta search metadata when the slug
 * belongs to the catalog and the stored list name otherwise.
 * @param {Record<string, any>} env
 * @param {{ slug: string, name: string }} product
 */
async function refreshMarketProduct(env, product) {
  const canasta = canastaRefreshMeta(product.slug);
  const target = canasta
    ? {
        slug: canasta.slug,
        name: canasta.name,
        searchQuery: canasta.searchQuery,
        matchQuery: canasta.matchQuery,
        brandAliases: canasta.brandAliases,
        requiredTokens: canasta.requiredTokens,
      }
    : {
        slug: product.slug,
        name: product.name,
        searchQuery: product.name,
        matchQuery: product.name,
      };
  return await softRefreshListProduct(env, target);
}

/**
 * Market products with no live scrape since Asunción midnight — the work the
 * Admin "Actualizar precios" run has to do today.
 * @param {Record<string, any>} env
 * @param {{ skip?: string[] }} [opts]
 */
export async function pendingMarketProductsToday(env, opts = {}) {
  const dayStart = asuncionDayStartMs();
  const skip = new Set((opts.skip || []).map((s) => String(s || "").trim()).filter(Boolean));
  const all = productsFromTrendRows(await marketTrendRows(env));
  const pending = all.filter(
    (p) => (!p.updated_at || p.updated_at < dayStart) && !skip.has(p.slug),
  );
  return { total: all.length, pending };
}

/**
 * Admin "Actualizar precios" with per-product progress: refresh the market
 * products still missing today's live prices, invoking `onEvent` before and
 * after each one so the UI can narrate the real step it is on.
 *
 * Bounded per call (batch size + wall clock) because a Worker request cannot
 * scrape ~10 stores for the whole catalog; the client re-invokes with the
 * slugs it already saw while `remaining > 0`.
 *
 * @param {Record<string, any>} env
 * @param {{ limit?: number, skip?: string[] }} [opts]
 * @param {(event: Record<string, unknown>) => (void|Promise<void>)} [onEvent]
 */
export async function refreshMarketProductsToday(env, opts = {}, onEvent = () => {}) {
  const limit = Math.min(
    Math.max(Number(opts.limit) || MARKET_PROGRESS_BATCH, 1),
    6,
  );
  const day = asuncionDateString();
  const { total, pending } = await pendingMarketProductsToday(env, { skip: opts.skip });
  await onEvent({ type: "plan", day, total, pending: pending.length });

  const startedAt = Date.now();
  let attempted = 0;
  let refreshed = 0;
  let failed = 0;

  for (const p of pending) {
    if (attempted >= limit) break;
    if (attempted > 0 && Date.now() - startedAt >= MARKET_PROGRESS_MS) break;
    attempted += 1;
    await onEvent({ type: "item_start", slug: p.slug, name: p.name });
    try {
      const soft = await refreshMarketProduct(env, p);
      if (soft.ok) refreshed += 1;
      else failed += 1;
      await onEvent({
        type: "item_done",
        slug: p.slug,
        name: p.name,
        ok: Boolean(soft.ok),
        status: soft.status || (soft.ok ? "ok" : "failed"),
        offers: Number(soft.offers) || 0,
        best_price_gs: soft.best_price_gs ?? null,
        best_store_id: soft.best_store_id ?? null,
      });
    } catch (e) {
      failed += 1;
      console.error("market_progress_item", p.slug, e?.message || e);
      await onEvent({
        type: "item_done",
        slug: p.slug,
        name: p.name,
        ok: false,
        status: "error",
        offers: 0,
      });
    }
  }

  return {
    day,
    total,
    pending: pending.length,
    attempted,
    refreshed,
    failed,
    remaining: Math.max(0, pending.length - attempted),
  };
}

/**
 * Mercado "Actualizar": soft-refresh oldest-stale market products with
 * cheapest-same-name matching so best_store follows today's min price.
 * @param {Record<string, any>} env
 * @param {{ limit?: number }} [opts]
 */
export async function refreshStaleMarketProducts(env, opts = {}) {
  const limit = Math.min(
    Math.max(Number(opts.limit) || MARKET_REFRESH_BATCH, 1),
    6,
  );
  const rows = await marketTrendRows(env);
  if (!rows.length) {
    return {
      refreshed: 0,
      failed: 0,
      products: 0,
      total_stale: 0,
      remaining: 0,
      items: [],
    };
  }

  const all = productsFromTrendRows(rows);
  const stale = all.filter((p) => !p.updated_at || Date.now() - p.updated_at >= FRESH_MS);
  const products = stale.slice(0, limit);

  /** @type {Array<Record<string, unknown>>} */
  const items = [];
  let refreshed = 0;
  let failed = 0;
  for (const p of products) {
    try {
      const soft = await refreshMarketProduct(env, p);
      items.push({ slug: p.slug, ...soft });
      if (soft.ok) refreshed += 1;
      else failed += 1;
    } catch (e) {
      failed += 1;
      items.push({
        ok: false,
        slug: p.slug,
        status: "error",
        error: String(e?.message || e).slice(0, 120),
      });
      console.error("market_refresh_item", p.slug, e?.message || e);
    }
  }
  return {
    products: products.length,
    total_stale: stale.length,
    refreshed,
    failed,
    remaining: Math.max(0, stale.length - products.length),
    items,
  };
}

/**
 * Start of the current calendar day in America/Asunción (UTC−3, no DST).
 * @param {number} [nowMs]
 * @returns {number}
 */
export function asuncionDayStartMs(nowMs = Date.now()) {
  const offsetMs = 3 * 60 * 60 * 1000;
  const local = new Date(nowMs - offsetMs);
  return (
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) +
    offsetMs
  );
}

/**
 * Calendar date YYYY-MM-DD in America/Asunción.
 * @param {number} [nowMs]
 * @returns {string}
 */
export function asuncionDateString(nowMs = Date.now()) {
  const offsetMs = 3 * 60 * 60 * 1000;
  const local = new Date(nowMs - offsetMs);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, "0");
  const d = String(local.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Canasta slugs ordered by live scraped_at ascending (oldest first).
 * @param {Record<string, any>} env
 * @returns {Promise<string[]>}
 */
export async function oldestCanastaSlugs(env) {
  let rows = [];
  try {
    rows = (await rpc(env, "get_canasta_trends", { p_days: 2 })) || [];
  } catch {
    try {
      rows = (await rpc(env, "get_market_trends", { p_days: 2 })) || [];
    } catch {
      return [];
    }
  }
  return productsFromTrendRows(rows)
    .filter((p) => isCanastaSlug(p.slug))
    .map((p) => p.slug);
}

/**
 * Canasta slugs still missing or not live-scraped since Asunción midnight today.
 * Oldest first; never-seen catalog slugs come first.
 * @param {Record<string, any>} env
 * @param {{ freshAfterMs?: number }} [opts]
 * @returns {Promise<string[]>}
 */
export async function staleCanastaSlugs(env, opts = {}) {
  const freshAfter = Number.isFinite(opts.freshAfterMs)
    ? Number(opts.freshAfterMs)
    : asuncionDayStartMs();

  let rows = [];
  try {
    rows = (await rpc(env, "get_canasta_trends", { p_days: 2 })) || [];
  } catch {
    try {
      rows = (await rpc(env, "get_market_trends", { p_days: 2 })) || [];
    } catch {
      rows = [];
    }
  }

  const products = productsFromTrendRows(rows).filter((p) => isCanastaSlug(p.slug));
  const seen = new Set(products.map((p) => p.slug));
  /** @type {string[]} */
  const missing = [];
  for (const item of CANASTA_PRODUCTS) {
    if (!seen.has(item.slug)) missing.push(item.slug);
  }
  const staleSeen = products
    .filter((p) => !p.updated_at || p.updated_at < freshAfter)
    .map((p) => p.slug);
  return [...missing, ...staleSeen];
}

/**
 * Weekly cron: soft-refresh custom (non-canasta) list-backed products.
 * Canasta slugs stay on the daily ingest cursor — avoid double-scraping.
 * @param {Record<string, any>} env
 * @param {{ limit?: number }} [opts]
 */
export async function refreshListBackedProducts(env, opts = {}) {
  const limit = Math.min(Math.max(Number(opts.limit) || 24, 1), 40);
  let products = [];
  try {
    products =
      (await rpc(env, "list_list_backed_products", {
        p_secret: env.CRON_SECRET,
        p_limit: 80,
      })) || [];
  } catch (e) {
    console.error("list_backed_query_failed", e?.message || e);
    return { error: String(e?.message || e).slice(0, 160) };
  }

  const custom = products.filter((p) => p?.slug && !isCanastaSlug(String(p.slug)));
  let refreshed = 0;
  let failed = 0;
  let skippedCanasta = products.length - custom.length;

  for (const p of custom.slice(0, limit)) {
    const slug = String(p.slug || "").trim();
    const name = String(p?.name || slug).trim();
    if (!slug) continue;
    try {
      const soft = await softRefreshListProduct(env, {
        slug,
        name,
        searchQuery: name,
        matchQuery: name,
      });
      if (soft.ok) refreshed += 1;
      else failed += 1;
    } catch (e) {
      failed += 1;
      console.error("list_backed_refresh_item", slug, e?.message || e);
    }
  }

  console.log(
    `cron_list_refresh custom=${custom.length} refreshed=${refreshed} failed=${failed} skipped_canasta=${skippedCanasta}`,
  );
  return { products: products.length, custom: custom.length, refreshed, failed, skippedCanasta };
}
