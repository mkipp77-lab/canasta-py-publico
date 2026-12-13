import { DEMO_PRODUCTS } from "../data/demo-catalog.js";
import { rpc, supabaseConfig } from "./supabase.js";
import { pickBestOfferHybrid, passesHardGate } from "./aiMatch.js";
import { sleep } from "./httpFetch.js";
import { pickCheapestSameNameOffer } from "./price.js";
import {
  CANONICAL_SEARCHES,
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

/** Same threshold as Mi lista soft-refresh — strong name, then cheapest. */
const INGEST_CHEAPEST_MIN_SCORE = 0.55;

/** Display names for store_id (mirror of the DB `stores` table / UI labels). */
export const STORE_DISPLAY_NAMES = {
  superseis: "Superseis",
  stock: "Stock",
  casarica: "Casa Rica",
  fortis: "Fortis",
  arete: "Areté",
  sancayetano: "San Cayetano",
  supermas: "Supermas",
  losjardines: "Los Jardines",
  biggie: "Biggie",
  salemma: "Salemma",
};

/**
 * @param {Record<string, string>} env
 */
export async function ingestDemoCatalog(env) {
  if (!supabaseConfig(env, { service: false })) {
    throw new Error("supabase_not_configured");
  }
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");

  const detail = await rpc(env, "ingest_demo_seed", { p_secret: secret });
  return detail || { mode: "demo_rpc", products: DEMO_PRODUCTS.length };
}

/**
 * Live scrape + AI-first match (rules soft-filter + hard-gate only).
 * First successful store offer becomes the anchor for the other stores.
 * `dryRun: true` scrapes and matches but never writes to the DB (no
 * `ingest_live_offers`, no `clear_stale_matches`) — used by the public
 * `/api/refresh` live read for non-admin callers.
 * @param {Record<string, any>} env
 * @param {{ slug?: string, slugs?: string[], max?: number, offset?: number, limit?: number, dryRun?: boolean }} [opts]
 */
export async function ingestLiveConnectors(env, opts = {}) {
  if (!supabaseConfig(env, { service: false })) {
    throw new Error("supabase_not_configured");
  }
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");

  const stores = [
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

  const total = CANONICAL_SEARCHES.length;
  let items = CANONICAL_SEARCHES;
  const slugList = Array.isArray(opts.slugs)
    ? opts.slugs.map((s) => String(s || "").trim()).filter(Boolean)
    : opts.slug
      ? [String(opts.slug).trim()]
      : [];
  if (slugList.length) {
    const want = new Set(slugList);
    items = CANONICAL_SEARCHES.filter((x) => want.has(x.slug));
  } else if (opts.offset != null || opts.limit != null) {
    // Batch window for the scheduled cursor (offset .. offset+limit).
    const start = Math.max(0, Number(opts.offset) || 0);
    const end = opts.limit ? start + Math.max(1, Number(opts.limit)) : undefined;
    items = items.slice(start, end);
  }
  if (opts.max && opts.max > 0) items = items.slice(0, opts.max);

  /** @type {Array<Record<string, unknown>>} */
  const payload = [];
  const errors = [];
  const details = [];
  /** @type {Set<string>} */
  const okSlugs = new Set();
  let aiPicks = 0;
  let rulePicks = 0;

  // Same gating as the old whole-batch flush: only drop stale matches on
  // targeted runs (explicit slugs or a bounded max), never on full scans.
  const allowClear =
    slugList.length > 0 ||
    Boolean(opts.max && opts.max < CANONICAL_SEARCHES.length);

  for (const item of items) {
    /** @type {string|null} */
    let anchorName = null;
    /** @type {Array<Record<string, unknown>>} */
    const itemOffers = [];
    for (const store of stores) {
      try {
        const offers = await store.search(item.search);
        const matchOpts = {
          brandAliases: item.brandAliases,
          requiredTokens: item.requiredTokens,
          anchorName,
        };
        // Prefer cheapest strong same-name hit (Mercado best_store must follow
        // price, not a sticky AI/SKU pick). Fall back to hybrid when no strong match.
        let best = pickCheapestSameNameOffer(
          item.match,
          offers || [],
          INGEST_CHEAPEST_MIN_SCORE,
          item.brandAliases,
          item.requiredTokens,
        );
        if (!best) {
          best = await pickBestOfferHybrid(env, item.match, offers, 0.55, matchOpts);
        }
        if (best && passesHardGate(item.match, best, matchOpts)) {
          if (best.match_via === "ai" || best.match_via === "ai_nvidia") aiPicks += 1;
          else rulePicks += 1;
          // Only lock later stores to the first pick when the canasta item has a
          // brand (Coca-Cola, etc.). For generic produce ("tomate 1 kg"), the
          // first store often picks Santa Cruz and then rejects cheaper Perita
          // / Lisa on other súpers.
          if (!anchorName && item.brandAliases?.length) anchorName = best.name;
          itemOffers.push({
            slug: item.slug,
            store_id: store.id,
            external_id: String(best.external_id),
            name: best.name,
            price_gs: best.price_gs,
            url: best.url,
            in_stock: best.in_stock !== false,
            match_score: best.match_score,
          });
        }
      } catch (e) {
        errors.push({
          slug: item.slug,
          store_id: store.id,
          error: String(e?.message || e).slice(0, 160),
        });
      }
      await sleep(250);
    }

    // Empty scrape: keep last known matches — never wipe the product.
    if (!itemOffers.length) continue;

    if (opts.dryRun) {
      payload.push(...itemOffers);
      okSlugs.add(item.slug);
      continue;
    }

    // Flush per product so a cron tick cancelled mid-batch still keeps
    // everything scraped so far (one giant RPC at the end lost it all).
    try {
      const detail = await rpc(env, "ingest_live_offers", {
        p_secret: secret,
        p_offers: itemOffers,
      });
      if (detail) details.push(detail);
      payload.push(...itemOffers);
      okSlugs.add(item.slug);
    } catch (e) {
      errors.push({
        slug: item.slug,
        store_id: "_ingest",
        error: String(e?.message || e).slice(0, 160),
      });
      continue;
    }

    // Drop stale store matches only for slugs that got at least one new offer.
    if (allowClear) {
      try {
        await rpc(env, "clear_stale_matches", {
          p_secret: secret,
          p_slug: item.slug,
          p_keep_stores: itemOffers.map((o) => o.store_id),
        });
      } catch {
        /* optional RPC — ignore if missing */
      }
    }
  }

  if (!payload.length) {
    return {
      mode: "live",
      status: "no_offers",
      persisted: !opts.dryRun,
      total,
      scanned: items.length,
      errors,
      aiPicks,
      rulePicks,
      slugs: items.map((i) => i.slug),
      ok_slugs: [],
      live_offers: opts.dryRun ? [] : undefined,
      finished_at: new Date().toISOString(),
    };
  }

  return {
    mode: "live",
    status: "ok",
    persisted: !opts.dryRun,
    total,
    scanned: items.length,
    offers: payload.length,
    aiPicks,
    rulePicks,
    errors,
    detail: details,
    slugs: items.map((i) => i.slug),
    ok_slugs: [...okSlugs],
    samples: payload.slice(0, 6),
    live_offers: opts.dryRun ? payload : undefined,
    finished_at: new Date().toISOString(),
  };
}
