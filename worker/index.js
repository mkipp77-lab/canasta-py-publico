import {
  SECURITY_HEADERS,
  assetCacheControl,
  corsHeaders,
  json,
  publicError,
  rateLimit,
  clientIp,
  sanitizeQuery,
  sanitizeSlugs,
  authorizeCronSecret,
} from "./lib/http.js";
import { rpc, supabaseConfig } from "./lib/supabase.js";
import {
  ingestDemoCatalog,
  ingestLiveConnectors,
  STORE_DISPLAY_NAMES,
} from "./lib/ingest.js";
import { DEMO_PRODUCTS } from "./data/demo-catalog.js";
import {
  safeHttpUrl,
  safeStoreOfferUrl,
  sanePriceGs,
  STORE_URL_HOSTS,
} from "./lib/sanitize.js";
import { listCanastaCatalog, resolveCanastaSlug } from "./lib/resolve.js";
import { suggestQueriesLive } from "./lib/suggest.js";
import { exploreRelatedOffers, sanitizePreferUrls } from "./lib/explore.js";
import { buildCompareFromExplore } from "./lib/exploreCompare.js";
import { listProductLinks, saveProductLink, sanitizeOfferRef } from "./lib/productLinks.js";
import {
  cacheGet,
  cachePut,
  cacheQueryKey,
  invalidateTrendsCache,
  SEARCH_CACHE_TTL_SEC,
} from "./lib/searchCache.js";
import { compactTrendRows } from "./lib/trendsCompact.js";
import { recordUserComparison } from "./lib/featured.js";
import { saveMatchFeedback, exportMatchFeedback } from "./lib/feedback.js";
import { resolveBadComparison, saveCompareFeedback } from "./lib/compareFeedback.js";
import { CANASTA_PRODUCTS } from "./data/canasta.js";
import { getEmbeddedAsset } from "./embedded-web.js";
import { sendSupportEmail, isValidSupportEmail, normalizeSupportEmail } from "./lib/support.js";
import {
  SUPPORT_TURNSTILE_ACTION,
  normalizeTurnstileToken,
  verifyTurnstileToken,
} from "./lib/turnstile.js";
import { identifyProductFromImage } from "./lib/imageSearch.js";
import {
  RECEIPT_TURNSTILE_ACTION,
  confirmReceiptLine,
  createReceiptScanFromImage,
  deleteReceiptScan,
  getReceiptQuotaState,
  getReceiptScan,
  listReceiptScans,
  matchReceiptScanProgress,
} from "./lib/receipts.js";
import { RECEIPT_MATCH_BATCH } from "./lib/receiptMatch.js";
import {
  absoluteOgImage,
  DEFAULT_OG_DESCRIPTION,
  DEFAULT_OG_IMAGE,
  DEFAULT_OG_TITLE,
  extractShareOgFields,
  injectOgMeta,
  rememberCompareOg,
  resolveCompareOg,
} from "./lib/ogMeta.js";
import { requireAuthUser } from "./lib/auth.js";
import {
  isAdminUser,
  recordAppPresence,
  listAdminActivity,
  listAdminUsers,
  adminSetSubscription,
  adminExtendTrial,
  adminResetPresence,
  ADMIN_TRIAL_EXTEND_DAYS,
  enqueueAdminPushTest,
} from "./lib/admin.js";
import {
  addProductToUserList,
  getUserListTrends,
  listFullMessage,
  listItemLimitForSubscription,
  removeFromUserList,
} from "./lib/userList.js";
import {
  LIST_REFRESH_BATCH,
  LIST_PROGRESS_BATCH,
  oldestCanastaSlugs,
  staleCanastaSlugs,
  asuncionDateString,
  asuncionDayStartMs,
  refreshListBackedProducts,
  refreshMarketProductsToday,
  refreshStaleMarketProducts,
  refreshUserListProducts,
  refreshUserListProductsProgress,
  MARKET_PROGRESS_BATCH,
  MARKET_REFRESH_BATCH,
} from "./lib/listRefresh.js";
import {
  createShareLink,
  getShareLink,
  isValidShareId,
  refreshShareSnapshot,
  sharePublicUrl,
  SHARE_RESULT_TTL_SEC,
  SHARE_TTL_SEC,
} from "./lib/shareLinks.js";
import {
  alertsDemoEnabled,
  alertsFeatureEnabled,
  deleteAlertForUser,
  demoEnqueueAlert,
  demoSetSubscription,
  expireAlertSubscriptions,
  getAlertSubscription,
  listAlertFeed,
  listProductAlerts,
  listRecentAlerts,
  markAlertsSeen,
  purgeOldAlertRows,
  setAlertThreshold,
  setAlertsEnabled,
  setProductAlert,
  startAlertTrial,
  uenoSipapAlias,
} from "./lib/alerts.js";
import { welcomePlanVariant } from "./lib/alertMath.js";
import { getUserPrefs, markWelcomeSeen } from "./lib/userPrefs.js";
import {
  registerPushSubscription,
  unregisterPushSubscription,
  listPushSubscriptions,
  vapidConfigured,
  vapidPublicKey,
} from "./lib/webPush.js";
import {
  dispatchClaimedNotificationItems,
  dispatchNotificationOutbox,
} from "./lib/outbox.js";
import {
  startMarketBgRun,
  cancelMarketBgRun,
  readMarketBgState,
  marketBgStatePublic,
  tickMarketBgRun,
} from "./lib/marketRefreshBg.js";
import {
  alertsMonthlyPriceGs,
  pagoparConfigured,
  startPagoparCheckout,
  verifyAndApplyPagoparHash,
  applyPagoparPayment,
} from "./lib/pagopar.js";

/** Store ids accepted on public /api/confirm (derived from STORE_URL_HOSTS). */
const CONFIRM_STORE_IDS = new Set(Object.keys(STORE_URL_HOSTS));

function confirmWritesEnabled(env) {
  return String(env.CONFIRM_PUBLIC_WRITES ?? "true").toLowerCase() !== "false";
}

/**
 * @param {Record<string, string>} env
 */
function demoMode(env) {
  return String(env.INGEST_DEMO_MODE || "true").toLowerCase() === "true";
}

function demoRows() {
  const rows = [];
  for (const p of DEMO_PRODUCTS) {
    for (const [storeId, offer] of Object.entries(p.prices)) {
      const storeName =
        storeId === "superseis" ? "Superseis" : storeId === "stock" ? "Stock" : "Casa Rica";
      rows.push({
        product_id: p.slug,
        slug: p.slug,
        name: p.name,
        brand: p.brand,
        size_label: p.size_label,
        category: p.category,
        store_id: storeId,
        store_name: storeName,
        price_gs: offer.price_gs,
        product_url: offer.url,
        in_stock: true,
        scraped_at: new Date().toISOString(),
      });
    }
  }
  return rows;
}

function demoSearch(q, limit) {
  const term = q.toLowerCase();
  return demoRows()
    .filter(
      (r) =>
        r.name.toLowerCase().includes(term) ||
        (r.brand || "").toLowerCase().includes(term) ||
        r.slug.includes(term.replace(/\s+/g, "-")),
    )
    .slice(0, limit);
}

function demoProduct(slug) {
  return demoRows()
    .filter((r) => r.slug === slug)
    .sort((a, b) => a.price_gs - b.price_gs);
}

function demoFeatured(limit) {
  const bySlug = new Map();
  for (const r of demoRows()) {
    const cur = bySlug.get(r.slug) || {
      product_id: r.product_id,
      slug: r.slug,
      name: r.name,
      brand: r.brand,
      size_label: r.size_label,
      category: r.category,
      best_price_gs: r.price_gs,
      worst_price_gs: r.price_gs,
      store_count: 0,
      stores: new Set(),
      scraped_at: r.scraped_at,
    };
    cur.best_price_gs = Math.min(cur.best_price_gs, r.price_gs);
    cur.worst_price_gs = Math.max(cur.worst_price_gs, r.price_gs);
    cur.stores.add(r.store_id);
    cur.store_count = cur.stores.size;
    bySlug.set(r.slug, cur);
  }
  return [...bySlug.values()]
    .map(({ stores, ...rest }) => rest)
    .sort((a, b) => b.worst_price_gs - b.best_price_gs - (a.worst_price_gs - a.best_price_gs))
    .slice(0, limit);
}

function demoBasket(slugs) {
  const stores = [
    { store_id: "superseis", store_name: "Superseis" },
    { store_id: "stock", store_name: "Stock" },
    { store_id: "casarica", store_name: "Casa Rica" },
  ];
  return stores.map((st) => {
    let total = 0;
    let missing = 0;
    const lines = slugs.map((slug) => {
      const row = demoRows().find((r) => r.slug === slug && r.store_id === st.store_id);
      if (!row) {
        missing += 1;
        return { slug, name: null, price_gs: null, product_url: null };
      }
      total += row.price_gs;
      return {
        slug,
        name: row.name,
        price_gs: row.price_gs,
        product_url: row.product_url,
      };
    });
    return {
      store_id: st.store_id,
      store_name: st.store_name,
      total_gs: total,
      missing_count: missing,
      lines,
    };
  }).sort((a, b) => a.missing_count - b.missing_count || a.total_gs - b.total_gs);
}

/**
 * @param {Request} request
 * @param {Record<string, string>} env
 * @param {Response} response
 */
function withCors(request, env, response) {
  const headers = new Headers(response.headers);
  const cors = corsHeaders(request, env);
  for (const [k, v] of Object.entries(cors)) headers.set(k, v);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, { status: response.status, headers });
}

/**
 * @param {Request} request
 * @param {Record<string, string>} env
 * @param {ExecutionContext} [ctx]
 */
async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const ip = clientIp(request);
  const rl = rateLimit(`api:${ip}`, 90, 60_000);
  if (!rl.allowed) return publicError(429, "Demasiadas solicitudes. Probá de nuevo en un minuto.");

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...corsHeaders(request, env) } });
  }

  const useDb = Boolean(supabaseConfig(env, { service: false }));

  if (path === "/api/health" && request.method === "GET") {
    // Public: minimal liveness. Details only for cron/admin secret.
    const admin = await authorizeCronSecret(request, env);
    if (!admin) return json({ ok: true });
    return json({
      ok: true,
      demo: demoMode(env),
      db: useDb,
      time: new Date().toISOString(),
    });
  }

  /**
   * Create a short share link for a comparison (`/c/<id>`).
   * Body: { compare, q?, title?, image?, snapshot? }
   * Snapshot (explore + compare) is stored in Supabase for ~24h.
   */
  if (path === "/api/share" && request.method === "POST") {
    const shareRl = rateLimit(`share:${ip}`, 20, 60_000);
    if (!shareRl.allowed) {
      return publicError(429, "Demasiados enlaces. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    const created = await createShareLink(env, body);
    if (!created) {
      return publicError(400, "No se pudo crear el enlace corto.");
    }
    if (created.title || created.image) {
      try {
        await rememberCompareOg(env, {
          key: created.compare,
          title: created.title || created.compare,
          image: created.image,
        });
      } catch {
        /* non-fatal */
      }
    }
    const origin = (() => {
      try {
        return new URL(request.url).origin;
      } catch {
        return "https://canastapy.com";
      }
    })();
    return json({
      ok: true,
      id: created.id,
      url: sharePublicUrl(created.id, origin),
      cached: Boolean(created.cached),
      expires_in_sec: created.expires_in_sec || SHARE_RESULT_TTL_SEC,
      link_ttl_sec: SHARE_TTL_SEC,
    });
  }

  /** Resolve a short share link payload (includes cached snapshot when fresh). */
  {
    const shareGet = path.match(/^\/api\/share\/([a-z0-9]{4,16})$/i);
    if (shareGet && request.method === "GET") {
      const id = shareGet[1];
      if (!isValidShareId(id)) return publicError(400, "Enlace inválido.");
      const hit = await getShareLink(env, id);
      if (!hit) return publicError(404, "Enlace no encontrado o expirado.");
      return json({
        ok: true,
        id: hit.id,
        q: hit.q,
        compare: hit.compare,
        title: hit.title,
        image: hit.image,
        createdAt: hit.createdAt,
        url: sharePublicUrl(hit.id, new URL(request.url).origin),
        cached: Boolean(hit.cached),
        expired: Boolean(hit.expired),
        expires_at: hit.expires_at,
        snapshot: hit.snapshot || null,
        expires_in_sec: hit.expires_in_sec || SHARE_RESULT_TTL_SEC,
        link_ttl_sec: SHARE_TTL_SEC,
      });
    }
  }

  /** Refresh an expired/missing snapshot after live re-explore. */
  {
    const shareRefresh = path.match(/^\/api\/share\/([a-z0-9]{4,16})\/refresh$/i);
    if (shareRefresh && request.method === "POST") {
      const id = shareRefresh[1];
      if (!isValidShareId(id)) return publicError(400, "Enlace inválido.");
      const refreshRl = rateLimit(`share-refresh:${ip}`, 20, 60_000);
      if (!refreshRl.allowed) {
        return publicError(429, "Demasiadas actualizaciones. Esperá un minuto.");
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      const refreshed = await refreshShareSnapshot(env, id, body);
      if (!refreshed) {
        return publicError(400, "No se pudo actualizar el enlace.");
      }
      return json({
        ok: true,
        id: refreshed.id,
        cached: true,
        expires_at: refreshed.expires_at,
        expires_in_sec: SHARE_RESULT_TTL_SEC,
      });
    }
  }

  if (path === "/api/catalog" && request.method === "GET") {
    return json({ source: "canasta", items: listCanastaCatalog() });
  }

  /** Autocomplete — canasta + curated aliases + popular DB phrases (no scrapers). */
  if (path === "/api/suggest" && request.method === "GET") {
    const q = sanitizeQuery(url.searchParams.get("q") || "");
    if (q.length < 2) return json({ query: q, suggestions: [] });
    const suggestRl = rateLimit(`suggest:${ip}`, 90, 60_000);
    if (!suggestRl.allowed) {
      return publicError(429, "Demasiadas solicitudes. Probá de nuevo en un minuto.");
    }
    const limitRaw = Number(url.searchParams.get("limit") || 8);
    const suggestions = await suggestQueriesLive(env, q, { limit: limitRaw });
    return json(
      { query: q, suggestions },
      200,
      { "Cache-Control": "public, max-age=120, stale-while-revalidate=600" },
    );
  }

  if (path === "/api/resolve" && request.method === "GET") {
    const q = sanitizeQuery(url.searchParams.get("q") || "");
    if (q.length < 2) return publicError(400, "Escribí al menos 2 caracteres.");
    const hit = resolveCanastaSlug(q);
    return json({ query: q, match: hit });
  }

  /**
   * Live scrape of RELATED products (light filter). User picks which ones count.
   * Shared KV cache (~20 min) — same results for every user/platform.
   */
  if (path === "/api/explore" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const q = sanitizeQuery(body.q || url.searchParams.get("q") || "");
    if (q.length < 2) return publicError(400, "Escribí al menos 2 caracteres.");
    const bypassCache = body.fresh === true || url.searchParams.get("fresh") === "1";
    const preferUrls = sanitizePreferUrls(body.prefer_urls || body.preferUrls);

    if (!bypassCache && !preferUrls.length) {
      const cached = await cacheGet(env, "explore-v5", { q: cacheQueryKey(q) });
      if (cached?.candidates) {
        return json({
          ok: true,
          ...cached,
          cached: true,
          cache_ttl_sec: SEARCH_CACHE_TTL_SEC,
        });
      }
    }

    const exploreRl = rateLimit(`explore:${ip}`, 5, 60_000);
    if (!exploreRl.allowed) {
      return publicError(429, "Demasiadas búsquedas en vivo. Esperá un minuto.");
    }

    try {
      const detail = await exploreRelatedOffers(env, q, {
        limitPerStore: 10,
        bypassCache: bypassCache || preferUrls.length > 0,
        preferUrls,
      });
      return json({ ok: true, ...detail });
    } catch (e) {
      console.error("explore_failed", e?.message || e);
      return publicError(500, "No se pudo buscar en los súpers ahora.");
    }
  }

  /**
   * Image → search query (+ optional PY supermarket links via Google).
   * Prefers Gemini + Google Search when GEMINI_API_KEY is set; else Cloud
   * Vision / Workers AI. The client runs explore with the query and any links.
   */
  if (path === "/api/image-search" && request.method === "POST") {
    const imgRl = rateLimit(`img:${ip}`, 6, 60_000);
    if (!imgRl.allowed) {
      return publicError(429, "Demasiadas búsquedas por imagen. Esperá un minuto.");
    }

    const buffer = await request.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) {
      return publicError(400, "No recibimos ninguna imagen.");
    }
    if (buffer.byteLength > 6 * 1024 * 1024) {
      return publicError(413, "La imagen es muy grande (máx. 6 MB).");
    }

    try {
      const res = await identifyProductFromImage(env, buffer);
      if (!res.ok) return publicError(422, res.error || "No pudimos identificar el producto.");
      return json({
        ok: true,
        query: res.query,
        caption: res.caption,
        source: res.source || undefined,
        google_links: Array.isArray(res.google_links) ? res.google_links : undefined,
        // Present when Google Vision/Search was skipped/failed (Workers AI fallback).
        // Sanitized — never includes the API key. Helps diagnose GCP billing/API/key issues.
        vision_status: res.vision_status || undefined,
        vision_error: res.vision_error || undefined,
      });
    } catch (e) {
      console.error("image_search_failed", e?.message || e);
      return publicError(500, "No se pudo analizar la imagen ahora.");
    }
  }

  /**
   * Compare using the same explore candidates (no second scrape / Vision / LLM).
   * Body: { product, candidates[], query? }
   */
  if (path === "/api/compare-explore" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    const product = sanitizeOfferRef({
      store_id: body.product?.store_id || body.store_id,
      external_id: body.product?.external_id || body.external_id,
      name: body.product?.name || body.name,
      price_gs: body.product?.price_gs ?? body.price_gs,
      url: body.product?.url || body.url,
      image_url: body.product?.image_url || body.image_url,
    });
    if (!product?.store_id || !product?.external_id) {
      return publicError(400, "Indicá el producto (store_id + external_id).");
    }
    if (!product.name) product.name = sanitizeQuery(body.query || body.q || "") || "producto";

    const candidates = Array.isArray(body.candidates) ? body.candidates.slice(0, 80) : [];
    if (!candidates.length) {
      return publicError(400, "Faltan candidatos de la búsqueda.");
    }

    const rl = rateLimit(`compare-ex:${ip}`, 20, 60_000);
    if (!rl.allowed) {
      return publicError(429, "Demasiadas comparaciones. Esperá un minuto.");
    }

    try {
      const linked = await listProductLinks(env, product.store_id, product.external_id);
      const detail = await buildCompareFromExplore(
        product.name,
        candidates,
        { ...product, id: `${product.store_id}:${product.external_id}` },
        linked.ok ? linked.links : [],
        env,
      );
      try {
        await recordUserComparison(env, detail);
      } catch {
        /* non-fatal */
      }
      try {
        const sourceImg =
          product.image_url ||
          detail.matches?.find((m) => m.is_source)?.image_url ||
          detail.matches?.find((m) => m.image_url)?.image_url ||
          null;
        await rememberCompareOg(env, {
          key: `${product.store_id}:${product.external_id}`,
          title: detail.product_name || product.name,
          image: sourceImg,
        });
      } catch {
        /* non-fatal */
      }
      return json(detail);
    } catch (e) {
      console.error("compare_explore_failed", e?.message || e);
      return publicError(500, "No se pudo armar la comparación.");
    }
  }

  /** Confirm or reject a cross-store product link. */
  if (path === "/api/link" && request.method === "POST") {
    const linkRl = rateLimit(`link:${ip}`, 30, 60_000);
    if (!linkRl.allowed) {
      return publicError(429, "Demasiados votos. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    try {
      const result = await saveProductLink(env, body);
      if (!result.ok) return publicError(400, result.error || "No se pudo guardar.");
      return json(result);
    } catch (e) {
      console.error("link_failed", e?.message || e);
      return publicError(500, "No se pudo guardar el vínculo.");
    }
  }

  /** List confirmed links for one offer. */
  if (path === "/api/links" && request.method === "GET") {
    const store_id = String(url.searchParams.get("store_id") || "").slice(0, 40);
    const external_id = String(url.searchParams.get("external_id") || "").slice(0, 120);
    const result = await listProductLinks(env, store_id, external_id);
    if (!result.ok) return publicError(400, result.error || "Referencia inválida.");
    return json(result);
  }

  /**
   * Persist user-chosen offers as the canasta match for a slug (one per store).
   * Hardened: kill-switch, store URL allowlist, price bounds, no clear_stale wipe.
   */
  if (path === "/api/confirm" && request.method === "POST") {
    const confirmRl = rateLimit(`confirm:${ip}`, 4, 60_000);
    if (!confirmRl.allowed) {
      return publicError(429, "Demasiados guardados. Probá de nuevo en un minuto.");
    }
    if (!confirmWritesEnabled(env)) {
      return publicError(403, "El guardado público está deshabilitado.");
    }
    if (!useDb || demoMode(env)) {
      return publicError(503, "Guardado no disponible en modo demo.");
    }

    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }

    const slug = sanitizeSlugs([body.slug || ""])[0];
    if (!slug || !CANASTA_PRODUCTS.some((p) => p.slug === slug)) {
      return publicError(400, "Slug de canasta inválido.");
    }

    const picks = Array.isArray(body.picks)
      ? body.picks.slice(0, CONFIRM_STORE_IDS.size)
      : [];
    if (!picks.length) return publicError(400, "Elegí al menos un producto.");

    const secret = env.CRON_SECRET || "";
    if (!secret) return publicError(503, "Servicio no configurado.");

    /** @type {Array<Record<string, unknown>>} */
    const payload = [];
    const seenStores = new Set();
    for (const p of picks) {
      const store_id = String(p.store_id || "").slice(0, 40);
      const external_id = String(p.external_id || "").slice(0, 120);
      const name = String(p.name || "").slice(0, 240);
      const price_gs = sanePriceGs(p.price_gs);
      const offerUrl = safeStoreOfferUrl(store_id, p.url);
      if (!store_id || !external_id || !name || !offerUrl || price_gs == null) {
        continue;
      }
      if (!CONFIRM_STORE_IDS.has(store_id)) continue;
      if (seenStores.has(store_id)) continue; // one pick per store
      seenStores.add(store_id);
      payload.push({
        slug,
        store_id,
        external_id,
        name,
        price_gs,
        url: offerUrl,
        in_stock: true,
        match_score: 1,
      });
    }
    if (!payload.length) return publicError(400, "Selección inválida.");

    try {
      // Upsert only — do not clear_stale_matches from the public path (integrity).
      const detail = await rpc(env, "ingest_live_offers", {
        p_secret: secret,
        p_offers: payload,
      });
      const rows = (await rpc(env, "get_product_prices", { p_slug: slug })) || [];
      try {
        await recordUserComparison(env, {
          product_name: payload[0]?.name || slug,
          suggested_slug: slug,
          matches: payload.map((p) => ({
            store_id: p.store_id,
            store_name: STORE_DISPLAY_NAMES[p.store_id] || p.store_id,
            external_id: p.external_id,
            name: p.name,
            price_gs: p.price_gs,
            url: p.url,
          })),
        });
      } catch {
        /* non-fatal */
      }
      return json({ ok: true, slug, saved: payload.length, detail, rows });
    } catch (e) {
      console.error("confirm_failed", e?.message || e);
      return publicError(500, "No se pudo guardar la selección.");
    }
  }

  /**
   * Public on-demand scrape for one canasta slug (or resolve from q).
   * Strict rate limit — hits supermarket sites.
   *
   * Persistence gate: only admin (JWT + hard email) or cron-secret callers
   * write scraped offers to the DB. Anonymous/regular visitors still get the
   * live prices (dry-run scrape merged over stored rows) so the product page
   * UX is identical, but strangers can no longer mutate basket data.
   * See docs/ARCHITECTURE.md §5.
   */
  if (path === "/api/refresh" && request.method === "POST") {
    const refreshRl = rateLimit(`refresh:${ip}`, 4, 60_000);
    if (!refreshRl.allowed) {
      return publicError(429, "Demasiadas actualizaciones. Esperá un minuto.");
    }

    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const q = sanitizeQuery(body.q || url.searchParams.get("q") || "");
    let slug = sanitizeSlugs([body.slug || url.searchParams.get("slug") || ""])[0];

    if (!slug && q) {
      const hit = resolveCanastaSlug(q);
      if (hit) slug = hit.slug;
    }
    if (!slug) return publicError(400, "Indicá un producto de la canasta (slug o búsqueda).");

    const known = CANASTA_PRODUCTS.some((p) => p.slug === slug);
    if (!known) return publicError(404, "Producto no está en la canasta.");

    if (!useDb || demoMode(env)) {
      return json({
        ok: true,
        skipped: true,
        reason: "demo_mode",
        slug,
        rows: demoProduct(slug),
      });
    }

    // Skip scrape if we already have fresh data (< 12 min)
    try {
      const existing = await rpc(env, "get_product_prices", { p_slug: slug });
      const newest = (existing || [])
        .map((r) => Date.parse(r.scraped_at || 0))
        .filter((t) => Number.isFinite(t))
        .sort((a, b) => b - a)[0];
      if (newest && Date.now() - newest < 12 * 60 * 1000) {
        return json({
          ok: true,
          skipped: true,
          reason: "fresh",
          slug,
          scraped_at: new Date(newest).toISOString(),
          rows: existing,
        });
      }
    } catch {
      /* continue to scrape */
    }

    try {
      const cronCaller = await authorizeCronSecret(request, env);
      const authUser = cronCaller ? null : await requireAuthUser(request, env);
      const canPersist = Boolean(cronCaller) || isAdminUser(authUser, env);

      if (canPersist) {
        const detail = await ingestLiveConnectors(env, { slug });
        let rows = [];
        try {
          rows = (await rpc(env, "get_product_prices", { p_slug: slug })) || [];
        } catch {
          rows = [];
        }
        return json({
          ok: true,
          refreshed: true,
          persisted: true,
          slug,
          offers: detail?.offers ?? 0,
          aiPicks: detail?.aiPicks ?? 0,
          status: detail?.status,
          rows,
          samples: detail?.samples || [],
        });
      }

      // Live read for everyone else: scrape without writes and overlay the
      // fresh prices on the stored rows (same shape as get_product_prices).
      const detail = await ingestLiveConnectors(env, { slug, dryRun: true });
      const live = Array.isArray(detail?.live_offers) ? detail.live_offers : [];
      let baseRows = [];
      try {
        baseRows = (await rpc(env, "get_product_prices", { p_slug: slug })) || [];
      } catch {
        baseRows = [];
      }
      const byStore = new Map(baseRows.map((r) => [String(r.store_id), r]));
      const nowIso = new Date().toISOString();
      for (const o of live) {
        const storeId = String(o.store_id);
        const prev = byStore.get(storeId) || null;
        byStore.set(storeId, {
          product_id: prev?.product_id ?? null,
          slug,
          name: prev?.name || String(o.name || slug),
          brand: prev?.brand ?? null,
          size_label: prev?.size_label ?? null,
          category: prev?.category ?? "canasta",
          store_id: storeId,
          store_name: prev?.store_name || STORE_DISPLAY_NAMES[storeId] || storeId,
          price_gs: Math.round(Number(o.price_gs)),
          product_url: o.url || prev?.product_url || null,
          in_stock: o.in_stock !== false,
          scraped_at: nowIso,
        });
      }
      const rows = [...byStore.values()].sort(
        (a, b) => Number(a.price_gs) - Number(b.price_gs),
      );
      return json({
        ok: true,
        refreshed: true,
        persisted: false,
        slug,
        offers: live.length,
        status: detail?.status,
        rows,
      });
    } catch (e) {
      console.error("refresh_failed", e?.message || e);
      return publicError(500, "No se pudo actualizar ese producto ahora.");
    }
  }

  if (path === "/api/search" && request.method === "GET") {
    const q = sanitizeQuery(url.searchParams.get("q") || "");
    if (q.length < 2) return publicError(400, "Escribí al menos 2 caracteres.");
    const limit = Math.min(Number(url.searchParams.get("limit") || 30) || 30, 50);
    if (!useDb || demoMode(env)) return json({ source: "demo", query: q, rows: demoSearch(q, limit) });
    try {
      const rows = await rpc(env, "search_prices", { p_query: q, p_limit: limit });
      return json({ source: "db", query: q, rows: rows || [] });
    } catch {
      return json({ source: "demo", query: q, rows: demoSearch(q, limit) });
    }
  }

  if (path.startsWith("/api/product/") && request.method === "GET") {
    const slug = sanitizeSlugs([path.slice("/api/product/".length)])[0];
    if (!slug) return publicError(400, "Producto inválido.");
    if (!useDb || demoMode(env)) {
      const rows = demoProduct(slug);
      if (!rows.length) return publicError(404, "Producto no encontrado.");
      return json({ source: "demo", slug, rows });
    }
    try {
      const rows = await rpc(env, "get_product_prices", { p_slug: slug });
      if (!rows?.length) return publicError(404, "Producto no encontrado.");
      return json({ source: "db", slug, rows });
    } catch {
      const rows = demoProduct(slug);
      if (!rows.length) return publicError(404, "Producto no encontrado.");
      return json({ source: "demo", slug, rows });
    }
  }

  /** Public Supabase Auth config for the browser (anon key is safe to expose). */
  if (path === "/api/public-config" && request.method === "GET") {
    const cfg = supabaseConfig(env, { service: false });
    const turnstileSitekey = String(env.TURNSTILE_SITE_KEY || "").trim() || null;
    const alertsPublic = {
      alerts_enabled: alertsFeatureEnabled(env),
      alerts_demo: alertsDemoEnabled(env),
      vapid_public_key: vapidPublicKey(env),
      push_ready: vapidConfigured(env),
      pagopar_ready: pagoparConfigured(env),
      monthly_price_gs: alertsMonthlyPriceGs(env),
      ueno_sipap_alias: uenoSipapAlias(env),
      trial_days: 30,
      // Default / trial threshold; paid users pick 3/5/10/15 via set_threshold.
      alert_pct_threshold: 3,
    };
    if (!cfg) {
      return json({
        auth: false,
        supabase_url: null,
        supabase_anon_key: null,
        turnstile_sitekey: turnstileSitekey,
        ...alertsPublic,
      });
    }
    return json({
      auth: true,
      supabase_url: cfg.url,
      supabase_anon_key: cfg.key,
      turnstile_sitekey: turnstileSitekey,
      ...alertsPublic,
    });
  }

  /**
   * Lightweight presence beacon (anon + optional JWT).
   * Hashes IP+UA server-side; no raw IP stored in DB.
   */
  if (path === "/api/presence" && request.method === "POST") {
    const presenceRl = rateLimit(`presence:${ip}`, 8, 60_000);
    if (!presenceRl.allowed) {
      return publicError(429, "Demasiadas señales. Esperá un minuto.");
    }
    if (!useDb || demoMode(env)) {
      return json({ ok: true, skipped: true });
    }
    try {
      const user = await requireAuthUser(request, env);
      await recordAppPresence(env, request, user?.id || null);
      return json({ ok: true });
    } catch (e) {
      console.error("presence_failed", e?.message || e);
      // Soft-fail: never break the SPA for analytics.
      return json({ ok: false });
    }
  }

  /**
   * Admin — anonymous movement aggregates.
   * JWT + hard admin email required (never trust client flags).
   */
  if (path === "/api/admin/activity" && request.method === "GET") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!isAdminUser(user, env)) return publicError(403, "No autorizado.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Admin no disponible en modo demo.");
    }
    const rl = rateLimit(`admin-activity:${user.id}`, 30, 60_000);
    if (!rl.allowed) return publicError(429, "Demasiadas consultas. Esperá un minuto.");
    const days = Math.min(Math.max(Number(url.searchParams.get("days") || 14) || 14, 1), 90);
    try {
      const data = await listAdminActivity(env, days);
      return json(data);
    } catch (e) {
      console.error("admin_activity_failed", e?.message || e);
      return publicError(500, "No se pudo cargar la actividad.");
    }
  }

  /**
   * Admin — wipe app_presence (activity counters / Anónimos recientes → 0).
   * Does not delete users, subscriptions, push, outbox, or price data.
   */
  if (path === "/api/admin/activity/reset" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!isAdminUser(user, env)) return publicError(403, "No autorizado.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Admin no disponible en modo demo.");
    }
    const rl = rateLimit(`admin-activity-reset:${user.id}`, 5, 60_000);
    if (!rl.allowed) return publicError(429, "Demasiados cambios. Esperá un minuto.");
    try {
      const result = await adminResetPresence(env);
      if (!result.ok) {
        return publicError(400, "No se pudo reiniciar la actividad.");
      }
      return json(result);
    } catch (e) {
      console.error("admin_activity_reset_failed", e?.message || e);
      return publicError(500, "No se pudo reiniciar la actividad.");
    }
  }

  /**
   * Admin — registered users + subscription summary.
   */
  if (path === "/api/admin/users" && request.method === "GET") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!isAdminUser(user, env)) return publicError(403, "No autorizado.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Admin no disponible en modo demo.");
    }
    const rl = rateLimit(`admin-users:${user.id}`, 20, 60_000);
    if (!rl.allowed) return publicError(429, "Demasiadas consultas. Esperá un minuto.");
    try {
      const data = await listAdminUsers(env, 300);
      return json(data);
    } catch (e) {
      console.error("admin_users_failed", e?.message || e);
      return publicError(500, "No se pudo cargar usuarios.");
    }
  }

  /**
   * Admin — activate (+days), deactivate, or extend free trial (+15 days).
   * Body: { user_id, action: "activate"|"deactivate"|"extend_trial", days?: 30 }
   * extend_trial always uses 15 days server-side; rejects active paid.
   */
  if (path === "/api/admin/subscription" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!isAdminUser(user, env)) return publicError(403, "No autorizado.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Admin no disponible en modo demo.");
    }
    const rl = rateLimit(`admin-sub:${user.id}`, 20, 60_000);
    if (!rl.allowed) return publicError(429, "Demasiados cambios. Esperá un minuto.");
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    const targetId = String(body?.user_id || "").trim();
    const action = String(body?.action || "").trim().toLowerCase();
    const days = Math.min(Math.max(Number(body?.days) || 30, 1), 90);
    if (!targetId) return publicError(400, "Falta user_id.");
    if (action !== "activate" && action !== "deactivate" && action !== "extend_trial") {
      return publicError(400, "Acción inválida.");
    }
    try {
      if (action === "extend_trial") {
        const result = await adminExtendTrial(env, targetId, ADMIN_TRIAL_EXTEND_DAYS);
        if (!result.ok) {
          if (result.error === "user_not_found") {
            return publicError(404, "Usuario no encontrado.");
          }
          if (result.error === "active_paid") {
            return publicError(
              409,
              "No se puede renovar la prueba: el usuario tiene suscripción activa de pago.",
            );
          }
          return publicError(400, "No se pudo renovar la prueba.");
        }
        return json(result);
      }
      const result = await adminSetSubscription(env, targetId, action, days);
      if (!result.ok) {
        if (result.error === "user_not_found") {
          return publicError(404, "Usuario no encontrado.");
        }
        return publicError(400, "No se pudo actualizar la suscripción.");
      }
      return json(result);
    } catch (e) {
      console.error("admin_subscription_failed", e?.message || e);
      return publicError(500, "No se pudo actualizar la suscripción.");
    }
  }

  /**
   * Admin — enqueue and immediately dispatch a test push.
   * Body: { scope: "user", user_id?|email?, title?, body? }
   *     | { scope: "all"|"subscribers", title?, body? }
   * "all" = any user with a push device; "subscribers" = active paid
   * subscription with a valid period (and at least one device).
   */
  if (path === "/api/admin/push-test" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!isAdminUser(user, env)) return publicError(403, "No autorizado.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Admin no disponible en modo demo.");
    }
    if (!alertsFeatureEnabled(env) || !vapidConfigured(env)) {
      return publicError(503, "Web Push no está configurado.");
    }
    const rl = rateLimit(`admin-push-test:${user.id}`, 10, 60_000);
    if (!rl.allowed) {
      return publicError(429, "Demasiados envíos de prueba. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    const scope = String(body?.scope || "").trim().toLowerCase();
    const targetId = String(body?.user_id || "").trim();
    const targetEmail = String(body?.email || "").trim();
    if (scope !== "user" && scope !== "all" && scope !== "subscribers") {
      return publicError(400, "Alcance inválido.");
    }
    if (scope === "user" && !targetId && !targetEmail) {
      return publicError(400, "Falta user_id o email.");
    }
    try {
      const enqueued = await enqueueAdminPushTest(env, {
        scope,
        userId: targetId || null,
        email: targetEmail || null,
        title: body?.title,
        body: body?.body,
      });
      if (!enqueued.ok) {
        if (enqueued.error === "user_not_found") {
          return publicError(404, "Usuario no encontrado.");
        }
        if (enqueued.error === "no_push_subscriptions") {
          return publicError(400, "El alcance elegido no tiene dispositivos push.");
        }
        return publicError(400, "No se pudo encolar la prueba.");
      }
      const dispatched = await dispatchClaimedNotificationItems(env, enqueued.items);
      return json({
        ok: Boolean(dispatched.ok),
        scope,
        targets: enqueued.targets,
        devices_attempted: Number(dispatched.devices_attempted) || 0,
        sent: Number(dispatched.devices_sent) || 0,
        failed: Number(dispatched.devices_failed) || 0,
        cleaned_expired: Number(dispatched.cleaned_expired) || 0,
      });
    } catch (e) {
      console.error("admin_push_test_failed", e?.message || e);
      return publicError(500, "No se pudo enviar la prueba push.");
    }
  }

  /**
   * Admin — Mercado "Actualizar precios" with live per-product progress.
   * Streams NDJSON events (plan / item_start / item_done / stage / done) while
   * it scrapes, so the panel can name the product it is on instead of guessing.
   *
   * Bounded per request (batch + wall clock): the client posts the slugs it
   * already saw in `skip` and calls again while `remaining > 0`. Same admin
   * gate as the rest of /api/admin/*; crons never touch this path.
   * Body: { limit?: number, skip?: string[] }
   */
  if (path === "/api/admin/mercado-refresh" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!isAdminUser(user, env)) return publicError(403, "No autorizado.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Admin no disponible en modo demo.");
    }
    const rl = rateLimit(`admin-mercado-refresh:${user.id}`, 40, 60_000);
    if (!rl.allowed) {
      return publicError(429, "Demasiadas actualizaciones. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const limit = Math.min(
      Math.max(Number(body?.limit) || MARKET_PROGRESS_BATCH, 1),
      6,
    );
    const skip = sanitizeSlugs(body?.skip, 300);

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    /** @param {Record<string, unknown>} event */
    const send = (event) => writer.write(encoder.encode(`${JSON.stringify(event)}\n`));

    const run = (async () => {
      try {
        const summary = await refreshMarketProductsToday(env, { limit, skip }, send);
        if (summary.attempted > 0) {
          await send({ type: "stage", stage: "snapshot" });
          await snapshotDaily(env).catch((e) =>
            console.error("admin_mercado_snapshot", e?.message || e),
          );
          await invalidateTrendsCache(env).catch(() => {});
        }
        await send({ type: "done", ...summary });
      } catch (e) {
        console.error("admin_mercado_refresh_failed", e?.message || e);
        await send({ type: "error", error: "No se pudo actualizar el mercado." }).catch(
          () => {},
        );
      } finally {
        await writer.close().catch(() => {});
      }
    })();
    ctx?.waitUntil?.(run);

    return new Response(readable, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        // Progress is worthless if a proxy buffers it to the end of the run.
        "X-Accel-Buffering": "no",
      },
    });
  }

  /**
   * Admin — Mercado refresh in background ("Segundo plano").
   * GET → current run state. POST { action: "start" | "cancel" }.
   * The run itself is chunk-processed by the 15-min alerts cron
   * (tickMarketBgRun) so the Admin tab can be closed; on completion the
   * admin gets a Web Push via the admin_test outbox path.
   */
  if (
    path === "/api/admin/mercado-refresh-bg" &&
    (request.method === "GET" || request.method === "POST")
  ) {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!isAdminUser(user, env)) return publicError(403, "No autorizado.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Admin no disponible en modo demo.");
    }
    const rl = rateLimit(`admin-mercado-bg:${user.id}`, 20, 60_000);
    if (!rl.allowed) return publicError(429, "Demasiadas consultas. Esperá un minuto.");
    try {
      if (request.method === "GET") {
        const state = await readMarketBgState(env);
        return json({ ok: true, state: marketBgStatePublic(state) });
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      const action = String(body?.action || "").trim().toLowerCase();
      if (action === "start") {
        const state = await startMarketBgRun(env);
        return json({ ok: true, action, state: marketBgStatePublic(state) });
      }
      if (action === "cancel") {
        const state = await cancelMarketBgRun(env);
        return json({ ok: true, action, state: marketBgStatePublic(state) });
      }
      return publicError(400, "Acción inválida.");
    } catch (e) {
      console.error("admin_mercado_bg_failed", e?.message || e);
      return publicError(500, "No se pudo gestionar el segundo plano.");
    }
  }

  /**
   * Live scrape for products currently on Mi lista (Actualizar).
   * Batched — client may call repeatedly until remaining=0.
   * Kept for compatibility; the UI prefers /api/me/list/refresh-stream.
   */
  if (path === "/api/me/list/refresh" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para usar Mi lista.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Mi lista no está disponible en modo demo.");
    }
    const rl = rateLimit(`me-list-refresh:${user.id}`, 12, 60_000);
    if (!rl.allowed) {
      return publicError(429, "Demasiadas actualizaciones. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const limit = Math.min(
      Math.max(Number(body?.limit) || LIST_REFRESH_BATCH, 1),
      8,
    );
    const force = Boolean(body?.force);
    const offset = Math.max(0, Math.floor(Number(body?.offset) || 0));
    try {
      const result = await refreshUserListProducts(env, user.id, {
        limit,
        force,
        offset,
      });
      if (result.refreshed > 0 || result.failed > 0) {
        try {
          await snapshotDaily(env);
          await invalidateTrendsCache(env);
        } catch (e) {
          console.error("me_list_refresh_snapshot", e?.message || e);
        }
      }
      return json({ ok: true, ...result });
    } catch (e) {
      console.error("me_list_refresh_failed", e?.message || e);
      return publicError(500, "No se pudieron actualizar los precios ahora.");
    }
  }

  /**
   * Mi lista — streamed per-product refresh (install-style progress).
   * JWT required; only the caller's own list. Reuses softRefreshListProduct
   * and skips scrape when live prices are already fresh since Asunción midnight
   * (shared canonical cache) or another request holds the per-slug lock.
   * Body: { limit?: number, skip?: string[], force?: boolean }
   * NDJSON: plan → item_start → item_cached|item_done → stage? → done
   */
  if (path === "/api/me/list/refresh-stream" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para usar Mi lista.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Mi lista no está disponible en modo demo.");
    }
    const rl = rateLimit(`me-list-refresh-stream:${user.id}`, 40, 60_000);
    if (!rl.allowed) {
      return publicError(429, "Demasiadas actualizaciones. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const limit = Math.min(
      Math.max(Number(body?.limit) || LIST_PROGRESS_BATCH, 1),
      6,
    );
    const skip = sanitizeSlugs(body?.skip, 80);
    const force = Boolean(body?.force);

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    /** @param {Record<string, unknown>} event */
    const send = (event) => writer.write(encoder.encode(`${JSON.stringify(event)}\n`));

    const run = (async () => {
      try {
        const summary = await refreshUserListProductsProgress(
          env,
          user.id,
          { limit, skip, force },
          send,
        );
        if (summary.refreshed > 0 || summary.failed > 0) {
          await send({ type: "stage", stage: "snapshot" });
          await snapshotDaily(env).catch((e) =>
            console.error("me_list_stream_snapshot", e?.message || e),
          );
          await invalidateTrendsCache(env).catch(() => {});
        }
        await send({ type: "done", ...summary });
      } catch (e) {
        console.error("me_list_refresh_stream_failed", e?.message || e);
        await send({
          type: "error",
          error: "No se pudieron actualizar los precios ahora.",
        }).catch(() => {});
      } finally {
        await writer.close().catch(() => {});
      }
    })();
    ctx?.waitUntil?.(run);

    return new Response(readable, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      },
    });
  }

  /**
   * Mi lista — requires Supabase Auth JWT.
   * GET  /api/me/list?days=30
   * POST /api/me/list  { name, slug?, offers? }
   * DELETE /api/me/list  { product_id } | { product_ids: string[] }
   */
  if (path === "/api/me/list") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para usar Mi lista.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Mi lista no está disponible en modo demo.");
    }

    if (request.method === "GET") {
      const days = Math.min(Math.max(Number(url.searchParams.get("days") || 30) || 30, 7), 365);
      const rl = rateLimit(`me-list:${user.id}`, 30, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas consultas. Esperá un minuto.");
      try {
        const [rows, subscription] = await Promise.all([
          getUserListTrends(env, user.id, days),
          getAlertSubscription(env, user.id).catch(() => null),
        ]);
        const list_limit = listItemLimitForSubscription(subscription);
        return json({
          source: "db",
          days,
          rows,
          user_id: user.id,
          list_limit,
          list_count: Array.isArray(rows) ? rows.length : 0,
        });
      } catch (e) {
        console.error("me_list_get_failed", e?.message || e);
        return publicError(500, "No se pudo cargar Mi lista.");
      }
    }

    if (request.method === "POST") {
      const rl = rateLimit(`me-list-add:${user.id}`, 20, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiados alta. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      try {
        const result = await addProductToUserList(env, user.id, body);
        if (!result.ok) return publicError(400, result.error || "No se pudo agregar.");
        // Personal list membership does not change market prices / trends KV.
        return json(result);
      } catch (e) {
        const msg = String(e?.message || e);
        if (msg.includes("list_full")) {
          const sub = await getAlertSubscription(env, user.id).catch(() => null);
          return publicError(400, listFullMessage(sub));
        }
        console.error("me_list_add_failed", e?.message || e, e?.detail);
        return publicError(500, "No se pudo agregar a Mi lista.");
      }
    }

    if (request.method === "DELETE") {
      // Bulk multi-select counts as one request; keep headroom for single taps too.
      const rl = rateLimit(`me-list-del:${user.id}`, 60, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiados cambios. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      const ids = [];
      const seen = new Set();
      const pushId = (raw) => {
        const id = String(raw || "").trim();
        if (!id || seen.has(id)) return;
        seen.add(id);
        ids.push(id);
      };
      if (Array.isArray(body?.product_ids)) {
        for (const raw of body.product_ids) pushId(raw);
      }
      pushId(body?.product_id);
      if (!ids.length) return publicError(400, "Falta product_id.");
      if (ids.length > 60) return publicError(400, "Máximo 60 productos por pedido.");
      try {
        let removed = 0;
        let failed = 0;
        for (const productId of ids) {
          try {
            const result = await removeFromUserList(env, user.id, productId);
            if (result?.removed !== false) removed += 1;
          } catch (e) {
            failed += 1;
            console.error("me_list_del_item_failed", productId, e?.message || e);
          }
        }
        // Personal list membership does not change market prices / trends KV.
        return json({ ok: failed === 0, removed, failed, count: ids.length });
      } catch (e) {
        console.error("me_list_del_failed", e?.message || e);
        return publicError(500, "No se pudo quitar el producto.");
      }
    }

    return publicError(405, "Método no permitido.");
  }

  /**
   * Análisis de factura del súper (JWT + optional Turnstile).
   * GET    /api/me/receipts              → historial + cuota
   * POST   /api/me/receipts              → upload imagen → OCR → parse → match stream (NDJSON)
   * GET    /api/me/receipts/:id          → detalle
   * DELETE /api/me/receipts/:id          → detener / borrar análisis
   * POST   /api/me/receipts/:id/match    → continuar matching (NDJSON, lotes)
   * POST   /api/me/receipts/:id/confirm  → confirmar línea ambigua
   */
  const receiptMatch = path.match(/^\/api\/me\/receipts(?:\/([0-9a-f-]{36})(?:\/(match|confirm))?)?$/i);
  if (receiptMatch) {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para analizar facturas.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Análisis de facturas no disponible en modo demo.");
    }
    const scanId = receiptMatch[1] || null;
    const action = receiptMatch[2] || null;

    // GET list or detail
    if (request.method === "GET" && !action) {
      const rl = rateLimit(`me-receipts:${user.id}`, 30, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas consultas. Esperá un minuto.");
      try {
        if (scanId) {
          const detail = await getReceiptScan(env, user.id, scanId);
          if (!detail?.ok) return publicError(404, "No encontramos esa factura.");
          // Drop bulky OCR from default detail unless ?ocr=1
          if (url.searchParams.get("ocr") !== "1" && detail.scan) {
            const { ocr_text: _ocr, ...scanRest } = detail.scan;
            return json({ ok: true, scan: scanRest, lines: detail.lines });
          }
          return json(detail);
        }
        const [list, quota] = await Promise.all([
          listReceiptScans(env, user.id, 10),
          getReceiptQuotaState(env, user.id),
        ]);
        // Hide discarded/failed scans — "Detener y borrar" marks them failed when
        // hard-delete RPC is not available.
        const items = (Array.isArray(list?.items) ? list.items : []).filter(
          (it) => String(it?.status || "") !== "failed",
        );
        return json({
          ok: true,
          items,
          quota: {
            has_access: quota.has_access,
            tier: quota.tier,
            monthly_limit: quota.monthly_limit,
            max_lines: quota.max_lines,
            used: quota.used,
            remaining: quota.remaining,
          },
        });
      } catch (e) {
        console.error("me_receipts_get_failed", e?.message || e);
        return publicError(500, "No se pudieron cargar las facturas.");
      }
    }

    // Delete / discard analysis
    if (request.method === "DELETE" && scanId && !action) {
      const rl = rateLimit(`me-receipt-delete:${user.id}`, 20, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas bajas. Esperá un minuto.");
      try {
        const result = await deleteReceiptScan(env, user.id, scanId);
        if (!result?.ok) return publicError(404, "No encontramos esa factura.");
        return json({ ok: true, id: scanId });
      } catch (e) {
        console.error("me_receipt_delete_failed", e?.message || e);
        return publicError(500, "No se pudo borrar el análisis.");
      }
    }

    // Confirm ambiguous line
    if (request.method === "POST" && scanId && action === "confirm") {
      const rl = rateLimit(`me-receipt-confirm:${user.id}`, 30, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas confirmaciones. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      const lineNo = Number(body?.line_no);
      if (!Number.isFinite(lineNo) || lineNo < 1) {
        return publicError(400, "Indicá line_no.");
      }
      const pick = body?.match || body?.candidate || body;
      if (!pick?.store_id || !pick?.external_id) {
        return publicError(400, "Indicá el producto (store_id + external_id).");
      }
      try {
        const result = await confirmReceiptLine(env, user.id, scanId, lineNo, pick);
        if (!result.ok) return publicError(404, "Línea no encontrada.");
        return json(result);
      } catch (e) {
        console.error("me_receipt_confirm_failed", e?.message || e);
        return publicError(500, "No se pudo confirmar el producto.");
      }
    }

    // Continue matching stream
    if (request.method === "POST" && scanId && action === "match") {
      const rl = rateLimit(`me-receipt-match:${user.id}`, 40, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas actualizaciones. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      const limit = Math.min(Math.max(Number(body?.limit) || RECEIPT_MATCH_BATCH, 1), 3);
      const skip = Array.isArray(body?.skip) ? body.skip.map(Number).filter(Number.isFinite) : [];
      const abandon = Array.isArray(body?.abandon)
        ? body.abandon.map(Number).filter(Number.isFinite)
        : [];

      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      /** @param {Record<string, unknown>} event */
      const send = (event) => writer.write(encoder.encode(`${JSON.stringify(event)}\n`));

      const run = (async () => {
        try {
          await matchReceiptScanProgress(env, user.id, scanId, {
            limit,
            skip,
            abandon,
            send,
            onDebug: async (ev) => {
              await send(ev).catch(() => {});
            },
          });
        } catch (e) {
          console.error("me_receipt_match_failed", e?.message || e);
          await send({
            type: "error",
            error: "No se pudo comparar con el mercado ahora.",
          }).catch(() => {});
        } finally {
          await writer.close().catch(() => {});
        }
      })();
      ctx?.waitUntil?.(run);

      return new Response(readable, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
        },
      });
    }

    // Upload + OCR + parse + first match batch (NDJSON)
    if (request.method === "POST" && !scanId) {
      const rl = rateLimit(`me-receipt-upload:${user.id}`, 8, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas facturas. Esperá un minuto.");

      const turnstileConfigured = Boolean(String(env.TURNSTILE_SITE_KEY || "").trim());
      const turnstileSecret = String(env.TURNSTILE_SECRET_KEY || "").trim();
      if (turnstileConfigured && turnstileSecret) {
        const captchaToken = normalizeTurnstileToken(
          request.headers.get("x-turnstile-token") ||
            url.searchParams.get("captcha") ||
            url.searchParams.get("turnstile"),
        );
        if (!captchaToken) {
          return publicError(400, "Completá la verificación de seguridad e intentá de nuevo.");
        }
        const captcha = await verifyTurnstileToken(env, captchaToken, {
          expectedAction: RECEIPT_TURNSTILE_ACTION,
          remoteip: ip,
        });
        if (!captcha.ok) {
          return publicError(403, "No pasamos la verificación de seguridad. Probá de nuevo.");
        }
      }

      const ctype = (request.headers.get("content-type") || "").toLowerCase();
      let buffer;
      let storeHint = url.searchParams.get("store") || null;
      try {
        if (ctype.includes("multipart/form-data")) {
          const form = await request.formData();
          const file = form.get("image") || form.get("file") || form.get("receipt");
          if (!file || typeof file === "string") {
            return publicError(400, "Adjuntá una imagen de la factura.");
          }
          buffer = await file.arrayBuffer();
          const hint = form.get("store_hint") || form.get("store");
          if (hint && typeof hint === "string") storeHint = hint.slice(0, 80);
          const tok = form.get("captchaToken") || form.get("turnstileToken");
          if (turnstileConfigured && turnstileSecret && tok && typeof tok === "string") {
            // Already verified via header/query when present; form token is backup path.
          }
        } else {
          buffer = await request.arrayBuffer();
        }
      } catch (e) {
        console.error("me_receipt_body_failed", e?.message || e);
        return publicError(400, "No se pudo leer la imagen.");
      }

      if (!buffer || buffer.byteLength === 0) {
        return publicError(400, "No recibimos ninguna imagen.");
      }

      const wantJson =
        (request.headers.get("accept") || "").includes("application/json") &&
        !(request.headers.get("accept") || "").includes("ndjson");

      // JSON clients still wait for OCR (legacy); NDJSON streams status first so
      // the UI does not sit on 0% while Vision runs.
      if (wantJson) {
        let created;
        try {
          created = await createReceiptScanFromImage(env, user.id, buffer, {
            store_hint: storeHint,
          });
        } catch (e) {
          console.error("me_receipt_create_failed", e?.message || e);
          return publicError(500, "No se pudo analizar la factura ahora.");
        }
        if (!created?.ok) {
          return json(
            {
              error: created.message || "No se pudo analizar la factura.",
              code: created.error || undefined,
              quota: created.quota
                ? {
                    has_access: created.quota.has_access,
                    remaining: created.quota.remaining,
                    monthly_limit: created.quota.monthly_limit,
                    used: created.quota.used,
                    tier: created.quota.tier,
                  }
                : undefined,
            },
            created.status || 422,
          );
        }
        return json({
          ok: true,
          id: created.id,
          line_count: created.line_count,
          paid_total_gs: created.paid_total_gs,
          quota: created.quota,
          meta: created.meta,
          lines: created.lines,
        });
      }

      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();
      /** @param {Record<string, unknown>} event */
      const send = (event) => writer.write(encoder.encode(`${JSON.stringify(event)}\n`));

      const run = (async () => {
        /** @type {string|null} */
        let scanId = null;
        try {
          await send({
            type: "status",
            step: "ocr",
            message: "Leyendo la factura (OCR)…",
          });
          // Nudge proxies/browsers to flush the first progress event before OCR waits.
          await writer.write(encoder.encode(`{"type":"status","step":"ocr","message":"Extrayendo texto del ticket…"}\n`));
          let created;
          try {
            created = await Promise.race([
              createReceiptScanFromImage(env, user.id, buffer, {
                store_hint: storeHint,
                onStatus: async (message) => {
                  await send({
                    type: "status",
                    step: "ocr",
                    message: String(message || "Analizando la factura…"),
                  }).catch(() => {});
                },
                onDebug: async (ev) => {
                  await send(ev).catch(() => {});
                },
              }),
              new Promise((_, reject) => {
                setTimeout(() => {
                  const err = new Error("receipt_create_timeout");
                  err.code = "timeout";
                  reject(err);
                }, 120_000);
              }),
            ]);
          } catch (e) {
            console.error("me_receipt_create_failed", e?.message || e);
            await send({
              type: "error",
              error:
                e?.code === "timeout" || e?.message === "receipt_create_timeout"
                  ? "La lectura tardó demasiado. Probá de nuevo con una captura más liviana o una foto más nítida."
                  : "No se pudo analizar la factura ahora.",
              code: e?.code === "timeout" || e?.message === "receipt_create_timeout" ? "timeout" : undefined,
            });
            return;
          }
          if (!created?.ok) {
            await send({
              type: "error",
              error: created.message || "No se pudo analizar la factura.",
              code: created.error || undefined,
              quota: created.quota
                ? {
                    has_access: created.quota.has_access,
                    remaining: created.quota.remaining,
                    monthly_limit: created.quota.monthly_limit,
                    used: created.quota.used,
                    tier: created.quota.tier,
                  }
                : undefined,
            });
            return;
          }
          scanId = created.id;
          await send({
            type: "ocr_done",
            scan_id: created.id,
            line_count: created.line_count,
            paid_total_gs: created.paid_total_gs,
            quota: {
              remaining: created.quota?.remaining,
              monthly_limit: created.quota?.monthly_limit,
              used: created.quota?.used,
            },
            disclaimer: created.meta?.disclaimer,
            parse_source: created.meta?.parse_source || null,
            debug: created.debug || created.meta?.debug_log || null,
          });
          // Do NOT match in this same Worker invocation — OCR + AI already
          // burned most of the CPU/subrequest budget. The client continues via
          // POST /api/me/receipts/:id/match in smaller batches.
          await send({
            type: "done",
            status: "matching",
            scan_id: created.id,
            attempted: 0,
            remaining: created.line_count || 0,
            matched: 0,
            needs_review: 0,
            unmatched: 0,
            paid_total_gs: created.paid_total_gs ?? null,
          });
        } catch (e) {
          console.error("me_receipt_stream_failed", e?.message || e);
          await send({
            type: "error",
            error: scanId
              ? "No se pudo comparar con el mercado ahora."
              : e?.message || "No se pudo analizar la factura ahora.",
            code: e?.code || undefined,
            scan_id: scanId,
          }).catch(() => {});
        } finally {
          await writer.close().catch(() => {});
        }
      })();
      ctx?.waitUntil?.(run);

      return new Response(readable, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Accel-Buffering": "no",
        },
      });
    }

    return publicError(405, "Método no permitido.");
  }

  /**
   * Price alerts subscription status + trial start + global enable.
   * GET  /api/me/alerts
   * POST /api/me/alerts  { action: "start_trial"|"set_enabled", enabled? }
   */
  if (path === "/api/me/alerts") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para gestionar alertas.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Alertas no están disponibles en modo demo.");
    }
    if (!alertsFeatureEnabled(env)) {
      return publicError(503, "Alertas temporalmente deshabilitadas.");
    }

    if (request.method === "GET") {
      const rl = rateLimit(`me-alerts:${user.id}`, 40, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas consultas. Esperá un minuto.");
      try {
        const [subscription, prefs, recent, pushDevices, feedPeek, userPrefs] = await Promise.all([
          getAlertSubscription(env, user.id),
          listProductAlerts(env, user.id),
          listRecentAlerts(env, user.id, 15),
          listPushSubscriptions(env, user.id).catch(() => []),
          listAlertFeed(env, user.id, 1).catch(() => ({ unread: 0 })),
          getUserPrefs(env, user.id).catch(() => ({ welcome_seen_at: null })),
        ]);
        return json({
          ok: true,
          subscription,
          product_prefs: prefs,
          recent,
          // First-login welcome / plans overlay: variant is derived from the real
          // entitlement so the copy never claims a trial the user does not have.
          welcome: {
            variant: welcomePlanVariant(subscription),
            seen_at: userPrefs?.welcome_seen_at || null,
          },
          alerts_unread: Number(feedPeek?.unread) || 0,
          push_device_count: Array.isArray(pushDevices) ? pushDevices.length : 0,
          monthly_price_gs: alertsMonthlyPriceGs(env),
          push_ready: vapidConfigured(env),
          pagopar_ready: pagoparConfigured(env),
          ueno_sipap_alias: uenoSipapAlias(env),
          alerts_demo: alertsDemoEnabled(env),
        });
      } catch (e) {
        console.error("me_alerts_get_failed", e?.message || e);
        return publicError(500, "No se pudo cargar el estado de alertas.");
      }
    }

    if (request.method === "POST") {
      // Bulk set_product from Mi lista multi-select counts as one hit.
      const rl = rateLimit(`me-alerts-post:${user.id}`, 40, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiados cambios. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      const action = String(body?.action || "").trim();
      try {
        if (action === "start_trial") {
          const result = await startAlertTrial(env, user.id);
          if (!result.ok) {
            if (result.error === "trial_used") {
              return publicError(400, "Ya usaste la prueba gratuita. Suscribite para continuar.");
            }
            return publicError(400, "No se pudo iniciar la prueba.");
          }
          return json(result);
        }
        if (action === "set_enabled") {
          const result = await setAlertsEnabled(env, user.id, Boolean(body?.enabled));
          if (!result.ok) return publicError(400, "Activá la prueba o suscripción primero.");
          return json(result);
        }
        if (action === "set_threshold") {
          const pct = Number(body?.pct);
          if (![3, 5, 10, 15].includes(pct)) {
            return publicError(400, "Umbral inválido. Opciones: 3, 5, 10 o 15%.");
          }
          const result = await setAlertThreshold(env, user.id, pct);
          if (!result.ok) {
            if (result.error === "requires_subscription") {
              return publicError(403, "El umbral personalizado está disponible con la suscripción.");
            }
            return publicError(400, "No se pudo guardar el umbral.");
          }
          return json(result);
        }
        if (action === "welcome_seen") {
          const result = await markWelcomeSeen(env, user.id, String(body?.variant || ""));
          return json({ ok: true, welcome: { seen_at: result.welcome_seen_at } });
        }
        if (action === "set_product") {
          const enabled = Boolean(body?.enabled);
          const ids = [];
          const seen = new Set();
          const pushId = (raw) => {
            const id = String(raw || "").trim();
            if (!id || seen.has(id)) return;
            seen.add(id);
            ids.push(id);
          };
          if (Array.isArray(body?.product_ids)) {
            for (const raw of body.product_ids) pushId(raw);
          }
          pushId(body?.product_id);
          if (!ids.length) return publicError(400, "Falta product_id.");
          if (ids.length > 60) return publicError(400, "Máximo 60 productos por pedido.");

          let updated = 0;
          let failed = 0;
          /** @type {string|null} */
          let hardError = null;
          for (const productId of ids) {
            const result = await setProductAlert(env, user.id, productId, enabled);
            if (result?.ok) {
              updated += 1;
              continue;
            }
            if (result?.error === "no_access") {
              return publicError(403, "Necesitás una prueba o suscripción activa.");
            }
            if (result?.error === "not_on_list") {
              failed += 1;
              continue;
            }
            failed += 1;
            hardError = "No se pudo actualizar la alerta.";
          }
          if (ids.length === 1 && updated === 0) {
            return publicError(400, hardError || "El producto no está en Mi lista.");
          }
          return json({ ok: failed === 0, updated, failed, count: ids.length, enabled });
        }

        // --- Demo simulation (ALERTS_DEMO=true only) ---
        if (action.startsWith("demo_")) {
          if (!alertsDemoEnabled(env)) {
            return publicError(403, "Modo demo de alertas deshabilitado.");
          }
          if (action === "demo_trial") {
            const result = await demoSetSubscription(env, user.id, "trial", Number(body?.days) || 30);
            return json(result);
          }
          if (action === "demo_paid") {
            const result = await demoSetSubscription(env, user.id, "active", Number(body?.days) || 30);
            return json(result);
          }
          if (action === "demo_expire") {
            const result = await demoSetSubscription(env, user.id, "expired");
            return json(result);
          }
          if (action === "demo_reset") {
            const result = await demoSetSubscription(env, user.id, "reset");
            return json(result);
          }
          if (action === "demo_notify") {
            const enqueued = await demoEnqueueAlert(env, user.id, {
              productId: body?.product_id ? String(body.product_id) : null,
              direction: body?.direction === "up" ? "up" : "down",
              pct: Number(body?.pct) || 5,
            });
            if (!enqueued?.ok) {
              if (enqueued?.error === "no_access") {
                return publicError(403, "Activá primero la prueba/pago demo.");
              }
              if (enqueued?.error === "empty_list") {
                return publicError(400, "Agregá un producto a Mi lista para simular la alerta.");
              }
              return publicError(400, "No se pudo encolar la alerta demo.");
            }
            const dispatched = await dispatchNotificationOutbox(env, { limit: 20 }).catch((e) => ({
              ok: false,
              error: String(e?.message || e),
            }));
            const recent = await listRecentAlerts(env, user.id, 10);
            return json({
              ok: true,
              enqueued,
              dispatched,
              recent,
              subscription: await getAlertSubscription(env, user.id),
            });
          }
          return publicError(400, "Acción demo inválida.");
        }

        return publicError(400, "Acción inválida.");
      } catch (e) {
        console.error("me_alerts_post_failed", e?.message || e);
        return publicError(500, "No se pudo actualizar alertas.");
      }
    }

    return publicError(405, "Método no permitido.");
  }

  /**
   * Web Push device registration.
   * POST   /api/me/push  { endpoint, keys: { p256dh, auth } }
   * DELETE /api/me/push  { endpoint }
   */
  if (path === "/api/me/push") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para activar notificaciones.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Notificaciones no disponibles en modo demo.");
    }
    if (!alertsFeatureEnabled(env)) {
      return publicError(503, "Alertas temporalmente deshabilitadas.");
    }
    if (!vapidConfigured(env)) {
      return publicError(503, "Push no configurado en el servidor.");
    }

    if (request.method === "POST") {
      const rl = rateLimit(`me-push-reg:${user.id}`, 20, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiados registros. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      try {
        const sub = await getAlertSubscription(env, user.id);
        if (!sub.has_access) {
          return publicError(403, "Activá la prueba gratuita o suscribite para recibir alertas.");
        }
        const result = await registerPushSubscription(env, user.id, {
          endpoint: body?.endpoint,
          keys: body?.keys || {},
          userAgent: request.headers.get("user-agent"),
        });
        if (!result?.ok) return publicError(400, "Suscripción push inválida.");
        return json(result);
      } catch (e) {
        console.error("me_push_reg_failed", e?.message || e);
        return publicError(
          500,
          `No se pudo registrar el dispositivo (${String(e?.message || e).slice(0, 120)}).`,
        );
      }
    }

    if (request.method === "DELETE") {
      const rl = rateLimit(`me-push-del:${user.id}`, 30, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiados cambios. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      try {
        const result = await unregisterPushSubscription(env, user.id, body?.endpoint);
        return json(result || { ok: true });
      } catch (e) {
        console.error("me_push_del_failed", e?.message || e);
        return publicError(500, "No se pudo desactivar el dispositivo.");
      }
    }

    return publicError(405, "Método no permitido.");
  }

  /**
   * Notification history for the Alertas tab.
   * GET    /api/me/alerts/feed        → { items, unread, seen_at }
   * POST   /api/me/alerts/feed        { action: "seen" } → marks everything read
   * DELETE /api/me/alerts/feed        { id } → removes one alert (swipe-to-delete)
   */
  if (path === "/api/me/alerts/feed") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para ver tus alertas.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Alertas no están disponibles en modo demo.");
    }
    if (!alertsFeatureEnabled(env)) {
      return publicError(503, "Alertas temporalmente deshabilitadas.");
    }

    if (request.method === "GET") {
      const rl = rateLimit(`me-alerts-feed:${user.id}`, 40, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiadas consultas. Esperá un minuto.");
      try {
        const feed = await listAlertFeed(env, user.id, 30);
        return json(feed);
      } catch (e) {
        console.error("me_alerts_feed_failed", e?.message || e);
        return publicError(500, "No se pudieron cargar las notificaciones.");
      }
    }

    if (request.method === "POST") {
      const rl = rateLimit(`me-alerts-seen:${user.id}`, 20, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiados cambios. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      if (String(body?.action || "") !== "seen") {
        return publicError(400, "Acción desconocida.");
      }
      try {
        const result = await markAlertsSeen(env, user.id);
        return json(result || { ok: true });
      } catch (e) {
        console.error("me_alerts_seen_failed", e?.message || e);
        return publicError(500, "No se pudo actualizar el estado.");
      }
    }

    if (request.method === "DELETE") {
      const rl = rateLimit(`me-alerts-del:${user.id}`, 60, 60_000);
      if (!rl.allowed) return publicError(429, "Demasiados cambios. Esperá un minuto.");
      let body = {};
      try {
        body = await request.json();
      } catch {
        return publicError(400, "JSON inválido.");
      }
      const id = Number(body?.id);
      if (!Number.isSafeInteger(id) || id <= 0) return publicError(400, "Falta id.");
      try {
        const result = await deleteAlertForUser(env, user.id, id);
        if (!result.ok) return publicError(404, "La alerta ya no existe.");
        return json(result);
      } catch (e) {
        console.error("me_alerts_delete_failed", e?.message || e);
        return publicError(500, "No se pudo eliminar la alerta.");
      }
    }

    return publicError(405, "Método no permitido.");
  }

  /**
   * Start PagoPar monthly checkout (no card during trial; used after expiry).
   * POST /api/me/alerts/checkout
   */
  if (path === "/api/me/alerts/checkout" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión para suscribirte.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Suscripciones no disponibles en modo demo.");
    }
    if (!alertsFeatureEnabled(env)) {
      return publicError(503, "Alertas temporalmente deshabilitadas.");
    }
    const rl = rateLimit(`me-alerts-checkout:${user.id}`, 8, 60_000);
    if (!rl.allowed) return publicError(429, "Demasiados intentos. Esperá un minuto.");
    try {
      const result = await startPagoparCheckout(env, {
        userId: user.id,
        email: user.email || null,
        name: user.email || "Suscriptor CanastaPY",
        returnUrl: "https://canastapy.com/?view=mylist&alerts=paid",
      });
      if (!result.ok) {
        if (result.error === "pagopar_not_configured") {
          return publicError(503, "Pagos no configurados todavía.");
        }
        return publicError(502, "No se pudo iniciar el pago con PagoPar.");
      }
      return json(result);
    } catch (e) {
      console.error("me_alerts_checkout_failed", e?.message || e);
      return publicError(500, "Error al iniciar el checkout.");
    }
  }

  /**
   * Client asks Worker to verify a PagoPar hash after return URL.
   * POST /api/me/alerts/verify-payment { hash, pedido_comercio? }
   */
  if (path === "/api/me/alerts/verify-payment" && request.method === "POST") {
    const user = await requireAuthUser(request, env);
    if (!user) return publicError(401, "Iniciá sesión.");
    if (!useDb || demoMode(env)) {
      return publicError(503, "Suscripciones no disponibles en modo demo.");
    }
    const rl = rateLimit(`me-alerts-verify:${user.id}`, 12, 60_000);
    if (!rl.allowed) return publicError(429, "Demasiadas verificaciones.");
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    const hash = String(body?.hash || "").trim();
    if (!hash) return publicError(400, "Falta hash de pago.");
    try {
      const result = await verifyAndApplyPagoparHash(env, {
        hash,
        userId: user.id,
        pedidoComercio: body?.pedido_comercio != null ? Number(body.pedido_comercio) : null,
      });
      return json(result);
    } catch (e) {
      console.error("me_alerts_verify_failed", e?.message || e);
      return publicError(500, "No se pudo verificar el pago.");
    }
  }

  /**
   * PagoPar server-to-server / redirect callback (idempotent).
   * Prefer verifying with PagoPar API using hash — never trust client alone.
   * POST /api/pagopar/webhook
   * POST /api/pagopar/callback
   */
  if (
    (path === "/api/pagopar/webhook" || path === "/api/pagopar/callback") &&
    request.method === "POST"
  ) {
    const rl = rateLimit(`pagopar-cb:${clientIp(request)}`, 60, 60_000);
    if (!rl.allowed) return publicError(429, "Too many requests");
    if (!useDb || demoMode(env)) return publicError(503, "Unavailable");
    if (!alertsFeatureEnabled(env)) return publicError(503, "Unavailable");

    let body = {};
    try {
      const ct = request.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        body = await request.json();
      } else {
        const text = await request.text();
        try {
          body = JSON.parse(text);
        } catch {
          body = Object.fromEntries(new URLSearchParams(text));
        }
      }
    } catch {
      body = {};
    }

    const hash = String(
      body.hash_pedido || body.hash || body.resultado?.hash_pedido || url.searchParams.get("hash") || "",
    ).trim();
    const pedidoRaw =
      body.id_pedido_comercio ??
      body.pedido_comercio ??
      body.numero_pedido ??
      url.searchParams.get("id_pedido_comercio");
    const pedido = pedidoRaw != null && String(pedidoRaw).trim() !== ""
      ? Number(pedidoRaw)
      : null;

    try {
      if (hash && pagoparConfigured(env)) {
        const verified = await verifyAndApplyPagoparHash(env, {
          hash,
          userId: null,
          pedidoComercio: Number.isFinite(pedido) ? pedido : null,
        });
        return json({ ok: true, verified: true, pagado: Boolean(verified.pagado) });
      }

      // Fallback: accept explicit pagado flag only when hash missing but pedido known
      // (still idempotent). Prefer configuring PagoPar keys.
      if (pedido != null && Number.isFinite(pedido)) {
        const pagado = ["1", "true", "si", "sí", true, 1].includes(
          body.pagado ?? body.pago ?? body.estado,
        );
        const applied = await applyPagoparPayment(env, {
          userId: null,
          pedidoComercio: pedido,
          hash: hash || null,
          pagado,
          payload: body,
          idempotencyKey: `cb:${pedido}:${hash || "nohash"}:${pagado ? 1 : 0}`,
        });
        return json({ ok: true, verified: false, applied });
      }
      return publicError(400, "Falta hash_pedido o id_pedido_comercio.");
    } catch (e) {
      console.error("pagopar_callback_failed", e?.message || e);
      return publicError(500, "Callback error");
    }
  }

  /**
   * Daily price trends for the Mercado tab: market conglomerate
   * (canasta + productos en listas de usuarios). Shared KV cache (~10 min).
   * Pass fresh=1 to bypass KV, soft-refresh stale products (cheapest store),
   * and resnapshot today's prices from live comparison.
   *
   * Reading is public; fresh=1 (manual market refresh) is admin-only — JWT +
   * hard admin email, same gate as /api/admin/*. Scheduled crons bypass this
   * path entirely (they run in scheduled() with CRON_SECRET).
   */
  if (path === "/api/trends" && request.method === "GET") {
    // Min 1 so Mercado can show a 1D day-over-day window (needs ≥2 snapshots).
    const days = Math.min(Math.max(Number(url.searchParams.get("days") || 30) || 30, 1), 365);
    const fresh = url.searchParams.get("fresh") === "1";

    if (fresh) {
      const adminUser = await requireAuthUser(request, env);
      if (!adminUser) return publicError(401, "Iniciá sesión.");
      if (!isAdminUser(adminUser, env)) return publicError(403, "No autorizado.");
      const freshRl = rateLimit(`admin-trends-fresh:${adminUser.id}`, 10, 60_000);
      if (!freshRl.allowed) {
        return publicError(429, "Demasiadas actualizaciones. Esperá un minuto.");
      }
    }

    if (!useDb || demoMode(env)) {
      return json({ source: "demo", days, rows: [], note: "Sin datos en modo demo." });
    }

    /** @type {Record<string, unknown>|null} */
    let refresh = null;
    if (fresh) {
      await invalidateTrendsCache(env).catch(() => {});
      // Soft-refresh oldest-stale market products (cheapest-same-name), then
      // snapshot. Partial progress is returned so the UI can say "pendientes".
      try {
        refresh = await refreshStaleMarketProducts(env, {
          limit: MARKET_REFRESH_BATCH,
        });
      } catch (e) {
        console.error("trends_fresh_refresh", e?.message || e);
        refresh = { error: String(e?.message || e).slice(0, 120) };
      }
      try {
        await snapshotDaily(env);
      } catch (e) {
        console.error("trends_fresh_snapshot", e?.message || e);
      }
    } else {
      // trends-v7: compact per-product series (not flat day×product rows).
      const cached = await cacheGet(env, "trends-v7", { days: String(days) });
      if (cached?.rows) {
        return json(
          { source: "db", days, rows: cached.rows, cached: true },
          200,
          { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" },
        );
      }
    }

    try {
      let flat = [];
      try {
        flat = (await rpc(env, "get_market_trends", { p_days: days })) || [];
      } catch {
        // Fallback until migration 20260724_user_lists is applied.
        flat = (await rpc(env, "get_canasta_trends", { p_days: days })) || [];
      }
      const rows = compactTrendRows(flat);
      await cachePut(env, "trends-v7", { days: String(days) }, { rows }, 10 * 60);
      return json(
        { source: "db", days, rows, cached: false, fresh, refresh },
        200,
        fresh
          ? { "Cache-Control": "no-store" }
          : { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" },
      );
    } catch (e) {
      console.error("trends_failed", e?.message || e);
      return json(
        {
          source: "db",
          days,
          rows: [],
          note: "No se pudieron cargar las tendencias.",
          refresh,
        },
        200,
        { "Cache-Control": "no-store" },
      );
    }
  }

  /**
   * Star rating on a comparison (1–5) — training signal for match quality.
   */
  if (path === "/api/feedback" && request.method === "POST") {
    const fbRl = rateLimit(`feedback:${ip}`, 20, 60_000);
    if (!fbRl.allowed) {
      return publicError(429, "Demasiadas calificaciones. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    try {
      const result = await saveMatchFeedback(env, body);
      if (!result.ok) return publicError(400, result.error || "No se pudo guardar.");
      return json(result);
    } catch (e) {
      console.error("feedback_failed", e?.message || e);
      return publicError(500, "No se pudo guardar la calificación.");
    }
  }

  /**
   * Thumbs up/down on compare quality. Down → bad_comparisons + support email + share link.
   * Tight limits: downs send mail, so spam would fill the inbox fast.
   */
  if (path === "/api/compare-feedback" && request.method === "POST") {
    const cfRl = rateLimit(`compare-feedback:${ip}`, 5, 60_000);
    if (!cfRl.allowed) {
      return publicError(429, "Demasiados votos. Esperá un minuto.");
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }
    const vote = String(body.vote || "").trim().toLowerCase();
    if (vote === "down") {
      // Extra cap for email-sending reports (3 per 10 minutes per IP).
      const downRl = rateLimit(`compare-feedback-down:${ip}`, 3, 10 * 60_000);
      if (!downRl.allowed) {
        return publicError(
          429,
          "Demasiados reportes de mala comparación. Probá de nuevo en unos minutos.",
        );
      }
    }
    try {
      const result = await saveCompareFeedback(env, body, {
        origin: new URL(request.url).origin,
        ip,
        userAgent: request.headers.get("user-agent") || "",
        country: request.headers.get("cf-ipcountry") || "",
        cfRay: request.headers.get("cf-ray") || "",
      });
      if (!result.ok) return publicError(400, result.error || "No se pudo guardar.");
      return json(result);
    } catch (e) {
      console.error("compare_feedback_failed", e?.message || e);
      return publicError(500, "No se pudo guardar el voto.");
    }
  }

  if (path === "/api/support" && request.method === "POST") {
    let body = {};
    try {
      body = await request.json();
    } catch {
      return publicError(400, "JSON inválido.");
    }

    // Cheap field checks first (no siteverify / no support quota).
    const supportName = String(body.name == null ? "" : body.name).trim();
    if (!supportName) {
      return publicError(400, "El nombre es obligatorio.");
    }
    const supportEmail = normalizeSupportEmail(body.reply || body.email);
    if (!supportEmail) {
      return publicError(400, "El correo es obligatorio.");
    }
    if (!isValidSupportEmail(supportEmail)) {
      return publicError(400, "Ingresá un correo válido.");
    }
    const subject = String(body.subject == null ? "" : body.subject).trim();
    const message = String(body.message == null ? "" : body.message).trim();
    if (!subject) {
      return publicError(400, "El asunto es obligatorio.");
    }
    if (!message) {
      return publicError(400, "El mensaje es obligatorio.");
    }

    // Turnstile before support quota so failed bots do not burn 3/60 slots.
    // Global IP rate limit above still bounds siteverify abuse.
    const turnstileConfigured = Boolean(String(env.TURNSTILE_SITE_KEY || "").trim());
    const turnstileSecret = String(env.TURNSTILE_SECRET_KEY || "").trim();
    if (turnstileConfigured && turnstileSecret) {
      const captchaToken = normalizeTurnstileToken(
        body.captchaToken || body.turnstileToken || body["cf-turnstile-response"],
      );
      if (!captchaToken) {
        return publicError(400, "Completá la verificación de seguridad.");
      }
      const captcha = await verifyTurnstileToken(env, captchaToken, {
        expectedAction: SUPPORT_TURNSTILE_ACTION,
        remoteip: ip,
      });
      if (!captcha.ok) {
        return publicError(
          captcha.status || 403,
          captcha.error || "Verificación de seguridad fallida.",
        );
      }
    } else if (turnstileConfigured && !turnstileSecret) {
      // Sitekey is public; secret must be the same widget key used in Supabase Auth.
      console.error("support_turnstile_secret_missing");
    }

    // 3 consecutive messages, then 1-minute cooldown (per IP and per email).
    const supportIpRl = rateLimit(`support:ip:${ip}`, 3, 60_000);
    if (!supportIpRl.allowed) {
      return publicError(
        429,
        "Alcanzaste el límite de mensajes. Esperá 1 minuto antes de enviar otro.",
      );
    }
    const supportEmailRl = rateLimit(`support:email:${supportEmail}`, 3, 60_000);
    if (!supportEmailRl.allowed) {
      return publicError(
        429,
        "Alcanzaste el límite de mensajes. Esperá 1 minuto antes de enviar otro.",
      );
    }

    try {
      const result = await sendSupportEmail(env, body, {
        requireEmail: true,
        meta: {
          ip,
          userAgent: request.headers.get("user-agent") || "",
          country: request.headers.get("cf-ipcountry") || "",
          cfRay: request.headers.get("cf-ray") || "",
        },
      });
      if (!result.ok) {
        return publicError(result.status || 500, result.error || "No se pudo enviar.");
      }
      return json({ success: true, id: result.id });
    } catch (e) {
      console.error("support_failed", e?.message || e);
      return publicError(500, "No se pudo enviar el mensaje.");
    }
  }

  if (path === "/internal/feedback/export" && request.method === "GET") {
    if (!(await authorizeCronSecret(request, env))) {
      return publicError(401, "No autorizado.");
    }
    const maxRating = url.searchParams.get("max_rating");
    const detail = await exportMatchFeedback(env, {
      maxRating: maxRating != null ? Number(maxRating) : null,
      limit: Number(url.searchParams.get("limit") || 400) || 400,
    });
    return json(detail);
  }

  /**
   * Mark a thumbs-down comparison as fixed: resolve DB row + expire `/c/:id` snapshot.
   * Auth: X-Cron-Secret. Query: ?id=<uuid> or ?share_id=<shortId>
   */
  if (
    (path === "/internal/resolve-bad-comparison" ||
      path === "/internal/bad-comparison/resolve") &&
    request.method === "POST"
  ) {
    if (!(await authorizeCronSecret(request, env))) {
      return publicError(401, "No autorizado.");
    }
    let body = {};
    try {
      const ct = request.headers.get("Content-Type") || "";
      if (ct.includes("application/json")) body = await request.json();
    } catch {
      body = {};
    }
    const id =
      body.id ||
      url.searchParams.get("id") ||
      null;
    const share_id =
      body.share_id ||
      url.searchParams.get("share_id") ||
      null;
    try {
      const result = await resolveBadComparison(env, { id, share_id });
      if (!result.ok) {
        return publicError(400, result.error || "No se pudo resolver.");
      }
      return json(result);
    } catch (e) {
      console.error("resolve_bad_comparison_failed", e?.message || e);
      return publicError(500, "No se pudo resolver la comparación.");
    }
  }

  if (path === "/internal/ingest" && request.method === "POST") {
    if (!(await authorizeCronSecret(request, env))) {
      return publicError(401, "No autorizado.");
    }

    const ingestRl = rateLimit(`ingest:${ip}`, 40, 60_000);
    if (!ingestRl.allowed) return publicError(429, "Rate limit.");

    if (!supabaseConfig(env, { service: false })) {
      return json({
        ok: true,
        skipped: true,
        reason: "supabase_not_configured",
        demo_products: DEMO_PRODUCTS.length,
      });
    }

    // Prefer sync chunked ingest (?slug=... or ?max=2) so HTTP finishes in time.
    // Full catalog runs on cron (scheduled). Avoid waitUntil for long jobs — it gets cancelled ~30s.
    const url = new URL(request.url);
    const slug = (url.searchParams.get("slug") || "").slice(0, 120);
    const max = Number(url.searchParams.get("max") || 0) || 0;

    try {
      if (demoMode(env)) {
        const detail = await ingestDemoCatalog(env);
        return json({ ok: true, detail });
      }
      const detail = await ingestLiveConnectors(env, {
        slug: slug || undefined,
        max: slug ? undefined : max > 0 ? max : 2,
      });
      // Keep Estadística in sync with live matches after ingest (one RPC).
      const snapshot = await snapshotDaily(env);
      await invalidateTrendsCache(env);
      return json({ ok: true, detail, snapshot });
    } catch (e) {
      console.error("ingest_failed", e?.message || e);
      return json(
        {
          error: "Ingesta falló.",
          detail: String(e?.message || e).slice(0, 200),
        },
        500,
      );
    }
  }

  return publicError(404, "No encontrado.");
}

/**
 * Inject a small boot payload so the SPA can open `/c/:id` without an extra round-trip.
 * When `cached` + `snapshot` are present, the client can render without re-scraping.
 * @param {string} html
 * @param {{ id: string, q: string|null, compare: string, cached?: boolean, expired?: boolean, snapshot?: object|null, expires_at?: string|null }} boot
 */
function injectShareBoot(html, boot) {
  const payload = JSON.stringify({
    id: boot.id,
    q: boot.q || null,
    compare: boot.compare,
    cached: Boolean(boot.cached),
    expired: Boolean(boot.expired),
    expires_at: boot.expires_at || null,
    snapshot: boot.snapshot || null,
  }).replace(/</g, "\\u003c");
  const tag = `<script>window.__CANASTA_SHARE__=${payload};</script>`;
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `    ${tag}\n  </head>`);
  }
  return `${tag}${html}`;
}

/**
 * Serve SPA index HTML for a short share path with OG + boot params.
 * @param {Request} request
 * @param {{ ASSETS?: { fetch: (req: Request) => Promise<Response> }, SEARCH_CACHE?: KVNamespace }} env
 * @param {string} id
 */
async function handleShortSharePage(request, env, id) {
  const hit = await getShareLink(env, id);
  if (!hit) return publicError(404, "Enlace no encontrado o expirado.");

  const shortUrl = sharePublicUrl(hit.id, "https://canastapy.com");
  const longUrl = new URL("https://canastapy.com/");
  if (hit.q) longUrl.searchParams.set("q", hit.q);
  longUrl.searchParams.set("compare", hit.compare);

  /** @type {string} */
  let html;
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
  });
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);

  // Prefer embedded HTML — a leftover ASSETS binding can serve stale UI after
  // [assets] was disabled in wrangler.toml (deploys only update the Worker bundle).
  const embeddedIndex = getEmbeddedAsset("/");
  if (embeddedIndex) {
    html = new TextDecoder().decode(embeddedIndex.bytes);
  } else if (env.ASSETS) {
    const indexReq = new Request(new URL("/", request.url), {
      method: "GET",
      headers: request.headers,
    });
    const res = await env.ASSETS.fetch(indexReq);
    if (!res.ok) return publicError(404, "No encontrado.");
    html = await res.text();
  } else {
    return publicError(404, "No encontrado.");
  }

  try {
    let meta = await resolveCompareOg(env, {
      compare: hit.compare,
      q: hit.q || "",
      requestUrl: longUrl.toString(),
    });
    const fromShare = extractShareOgFields(hit.compare, {
      title: hit.title,
      image: hit.image,
      snapshot: hit.snapshot,
    });
    if (fromShare.title) {
      meta = {
        ...meta,
        title: fromShare.title,
        description: `Compará precios de ${fromShare.title} en supermercados online de Paraguay con CanastaPY.`,
        imageAlt: fromShare.title,
      };
    }
    if (fromShare.image) {
      meta = { ...meta, image: fromShare.image };
    }
    meta = {
      ...meta,
      url: shortUrl,
      title: meta.title || DEFAULT_OG_TITLE,
      description: meta.description || DEFAULT_OG_DESCRIPTION,
      image: absoluteOgImage(meta.image) || DEFAULT_OG_IMAGE,
    };
    html = injectOgMeta(html, meta);
    // Backfill remember cache when share/snapshot had the product image.
    if (fromShare.title && fromShare.image) {
      try {
        await rememberCompareOg(env, {
          key: hit.compare,
          title: fromShare.title,
          image: fromShare.image,
        });
      } catch {
        /* non-fatal */
      }
    }
  } catch (e) {
    console.error("og_inject_share_failed", e?.message || e);
  }

  html = injectShareBoot(html, {
    id: hit.id,
    q: hit.q,
    compare: hit.compare,
    cached: hit.cached,
    expired: hit.expired,
    expires_at: hit.expires_at,
    snapshot: hit.snapshot,
  });
  return new Response(html, { status: 200, headers });
}

/**
 * Serve UI from the embedded bundle (updated on every wrangler deploy).
 * Fall back to Workers Assets only when a path is missing from the embed.
 * (A leftover ASSETS binding previously shadowed fresh embeds with stale files.)
 * When `?compare=` is present, inject product Open Graph tags for link previews.
 * Short paths `/c/:id` serve the SPA with OG + boot payload.
 * @param {Request} request
 * @param {{ ASSETS?: { fetch: (req: Request) => Promise<Response> }, SEARCH_CACHE?: KVNamespace }} env
 */
async function handleAsset(request, env) {
  const url = new URL(request.url);
  const pathname = url.pathname;

  const sharePath = pathname.match(/^\/c\/([a-z0-9]{4,16})$/i);
  if (sharePath && request.method === "GET") {
    return handleShortSharePage(request, env, sharePath[1]);
  }

  const isHtml = pathname === "/" || pathname.endsWith(".html");
  const compare = String(url.searchParams.get("compare") || "").trim();
  const wantsOg = isHtml && Boolean(compare) && (pathname === "/" || pathname === "/index.html");

  /**
   * @param {string} html
   * @param {Headers} headers
   * @param {number} status
   */
  async function maybeInjectOg(html, headers, status) {
    if (!wantsOg) {
      return new Response(html, { status, headers });
    }
    try {
      const meta = await resolveCompareOg(env, {
        compare,
        q: url.searchParams.get("q") || "",
        requestUrl: request.url,
      });
      html = injectOgMeta(html, meta);
    } catch (e) {
      console.error("og_inject_failed", e?.message || e);
    }
    return new Response(html, { status, headers });
  }

  const embedded = getEmbeddedAsset(pathname);
  if (embedded) {
    const headers = new Headers({
      "Content-Type": embedded.type,
      "Cache-Control": assetCacheControl(pathname, request.url),
    });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);

    if (!wantsOg) {
      return new Response(embedded.bytes, { status: 200, headers });
    }

    const html = new TextDecoder().decode(embedded.bytes);
    return maybeInjectOg(html, headers, 200);
  }

  if (env.ASSETS) {
    const res = await env.ASSETS.fetch(request);
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    headers.set("Cache-Control", assetCacheControl(pathname, request.url));
    if (!wantsOg) {
      return new Response(res.body, { status: res.status, headers });
    }
    const html = await res.text();
    return maybeInjectOg(html, headers, res.status);
  }

  return publicError(404, "No encontrado.");
}

/** Canonical public host (www preferred). */
const CANONICAL_HOST = "www.canastapy.com";

/**
 * Force HTTPS + canonical www host for browser traffic on production domains.
 * Cron/internal callers on other hosts are left alone.
 * @param {Request} request
 * @returns {Response | null}
 */
function maybeCanonicalRedirect(request) {
  const url = new URL(request.url);
  // Never 301 API/internal calls — clients turn redirected POSTs into GETs.
  // SPA/browser paths still get www + https canonicalization below.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/internal/")) {
    return null;
  }
  const host = (url.hostname || "").toLowerCase();
  if (host !== "canastapy.com" && host !== "www.canastapy.com") return null;

  const xfProto = (request.headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  const proto = xfProto || url.protocol.replace(":", "");
  const needsHttps = proto === "http";
  const needsWww = host === "canastapy.com";
  if (!needsHttps && !needsWww) return null;

  url.protocol = "https:";
  url.hostname = CANONICAL_HOST;
  return Response.redirect(url.toString(), 301);
}

export default {
  /**
   * @param {Request} request
   * @param {Record<string, string> & { ASSETS: any }} env
   * @param {ExecutionContext} ctx
   */
  async fetch(request, env, ctx) {
    const redirect = maybeCanonicalRedirect(request);
    if (redirect) return redirect;

    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/internal/")) {
        const res = await handleApi(request, env, ctx);
        return withCors(request, env, res);
      }
      return handleAsset(request, env);
    } catch (err) {
      console.error("unhandled", err?.message || err);
      return withCors(request, env, publicError(500, "Error interno."));
    }
  },

  /**
   * Cron trigger — requires CRON_SECRET + service role when writing to DB.
   * @param {ScheduledController} controller
   * @param {Record<string, string>} env
   * @param {ExecutionContext} ctx
   */
  async scheduled(controller, env, ctx) {
    // Snapshot-only tick (daily 06:00 UTC) keeps Mercado history even when the
    // heavy morning ingest times out before its post-scan invalidate.
    // Weekly trigger refreshes list-backed (user Mi lista) products.
    // Daily 09:00 UTC (06:00 Asunción) runs the batched live scan.
    // Every 2h: verify freshness and scrape only stale leftovers (until done for the day).
    // Dedicated alerts tick (every 15 min): flush the notification outbox so
    // queued price alerts feel near real-time instead of waiting for a scrape
    // cron. Cheap — only push dispatch + a couple of RPCs, no scraping.
    if (controller?.cron === ALERTS_DISPATCH_CRON) {
      ctx.waitUntil(
        (async () => {
          await expireAlertSubscriptions(env).catch(() => {});
          await dispatchNotificationOutbox(env, { limit: 60 }).catch((e) =>
            console.error("cron_outbox_alerts", e?.message || e),
          );
          // Admin "Segundo plano" market refresh: no-op unless the KV flag is
          // set; otherwise scrapes one small chunk per tick until done.
          if (supabaseConfig(env, { service: false }) && !demoMode(env)) {
            await tickMarketBgRun(env).catch((e) =>
              console.error("cron_market_bg", e?.message || e),
            );
          }
        })().catch((e) => console.error("cron_alerts_dispatch", e?.message || e)),
      );
      return;
    }
    if (controller?.cron === SNAPSHOT_CRON) {
      ctx.waitUntil(
        (async () => {
          await snapshotDaily(env);
          await invalidateTrendsCache(env);
          await expireAlertSubscriptions(env).catch((e) =>
            console.error("cron_expire_alerts", e?.message || e),
          );
          await dispatchNotificationOutbox(env, { limit: 60 }).catch((e) =>
            console.error("cron_outbox_snapshot", e?.message || e),
          );
          await purgeOldAlertRows(env).catch((e) =>
            console.error("cron_purge_alerts", e?.message || e),
          );
        })().catch((e) => console.error("cron_snapshot", e?.message || e)),
      );
      return;
    }
    if (controller?.cron === LIST_REFRESH_CRON) {
      ctx.waitUntil(
        (async () => {
          if (!supabaseConfig(env, { service: false })) return;
          if (!env.CRON_SECRET || demoMode(env)) return;
          await refreshListBackedProducts(env);
          try {
            await snapshotDaily(env);
            await invalidateTrendsCache(env);
          } catch (e) {
            console.error("list_backed_snapshot", e?.message || e);
          }
          await dispatchNotificationOutbox(env, { limit: 60 }).catch((e) =>
            console.error("cron_outbox_list", e?.message || e),
          );
        })().catch((e) => console.error("cron_list_refresh", e?.message || e)),
      );
      return;
    }
    if (controller?.cron === VERIFY_RETRY_CRON) {
      ctx.waitUntil(
        (async () => {
          await runScheduledVerifyRetry(env);
          await expireAlertSubscriptions(env).catch(() => {});
          await dispatchNotificationOutbox(env, { limit: 40 }).catch((e) =>
            console.error("cron_outbox_verify", e?.message || e),
          );
        })().catch((e) =>
          console.error("cron_verify_retry", e?.message || e),
        ),
      );
      return;
    }
    // Daily morning scan (0 9 * * *) — larger batch, oldest-first.
    ctx.waitUntil(
      (async () => {
        await runScheduledScan(env);
        await dispatchNotificationOutbox(env, { limit: 60 }).catch((e) =>
          console.error("cron_outbox_scan", e?.message || e),
        );
      })().catch((e) => console.error("cron_ingest", e?.message || e)),
    );
  },
};

const CRON_CURSOR_KEY = "cron:ingest:cursor";
const CRON_SKIP_SLUGS_KEY = "cron:ingest:skip-slugs";
/** KV: Asunción YYYY-MM-DD when all canasta prices are fresh for that day. */
const PRICES_FRESH_FOR_DATE_KEY = "cron:prices_fresh_for_date";
// Keep in sync with wrangler.toml [triggers].crons — snapshot-only drops trends KV.
const SNAPSHOT_CRON = "0 6 * * *";
/** Monday 07:00 UTC — refresh prices for products on user lists. */
const LIST_REFRESH_CRON = "0 7 * * 1";
/** Every 2 hours — verify + scrape only stale leftovers. */
const VERIFY_RETRY_CRON = "0 */2 * * *";
/** Every 15 min — dedicated push-alert dispatch (near real-time delivery). */
const ALERTS_DISPATCH_CRON = "*/15 * * * *";

/**
 * Record today's cheapest-per-store snapshot. Idempotent upsert, so it is safe
 * to call every tick and from the dedicated daily trigger.
 * @param {Record<string, any>} env
 */
async function snapshotDaily(env) {
  if (!supabaseConfig(env, { service: false })) return null;
  if (!env.CRON_SECRET) return null;
  try {
    const res = await rpc(env, "snapshot_daily_prices", { p_secret: env.CRON_SECRET });
    console.log(`cron_snapshot rows=${res?.rows ?? "?"} day=${res?.day ?? "?"}`);
    return res;
  } catch (e) {
    console.error("cron_snapshot", e?.message || e);
    return { error: String(e?.message || e).slice(0, 200) };
  }
}

/**
 * Persist "all prices fresh for Asunción day" so 2h verify ticks no-op until tomorrow.
 * @param {Record<string, any>} env
 * @param {string} day YYYY-MM-DD
 * @param {number} [nowMs]
 */
async function markPricesFreshForDay(env, day, nowMs = Date.now()) {
  const kv = env.SEARCH_CACHE;
  if (!kv?.put) return;
  const dayEnd = asuncionDayStartMs(nowMs) + 24 * 3600 * 1000;
  const ttlSec = Math.max(3600, Math.ceil((dayEnd - nowMs) / 1000) + 3600);
  await kv
    .put(PRICES_FRESH_FOR_DATE_KEY, day, { expirationTtl: ttlSec })
    .catch(() => {});
}

/**
 * @param {Record<string, any>} env
 * @returns {Promise<Set<string>>}
 */
async function loadCronSkipSlugs(env) {
  const kv = env.SEARCH_CACHE;
  if (!kv?.get) return new Set();
  try {
    const raw = await kv.get(CRON_SKIP_SLUGS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) return new Set(parsed.map(String));
  } catch {
    /* ignore */
  }
  return new Set();
}

/**
 * @param {Record<string, any>} env
 * @param {Set<string>} skip
 */
async function saveCronSkipSlugs(env, skip) {
  const kv = env.SEARCH_CACHE;
  if (!kv?.put) return;
  await kv
    .put(CRON_SKIP_SLUGS_KEY, JSON.stringify([...skip].slice(0, 80)), {
      expirationTtl: 6 * 3600,
    })
    .catch(() => {});
}

/**
 * Every 2h: verify canasta freshness for the Asunción day; scrape only stale
 * leftovers (small batch). When none remain, set a KV day-flag and skip further
 * verify ticks until the next calendar day.
 * @param {Record<string, any>} env
 */
async function runScheduledVerifyRetry(env) {
  if (!supabaseConfig(env, { service: false })) return;
  if (!env.CRON_SECRET) return;
  if (demoMode(env)) return;

  const nowMs = Date.now();
  const today = asuncionDateString(nowMs);
  const kv = env.SEARCH_CACHE;

  if (kv?.get) {
    const flagged = await kv.get(PRICES_FRESH_FOR_DATE_KEY).catch(() => null);
    if (flagged === today) {
      console.log(`cron_verify skip already_fresh day=${today}`);
      return;
    }
  }

  const freshAfter = asuncionDayStartMs(nowMs);
  let stale = [];
  try {
    stale = await staleCanastaSlugs(env, { freshAfterMs: freshAfter });
  } catch (e) {
    console.error("cron_verify_stale_query", e?.message || e);
    return;
  }

  if (!stale.length) {
    await markPricesFreshForDay(env, today, nowMs);
    console.log(`cron_verify done day=${today} stale=0`);
    return;
  }

  const batch = Math.min(
    Math.max(Number(env.CRON_RETRY_BATCH_SIZE) || 6, 1),
    20,
  );
  const skip = await loadCronSkipSlugs(env);
  const candidates = stale.filter((s) => !skip.has(s));
  const pool = candidates.length ? candidates : stale;
  const slugs = pool.slice(0, batch);

  let detail = null;
  try {
    detail = await ingestLiveConnectors(env, { slugs });
    const ok = new Set(
      Array.isArray(detail?.ok_slugs) ? detail.ok_slugs.map(String) : [],
    );
    for (const s of slugs) {
      if (ok.has(s)) skip.delete(s);
      else skip.add(s);
    }
    await saveCronSkipSlugs(env, skip);
    console.log(
      `cron_verify retry stale=${stale.length} batch=${slugs.join(",")} ok=${[...ok].join(",") || "-"} scanned=${detail?.scanned ?? 0} offers=${detail?.offers ?? 0}`,
    );
  } catch (e) {
    console.error("cron_verify_scan_failed", e?.message || e);
  }

  try {
    await snapshotDaily(env);
    await invalidateTrendsCache(env);
  } catch (e) {
    console.error("cron_verify_snapshot", e?.message || e);
  }

  // Re-check: if this batch cleared the last leftovers, stop verify for today.
  try {
    const remaining = await staleCanastaSlugs(env, { freshAfterMs: freshAfter });
    if (!remaining.length) {
      await markPricesFreshForDay(env, today, nowMs);
      console.log(`cron_verify caught_up day=${today}`);
    } else {
      console.log(`cron_verify remaining=${remaining.length} day=${today}`);
    }
  } catch (e) {
    console.error("cron_verify_recheck", e?.message || e);
  }
}

/**
 * Batched automatic scan (once daily). Each tick processes a window of the
 * catalog (oldest-first, else cursor in KV) so the job finishes within runtime
 * limits, then records the daily price snapshot. Full catalog rotates across days.
 * @param {Record<string, any>} env
 */
async function runScheduledScan(env) {
  if (!supabaseConfig(env, { service: false })) return;
  if (!env.CRON_SECRET) return;

  if (demoMode(env)) {
    await ingestDemoCatalog(env);
    return;
  }

  // Snapshot + drop trends cache FIRST so Mercado reflects live raw prices even
  // if this tick is cancelled mid-scrape (previously invalidate only ran after
  // ingest, leaving KV stale for the full TTL).
  try {
    await snapshotDaily(env);
    await invalidateTrendsCache(env);
  } catch (e) {
    console.error("cron_scan_snapshot_pre", e?.message || e);
  }

  const total = CANASTA_PRODUCTS.length;
  const batch = Math.min(Math.max(Number(env.CRON_BATCH_SIZE) || 6, 1), 40);
  const kv = env.SEARCH_CACHE;

  // Prefer oldest live scrapes so products stuck for days (e.g. harina) are
  // not starved by a round-robin cursor that times out mid-window.
  // Skip slugs that returned no offers this cycle (KV, ~6h) so permanent
  // match failures cannot monopolize every tick.
  let detail = null;
  try {
    const oldest = await oldestCanastaSlugs(env);
    const skip = await loadCronSkipSlugs(env);
    if (oldest.length) {
      const candidates = oldest.filter((s) => !skip.has(s));
      const pool = candidates.length ? candidates : oldest;
      const slugs = pool.slice(0, batch);
      detail = await ingestLiveConnectors(env, { slugs });
      const ok = new Set(
        Array.isArray(detail?.ok_slugs) ? detail.ok_slugs.map(String) : [],
      );
      for (const s of slugs) {
        if (ok.has(s)) skip.delete(s);
        else skip.add(s);
      }
      await saveCronSkipSlugs(env, skip);
      console.log(
        `cron_scan oldest=${slugs.join(",")} ok=${[...ok].join(",") || "-"} scanned=${detail?.scanned ?? 0} offers=${detail?.offers ?? 0}`,
      );
    } else {
      // Fallback: classic catalog cursor when trends are empty.
      let cursor = 0;
      if (kv?.get) {
        const raw = await kv.get(CRON_CURSOR_KEY).catch(() => null);
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= 0) cursor = parsed % total;
      }
      const next = cursor + batch;
      const wrapped = next >= total;
      if (kv?.put) {
        await kv
          .put(CRON_CURSOR_KEY, String(wrapped ? 0 : next), {
            expirationTtl: 7 * 24 * 3600,
          })
          .catch(() => {});
      }
      detail = await ingestLiveConnectors(env, { offset: cursor, limit: batch });
      console.log(
        `cron_scan cursor=${cursor} batch=${batch} scanned=${detail?.scanned ?? 0} offers=${detail?.offers ?? 0} next=${wrapped ? 0 : next}/${total}`,
      );
    }
  } catch (e) {
    console.error("cron_scan_failed", e?.message || e);
  }

  // Refresh again after ingest when the tick completes.
  try {
    await snapshotDaily(env);
    await invalidateTrendsCache(env);
  } catch (e) {
    console.error("cron_scan_snapshot", e?.message || e);
  }
}

// Re-export for tests / tooling
export { safeHttpUrl };
