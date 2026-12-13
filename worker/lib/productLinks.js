/**
 * Confirmed cross-store product links (user said "Es el mismo").
 * Stored in Workers KV, bidirectional.
 */

import { cacheKey } from "./searchCache.js";
import { safeHttpUrl } from "./sanitize.js";

const KIND = "plink-v1";
const DENY_KIND = "plink-deny-v1";
const LINK_TTL_SEC = 90 * 24 * 60 * 60; // 90 days
const DENY_TTL_SEC = 30 * 24 * 60 * 60;

/**
 * @param {string} storeId
 * @param {string} externalId
 */
export function offerRefKey(storeId, externalId) {
  return `${String(storeId || "").slice(0, 40)}:${String(externalId || "").slice(0, 120)}`;
}

/**
 * @param {{ store_id?: string, external_id?: string, name?: string, price_gs?: number, url?: string|null, image_url?: string|null }} raw
 */
export function sanitizeOfferRef(raw) {
  const store_id = String(raw?.store_id || "").slice(0, 40);
  const external_id = String(raw?.external_id || "").slice(0, 120);
  if (!store_id || !external_id) return null;
  const price = Number(raw?.price_gs);
  return {
    store_id,
    external_id,
    name: String(raw?.name || "").slice(0, 240),
    price_gs: Number.isFinite(price) && price > 0 ? Math.round(price) : null,
    url: safeHttpUrl(raw?.url) || null,
    image_url: safeHttpUrl(raw?.image_url) || null,
  };
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} storeId
 * @param {string} externalId
 */
async function readLinks(env, storeId, externalId) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.get) return [];
  try {
    const raw = await kv.get(
      cacheKey(KIND, { store: storeId, id: externalId }),
      "text",
    );
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data?.links) ? data.links : [];
  } catch {
    return [];
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} storeId
 * @param {string} externalId
 * @param {object[]} links
 */
async function writeLinks(env, storeId, externalId, links) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.put) return;
  await kv.put(
    cacheKey(KIND, { store: storeId, id: externalId }),
    JSON.stringify({ links: links.slice(0, 40), updated_at: new Date().toISOString() }),
    { expirationTtl: LINK_TTL_SEC },
  );
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} storeId
 * @param {string} externalId
 */
export async function listProductLinks(env, storeId, externalId) {
  const store_id = String(storeId || "").slice(0, 40);
  const external_id = String(externalId || "").slice(0, 120);
  if (!store_id || !external_id) return { ok: false, error: "Referencia inválida." };
  const links = await readLinks(env, store_id, external_id);
  return { ok: true, store_id, external_id, links };
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {ReturnType<typeof sanitizeOfferRef>} a
 * @param {ReturnType<typeof sanitizeOfferRef>} b
 */
async function isDenied(env, a, b) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.get || !a || !b) return false;
  const key = cacheKey(DENY_KIND, {
    a: offerRefKey(a.store_id, a.external_id),
    b: offerRefKey(b.store_id, b.external_id),
  });
  try {
    return Boolean(await kv.get(key, "text"));
  } catch {
    return false;
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {ReturnType<typeof sanitizeOfferRef>} a
 * @param {ReturnType<typeof sanitizeOfferRef>} b
 */
async function putDeny(env, a, b) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.put || !a || !b) return;
  const payload = JSON.stringify({ denied_at: new Date().toISOString() });
  const opts = { expirationTtl: DENY_TTL_SEC };
  await kv.put(
    cacheKey(DENY_KIND, {
      a: offerRefKey(a.store_id, a.external_id),
      b: offerRefKey(b.store_id, b.external_id),
    }),
    payload,
    opts,
  );
  await kv.put(
    cacheKey(DENY_KIND, {
      a: offerRefKey(b.store_id, b.external_id),
      b: offerRefKey(a.store_id, a.external_id),
    }),
    payload,
    opts,
  );
}

/**
 * Upsert B into A's link list.
 * @param {object[]} links
 * @param {ReturnType<typeof sanitizeOfferRef>} other
 */
function upsertLink(links, other) {
  const idx = links.findIndex(
    (l) => l.store_id === other.store_id && l.external_id === other.external_id,
  );
  const now = new Date().toISOString();
  if (idx >= 0) {
    const prev = links[idx];
    links[idx] = {
      ...prev,
      ...other,
      times_confirmed: Number(prev.times_confirmed || 0) + 1,
      confirmed_at: now,
    };
  } else {
    links.push({ ...other, times_confirmed: 1, confirmed_at: now });
  }
  return links;
}

/**
 * Remove B from A's link list.
 * @param {object[]} links
 * @param {ReturnType<typeof sanitizeOfferRef>} other
 */
function removeLink(links, other) {
  return links.filter(
    (l) => !(l.store_id === other.store_id && l.external_id === other.external_id),
  );
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{ action: string, a: object, b: object }} body
 */
export async function saveProductLink(env, body) {
  const action = String(body?.action || "").toLowerCase();
  if (action !== "confirm" && action !== "reject") {
    return { ok: false, error: "Acción inválida (confirm|reject)." };
  }
  const a = sanitizeOfferRef(body.a);
  const b = sanitizeOfferRef(body.b);
  if (!a || !b) return { ok: false, error: "Faltan store_id / external_id." };
  if (a.store_id === b.store_id && a.external_id === b.external_id) {
    return { ok: false, error: "No se puede vincular un producto consigo mismo." };
  }

  if (action === "reject") {
    await putDeny(env, a, b);
    const aLinks = removeLink(await readLinks(env, a.store_id, a.external_id), b);
    const bLinks = removeLink(await readLinks(env, b.store_id, b.external_id), a);
    await writeLinks(env, a.store_id, a.external_id, aLinks);
    await writeLinks(env, b.store_id, b.external_id, bLinks);
    return { ok: true, action: "reject", a, b };
  }

  const aLinks = upsertLink(await readLinks(env, a.store_id, a.external_id), b);
  const bLinks = upsertLink(await readLinks(env, b.store_id, b.external_id), a);
  await writeLinks(env, a.store_id, a.external_id, aLinks);
  await writeLinks(env, b.store_id, b.external_id, bLinks);
  return { ok: true, action: "confirm", a, b, links: aLinks };
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {ReturnType<typeof sanitizeOfferRef>} a
 * @param {ReturnType<typeof sanitizeOfferRef>} b
 */
export async function pairIsDenied(env, a, b) {
  return isDenied(env, a, b);
}
