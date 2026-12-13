/**
 * Short comparison share links.
 * - KV (`share-v1`): durable short-id metadata for `/c/<id>` (~60 days).
 * - Supabase `shared_searches`: explore/compare snapshot payload (TTL 24h).
 */

import { absoluteOgImage, extractShareOgFields, parseCompareParam } from "./ogMeta.js";
import { revalidateComparePayload } from "./exploreCompare.js";
import { sanitizeQuery } from "./sanitize.js";
import { cacheDelete, cacheGet, cachePut } from "./searchCache.js";
import { rpc } from "./supabase.js";

export const SHARE_KIND = "share-v1";
/** Link metadata in KV — WhatsApp-friendly longevity. */
export const SHARE_TTL_SEC = 60 * 24 * 60 * 60;
/** Cached explore/compare results in Supabase (easy to change). */
export const SHARE_RESULT_TTL_SEC = 24 * 60 * 60;
export const SHARE_RESULT_TTL_HOURS = 24;

const ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const ID_LEN = 6;
const MAX_CREATE_ATTEMPTS = 6;
const MAX_SNAPSHOT_CANDIDATES = 80;
const MAX_SNAPSHOT_MATCHES = 40;

/**
 * @returns {string}
 */
export function generateShareId() {
  const bytes = new Uint8Array(ID_LEN);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ID_ALPHABET[b % ID_ALPHABET.length];
  return out;
}

/**
 * @param {string} id
 * @returns {boolean}
 */
export function isValidShareId(id) {
  return /^[a-z0-9]{4,16}$/i.test(String(id || "").trim());
}

/**
 * Trim an offer-like object to fields needed to re-render UI.
 * @param {unknown} raw
 * @returns {Record<string, unknown>|null}
 */
function slimOffer(raw) {
  if (!raw || typeof raw !== "object") return null;
  const o = /** @type {Record<string, unknown>} */ (raw);
  const store_id = String(o.store_id || "").trim().slice(0, 40);
  const external_id = String(o.external_id || "").trim().slice(0, 120);
  if (!store_id || !external_id) return null;
  const price = Number(o.price_gs);
  return {
    store_id,
    store_name: o.store_name ? String(o.store_name).slice(0, 80) : undefined,
    external_id,
    name: String(o.name || "").slice(0, 200) || undefined,
    price_gs: Number.isFinite(price) && price >= 0 ? Math.round(price) : undefined,
    url: o.url ? String(o.url).slice(0, 500) : undefined,
    image_url: o.image_url ? String(o.image_url).slice(0, 500) : undefined,
    in_stock: typeof o.in_stock === "boolean" ? o.in_stock : undefined,
    is_source: o.is_source === true ? true : undefined,
    confirmed: o.confirmed === true ? true : undefined,
    provisional: o.provisional === true ? true : undefined,
    match_score:
      Number.isFinite(Number(o.match_score)) ? Number(o.match_score) : undefined,
  };
}

/**
 * Normalize optional explore/compare snapshot from the share POST body.
 * @param {unknown} raw
 * @returns {{ explore?: object, compare?: object }|null}
 */
export function normalizeShareSnapshot(raw) {
  if (!raw || typeof raw !== "object") return null;
  const src = /** @type {Record<string, unknown>} */ (raw);
  /** @type {{ explore?: object, compare?: object }} */
  const out = {};

  const exploreIn = src.explore && typeof src.explore === "object" ? src.explore : null;
  if (exploreIn) {
    const ex = /** @type {Record<string, unknown>} */ (exploreIn);
    const candidatesRaw = Array.isArray(ex.candidates) ? ex.candidates : [];
    const candidates = [];
    for (const c of candidatesRaw.slice(0, MAX_SNAPSHOT_CANDIDATES)) {
      const slim = slimOffer(c);
      if (slim) candidates.push(slim);
    }
    if (candidates.length) {
      out.explore = {
        query: String(ex.query || "").slice(0, 120) || undefined,
        suggested_slug: ex.suggested_slug
          ? String(ex.suggested_slug).slice(0, 120)
          : undefined,
        suggested_name: ex.suggested_name
          ? String(ex.suggested_name).slice(0, 200)
          : undefined,
        candidates,
        count: candidates.length,
        cached: true,
      };
    }
  }

  const compareIn = src.compare && typeof src.compare === "object" ? src.compare : null;
  if (compareIn) {
    const cmp = /** @type {Record<string, unknown>} */ (compareIn);
    const matchesRaw = Array.isArray(cmp.matches) ? cmp.matches : [];
    const suggestionsRaw = Array.isArray(cmp.suggestions) ? cmp.suggestions : [];
    const matches = [];
    for (const m of matchesRaw.slice(0, MAX_SNAPSHOT_MATCHES)) {
      const slim = slimOffer(m);
      if (slim) matches.push(slim);
    }
    const suggestions = [];
    for (const s of suggestionsRaw.slice(0, MAX_SNAPSHOT_MATCHES)) {
      const slim = slimOffer(s);
      if (slim) suggestions.push(slim);
    }
    if (matches.length) {
      const cleaned = revalidateComparePayload({
        ok: true,
        paradigm: "explore_compare",
        product_name: String(cmp.product_name || "").slice(0, 200) || undefined,
        search_query: String(cmp.search_query || cmp.query || "").slice(0, 120) || undefined,
        matches,
        suggestions,
        best_price_gs: Number(cmp.best_price_gs),
        worst_price_gs: Number(cmp.worst_price_gs),
        savings_gs: Number(cmp.savings_gs),
        cached: true,
      });
      if (cleaned && Array.isArray(cleaned.matches) && cleaned.matches.length) {
        out.compare = cleaned;
      }
    }
  }

  if (!out.explore && !out.compare) return null;
  return out;
}

/**
 * @param {unknown} body
 * @returns {{ ok: true, q: string|null, compare: string, title: string|null, image: string|null, snapshot: object|null } | { ok: false, error: string }}
 */
export function normalizeSharePayload(body) {
  const compareRaw = String(body?.compare || "").trim().slice(0, 200);
  const parsed = parseCompareParam(compareRaw);
  if (!parsed) return { ok: false, error: "Comparación inválida." };

  const qRaw = sanitizeQuery(body?.q || "", 120);
  const q = qRaw.length >= 2 ? qRaw : null;
  if (parsed.kind === "explore" && !q) {
    return { ok: false, error: "Falta la búsqueda (q) para esta comparación." };
  }

  const compare =
    parsed.kind === "explore"
      ? `${parsed.store_id}:${parsed.external_id}`
      : parsed.slug;
  const snapshot =
    normalizeShareSnapshot(body?.snapshot) ||
    normalizeShareSnapshot(body?.payload) ||
    null;
  // Always persist title + absolute image on the short-link row so crawlers
  // never depend on explore KV cache when opening `/c/<id>`.
  const derived = extractShareOgFields(compare, {
    title: body?.title,
    image: body?.image,
    snapshot,
  });

  return {
    ok: true,
    q,
    compare,
    title: derived.title,
    image: derived.image,
    snapshot,
  };
}

/**
 * Persist share metadata (+ optional snapshot) to Supabase.
 * Always writes at least title/image/compare so `/c/:id` OG does not depend on KV alone.
 * @param {Record<string, string>} env
 * @param {{ id: string, q: string|null, compare: string, title: string|null, image: string|null, snapshot: object|null }} row
 */
async function persistSharedSearch(env, row) {
  try {
    const res = await rpc(
      env,
      "upsert_shared_search",
      {
        p_id: row.id,
        p_compare_key: row.compare,
        p_query: row.q,
        p_title: row.title,
        p_image: row.image,
        p_payload: row.snapshot || {},
        p_ttl_hours: SHARE_RESULT_TTL_HOURS,
      },
      { service: false },
    );
    if (res?.ok === false) {
      console.error("upsert_shared_search_failed", res?.reason || res);
      return null;
    }
    return res;
  } catch (e) {
    console.error("upsert_shared_search_error", e?.message || e);
    return null;
  }
}

/**
 * @param {Record<string, string>} env
 * @param {string} id
 * @returns {Promise<{ cached: boolean, expired: boolean, payload: object|null, query: string|null, compare_key: string|null, title: string|null, image: string|null, created_at: string|null, expires_at: string|null }|null>}
 */
export async function fetchSharedSearch(env, id) {
  const clean = String(id || "").trim().toLowerCase();
  if (!isValidShareId(clean)) return null;
  try {
    const res = await rpc(env, "get_shared_search", { p_id: clean }, { service: false });
    if (!res || typeof res !== "object") return null;
    return {
      cached: res.cached === true && res.expired !== true,
      expired: res.expired === true,
      payload: res.payload && typeof res.payload === "object" ? res.payload : null,
      query: res.query ? String(res.query) : null,
      compare_key: res.compare_key ? String(res.compare_key) : null,
      title: res.title ? String(res.title) : null,
      image: res.image ? String(res.image) : null,
      created_at: res.created_at ? String(res.created_at) : null,
      expires_at: res.expires_at ? String(res.expires_at) : null,
    };
  } catch (e) {
    console.error("get_shared_search_error", e?.message || e);
    return null;
  }
}

/**
 * Refresh an existing share's snapshot after live re-explore.
 * @param {Record<string, string>} env
 * @param {string} id
 * @param {{ snapshot?: unknown, title?: string|null, image?: string|null }} body
 */
export async function refreshShareSnapshot(env, id, body) {
  const clean = String(id || "").trim().toLowerCase();
  if (!isValidShareId(clean)) return null;
  const snapshot = normalizeShareSnapshot(body?.snapshot) || normalizeShareSnapshot(body);
  if (!snapshot) return null;
  const title = body?.title != null ? String(body.title).trim().slice(0, 200) || null : null;
  const image = absoluteOgImage(body?.image) || null;
  try {
    const res = await rpc(
      env,
      "refresh_shared_search",
      {
        p_id: clean,
        p_payload: snapshot,
        p_ttl_hours: SHARE_RESULT_TTL_HOURS,
        p_title: title,
        p_image: image,
      },
      { service: false },
    );
    if (!res?.ok) return null;
    return {
      id: clean,
      expires_at: res.expires_at ? String(res.expires_at) : null,
      cached: true,
    };
  } catch (e) {
    console.error("refresh_shared_search_error", e?.message || e);
    return null;
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace } & Record<string, string>} env
 * @param {string} id
 * @returns {Promise<{ id: string, q: string|null, compare: string, title: string|null, image: string|null, createdAt: string, cached: boolean, expired: boolean, expires_at: string|null, snapshot: object|null, expires_in_sec: number }|null>}
 */
export async function getShareLink(env, id) {
  const clean = String(id || "").trim().toLowerCase();
  if (!isValidShareId(clean)) return null;

  const sb = await fetchSharedSearch(env, clean);
  const hit = await cacheGet(env, SHARE_KIND, { id: clean });

  const compare = String(sb?.compare_key || hit?.compare || "").slice(0, 200);
  if (!compare) return null;
  const parsed = parseCompareParam(compare);
  if (!parsed) return null;

  const rawPayload =
    sb?.payload && typeof sb.payload === "object" ? sb.payload : null;
  // Drop stale provisional mismatches (e.g. fresh kg vs canned 400g) from old caches.
  const payload = rawPayload
    ? {
        ...rawPayload,
        ...(rawPayload.compare
          ? { compare: revalidateComparePayload(rawPayload.compare) || rawPayload.compare }
          : {}),
      }
    : null;
  const hasSnapshot = Boolean(payload && (payload.explore || payload.compare));
  const cached = Boolean(sb?.cached && hasSnapshot);
  const expired = Boolean(sb?.expired) || (sb == null && !cached);
  const derived = extractShareOgFields(compare, {
    title: sb?.title || hit?.title,
    image: sb?.image || hit?.image,
    snapshot: cached ? payload : null,
  });

  return {
    id: clean,
    q: (sb?.query || hit?.q) ? String(sb?.query || hit?.q).slice(0, 120) : null,
    compare,
    title: derived.title,
    image: derived.image,
    createdAt: String(sb?.created_at || hit?.createdAt || ""),
    cached,
    expired: !cached,
    expires_at: sb?.expires_at || null,
    snapshot: cached ? payload : null,
    expires_in_sec: SHARE_RESULT_TTL_SEC,
  };
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace } & Record<string, string>} env
 * @param {{ q?: string|null, compare: string, title?: string|null, image?: string|null, snapshot?: unknown, payload?: unknown }} payload
 * @returns {Promise<{ id: string, q: string|null, compare: string, title: string|null, image: string|null, createdAt: string, cached: boolean, expires_in_sec: number }|null>}
 */
export async function createShareLink(env, payload) {
  const norm = normalizeSharePayload(payload);
  if (!norm.ok) return null;

  const createdAt = new Date().toISOString();
  const value = {
    q: norm.q,
    compare: norm.compare,
    title: norm.title,
    image: norm.image,
    createdAt,
  };

  for (let i = 0; i < MAX_CREATE_ATTEMPTS; i++) {
    const id = generateShareId();
    const existing = await cacheGet(env, SHARE_KIND, { id });
    if (existing?.compare) continue;
    await cachePut(env, SHARE_KIND, { id }, value, SHARE_TTL_SEC);

    const persisted = await persistSharedSearch(env, {
      id,
      q: norm.q,
      compare: norm.compare,
      title: norm.title,
      image: norm.image,
      snapshot: norm.snapshot,
    });
    const cached = Boolean(persisted?.ok && norm.snapshot);

    return {
      id,
      ...value,
      cached,
      expires_in_sec: SHARE_RESULT_TTL_SEC,
    };
  }
  return null;
}

/**
 * Public absolute share URL.
 * @param {string} id
 * @param {string} [origin]
 */
export function sharePublicUrl(id, origin = "https://canastapy.com") {
  const base = String(origin || "https://canastapy.com").replace(/\/$/, "");
  return `${base}/c/${String(id).toLowerCase()}`;
}

/**
 * Expire a short link snapshot (Supabase) and drop KV metadata so `/c/:id`
 * no longer serves the bad comparison cache.
 * @param {{ SEARCH_CACHE?: KVNamespace } & Record<string, string>} env
 * @param {string} id
 */
export async function expireShareLink(env, id) {
  const clean = String(id || "").trim().toLowerCase();
  if (!isValidShareId(clean)) {
    return { ok: false, reason: "invalid_id" };
  }

  await cacheDelete(env, SHARE_KIND, { id: clean });

  let sb = null;
  try {
    sb = await rpc(env, "expire_shared_search", { p_id: clean }, { service: false });
  } catch (e) {
    console.error("expire_shared_search_error", e?.message || e);
  }

  return {
    ok: true,
    id: clean,
    kv_deleted: true,
    supabase: sb?.ok === true,
    expires_at: sb?.expires_at || null,
  };
}
