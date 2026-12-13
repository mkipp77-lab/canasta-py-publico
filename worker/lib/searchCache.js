import { normalizeText } from "./price.js";

/** Shared TTL for live supermarket search results (20 min) — all users / platforms. */
export const SEARCH_CACHE_TTL_SEC = 20 * 60;

/** Active /api/trends KV schema (older trends-v5/v6 keys expire via their own TTL). */
export const TRENDS_CACHE_KIND = "trends-v7";

/**
 * Day windows written by Estadística / chart tabs (and /api/trends?).
 * Stats 1D remaps to days=2; chart month uses 90.
 */
export const TRENDS_CACHE_DAYS = ["2", "7", "14", "30", "90", "365"];

/**
 * @param {string} kind
 * @param {Record<string, string>} parts
 */
export function cacheKey(kind, parts) {
  const bits = Object.entries(parts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${String(v ?? "").slice(0, 160)}`);
  return `sc:${kind}:${bits.join("&")}`.slice(0, 512);
}

/** @param {string} query */
export function cacheQueryKey(query) {
  return normalizeText(query).slice(0, 160);
}

/**
 * Global shared cache (Workers KV) — same result for every user/platform.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} kind
 * @param {Record<string, string>} parts
 * @returns {Promise<object|null>}
 */
export async function cacheGet(env, kind, parts) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.get) return null;
  try {
    const raw = await kv.get(cacheKey(kind, parts), "text");
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return null;
    return data;
  } catch {
    return null;
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} kind
 * @param {Record<string, string>} parts
 * @param {object} value
 * @param {number} [ttlSec]
 */
export async function cachePut(env, kind, parts, value, ttlSec = SEARCH_CACHE_TTL_SEC) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.put) return;
  try {
    await kv.put(cacheKey(kind, parts), JSON.stringify(value), {
      expirationTtl: Math.max(60, Math.floor(ttlSec)),
    });
  } catch {
    /* best-effort */
  }
}

/**
 * Best-effort delete of a shared cache entry.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} kind
 * @param {Record<string, string>} parts
 */
export async function cacheDelete(env, kind, parts) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.delete) return;
  try {
    await kv.delete(cacheKey(kind, parts));
  } catch {
    /* best-effort */
  }
}

/**
 * KV keys touched by one trends invalidation (active schema × used day windows).
 * Kept small — Free plan daily delete quota is tight.
 * @param {string} [kind]
 * @returns {string[]}
 */
export function trendsCacheInvalidationKeys(kind = TRENDS_CACHE_KIND) {
  const k = kind === "trends-v6" || kind === "trends-v5" ? TRENDS_CACHE_KIND : kind;
  return TRENDS_CACHE_DAYS.map((days) => cacheKey(k, { days }));
}

/**
 * Drop cached /api/trends payloads so Estadística picks up fresh snapshots.
 * Only the active schema + UI day windows — stale keys expire via KV TTL (~10 min).
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} [kind]
 */
export async function invalidateTrendsCache(env, kind = TRENDS_CACHE_KIND) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.delete) return;
  const keys = trendsCacheInvalidationKeys(kind);
  await Promise.all(
    keys.map(async (key) => {
      try {
        await kv.delete(key);
      } catch {
        /* best-effort */
      }
    }),
  );
}
