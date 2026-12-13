/**
 * Open Graph / Twitter meta for compare share links.
 * Crawlers (WhatsApp, Facebook, Telegram) read these from the HTML response.
 */

import { CANASTA_PRODUCTS } from "../data/canasta.js";
import { escapeHtml, safeHttpUrl, sanitizeQuery, sanitizeSlugs } from "./sanitize.js";
import { cacheGet, cachePut, cacheQueryKey } from "./searchCache.js";

export const DEFAULT_OG_IMAGE = "https://canastapy.com/img/og-share.jpg?v=4";
export const DEFAULT_OG_TITLE = "CanastaPY — comparador de precios online";
export const DEFAULT_OG_DESCRIPTION =
  "Compará precios de 10 supermercados online en Paraguay: Superseis, Stock, Casa Rica, Fortis, Areté, San Cayetano, Supermas, Los Jardines, Biggie y Salemma.";

const OG_CACHE_KIND = "og-share-v1";
/** Keep share previews longer than explore search cache (20 min). */
const OG_CACHE_TTL_SEC = 7 * 24 * 60 * 60;

/**
 * @typedef {{
 *   title: string,
 *   description: string,
 *   image: string,
 *   url: string,
 *   imageAlt?: string,
 * }} OgMeta
 */

/**
 * Absolute https image URL suitable for WhatsApp/Facebook, or null.
 * @param {unknown} value
 * @param {string} [siteOrigin]
 */
export function absoluteOgImage(value, siteOrigin = "https://canastapy.com") {
  let raw = String(value || "").trim();
  if (!raw) return null;
  if (raw.startsWith("//")) raw = `https:${raw}`;
  if (raw.startsWith("/")) {
    try {
      raw = new URL(raw, siteOrigin.endsWith("/") ? siteOrigin : `${siteOrigin}/`).toString();
    } catch {
      return null;
    }
  }
  const safe = safeHttpUrl(raw);
  if (!safe) return null;
  try {
    const u = new URL(safe);
    if (u.protocol === "http:") u.protocol = "https:";
    if (u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Canonical share URL on canastapy.com (https, q + compare only).
 * @param {string|URL} requestUrl
 */
export function canonicalCompareUrl(requestUrl) {
  const src = typeof requestUrl === "string" ? new URL(requestUrl) : new URL(requestUrl.href);
  const out = new URL("https://canastapy.com/");
  const q = sanitizeQuery(src.searchParams.get("q") || "", 120);
  const compare = String(src.searchParams.get("compare") || "").trim().slice(0, 200);
  if (q) out.searchParams.set("q", q);
  if (compare) out.searchParams.set("compare", compare);
  return out.toString();
}

/**
 * @param {string} compare
 * @returns {{ kind: "explore", store_id: string, external_id: string } | { kind: "product", slug: string } | null}
 */
export function parseCompareParam(compare) {
  const raw = String(compare || "").trim().slice(0, 200);
  if (!raw) return null;
  if (raw.includes(":")) {
    const idx = raw.indexOf(":");
    const store_id = raw.slice(0, idx).trim().slice(0, 40);
    const external_id = raw.slice(idx + 1).trim().slice(0, 120);
    if (!store_id || !external_id) return null;
    return { kind: "explore", store_id, external_id };
  }
  const slug = sanitizeSlugs([raw])[0];
  if (!slug) return null;
  return { kind: "product", slug };
}

/**
 * @param {string} name
 */
function compareDescription(name) {
  const n = String(name || "").trim() || "este producto";
  return `Compará precios de ${n} en supermercados online de Paraguay con CanastaPY.`;
}

/**
 * Title + absolute HTTPS image from short-link metadata and/or share snapshot.
 * Used so `/c/:id` crawlers do not depend on the short-lived explore cache.
 *
 * @param {string} compare
 * @param {{ title?: string|null, image?: string|null, snapshot?: object|null }} source
 * @returns {{ title: string|null, image: string|null }}
 */
export function extractShareOgFields(compare, source = {}) {
  let title = String(source?.title || "")
    .trim()
    .slice(0, 200) || null;
  let image = absoluteOgImage(source?.image) || null;
  if (title && image) return { title, image };

  const snapshot =
    source?.snapshot && typeof source.snapshot === "object" ? source.snapshot : null;
  const parsed = parseCompareParam(compare);
  const cmp =
    snapshot?.compare && typeof snapshot.compare === "object"
      ? /** @type {Record<string, unknown>} */ (snapshot.compare)
      : null;
  const explore =
    snapshot?.explore && typeof snapshot.explore === "object"
      ? /** @type {Record<string, unknown>} */ (snapshot.explore)
      : null;

  if (cmp) {
    if (!title && cmp.product_name) {
      title = String(cmp.product_name).trim().slice(0, 200) || null;
    }
    const matches = Array.isArray(cmp.matches) ? cmp.matches : [];
    /** @type {Record<string, unknown>|null} */
    let offer =
      matches.find((m) => m && typeof m === "object" && m.is_source === true) || null;
    if (!offer && parsed?.kind === "explore") {
      offer =
        matches.find(
          (m) =>
            m &&
            typeof m === "object" &&
            String(m.store_id) === parsed.store_id &&
            String(m.external_id) === parsed.external_id,
        ) || null;
    }
    if (!offer) {
      offer =
        matches.find((m) => m && typeof m === "object" && absoluteOgImage(m.image_url)) ||
        (matches[0] && typeof matches[0] === "object" ? matches[0] : null);
    }
    if (offer) {
      if (!title && offer.name) title = String(offer.name).trim().slice(0, 200) || null;
      if (!image) image = absoluteOgImage(offer.image_url) || null;
    }
  }

  if ((!title || !image) && explore) {
    const candidates = Array.isArray(explore.candidates) ? explore.candidates : [];
    /** @type {Record<string, unknown>|null} */
    let hit = null;
    if (parsed?.kind === "explore") {
      hit =
        candidates.find(
          (c) =>
            c &&
            typeof c === "object" &&
            String(c.store_id) === parsed.store_id &&
            String(c.external_id) === parsed.external_id,
        ) || null;
    }
    if (!hit) {
      hit =
        candidates.find((c) => c && typeof c === "object" && absoluteOgImage(c.image_url)) ||
        (candidates[0] && typeof candidates[0] === "object" ? candidates[0] : null);
    }
    if (hit) {
      if (!title && hit.name) title = String(hit.name).trim().slice(0, 200) || null;
      if (!image) image = absoluteOgImage(hit.image_url) || null;
    }
    if (!title && explore.suggested_name) {
      title = String(explore.suggested_name).trim().slice(0, 200) || null;
    }
  }

  return { title, image };
}

/**
 * Persist OG fields when a user compares so crawlers still get a thumbnail
 * after the short explore search cache expires.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{ key: string, title: string, image?: string|null, description?: string }} payload
 */
export async function rememberCompareOg(env, payload) {
  const key = String(payload?.key || "").trim().slice(0, 200);
  const title = String(payload?.title || "").trim().slice(0, 200);
  if (!key || !title) return;
  const image = absoluteOgImage(payload.image) || null;
  await cachePut(
    env,
    OG_CACHE_KIND,
    { key },
    {
      title,
      description: String(payload.description || compareDescription(title)).slice(0, 300),
      image,
      saved_at: new Date().toISOString(),
    },
    OG_CACHE_TTL_SEC,
  );
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} key
 */
async function loadRememberedOg(env, key) {
  const hit = await cacheGet(env, OG_CACHE_KIND, { key });
  if (!hit?.title) return null;
  return {
    title: String(hit.title).slice(0, 200),
    description: String(hit.description || compareDescription(hit.title)).slice(0, 300),
    image: absoluteOgImage(hit.image) || null,
  };
}

/**
 * Find a candidate in a cached explore payload.
 * @param {object|null} cached
 * @param {string} storeId
 * @param {string} externalId
 */
function findExploreCandidate(cached, storeId, externalId) {
  const list = Array.isArray(cached?.candidates) ? cached.candidates : [];
  const id = `${storeId}:${externalId}`;
  return (
    list.find((c) => String(c.id) === id) ||
    list.find(
      (c) =>
        String(c.store_id) === storeId && String(c.external_id) === externalId,
    ) ||
    null
  );
}

/**
 * First usable product image from explore/store search cache for a query.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {string} query
 */
async function imageFromExploreQuery(env, query) {
  const qKey = cacheQueryKey(query);
  if (!qKey) return null;
  const explore = await cacheGet(env, "explore-v5", { q: qKey });
  const candidates = Array.isArray(explore?.candidates) ? explore.candidates : [];
  for (const c of candidates) {
    const img = absoluteOgImage(c?.image_url);
    if (img) return { image: img, name: String(c.name || "").slice(0, 200) || null };
  }
  // Per-store search caches (same query variants may differ).
  for (const store of [
    "superseis",
    "stock",
    "casarica",
    "biggie",
    "salemma",
    "fortis",
    "arete",
  ]) {
    const hit = await cacheGet(env, "store-search-v5", { store, q: qKey });
    const offers = Array.isArray(hit?.offers) ? hit.offers : [];
    for (const o of offers) {
      const img = absoluteOgImage(o?.image_url);
      if (img) return { image: img, name: String(o.name || "").slice(0, 200) || null };
    }
  }
  return null;
}

/**
 * Resolve OG fields for a share URL with `compare` (and optional `q`).
 * Cache / catalog only — no live scrape (keeps human SPA loads fast).
 *
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{ compare: string, q?: string, requestUrl: string }} opts
 * @returns {Promise<OgMeta>}
 */
export async function resolveCompareOg(env, opts) {
  const requestUrl = opts.requestUrl;
  const url = canonicalCompareUrl(requestUrl);
  const parsed = parseCompareParam(opts.compare);
  const q = sanitizeQuery(opts.q || "", 120);

  /** @type {OgMeta} */
  const fallback = {
    title: DEFAULT_OG_TITLE,
    description: DEFAULT_OG_DESCRIPTION,
    image: DEFAULT_OG_IMAGE,
    url,
    imageAlt: DEFAULT_OG_TITLE,
  };

  if (!parsed) return fallback;

  if (parsed.kind === "product") {
    const product = CANASTA_PRODUCTS.find((p) => p.slug === parsed.slug);
    const remembered = await loadRememberedOg(env, parsed.slug);
    const title =
      remembered?.title ||
      product?.name ||
      parsed.slug.replace(/-/g, " ");
    let image = remembered?.image || null;
    if (!image && product) {
      const fromCache =
        (await imageFromExploreQuery(env, product.search || product.name)) ||
        (await imageFromExploreQuery(env, product.name));
      if (fromCache?.image) image = fromCache.image;
    }
    if (image && !remembered?.image) {
      await rememberCompareOg(env, { key: parsed.slug, title, image });
    }
    return {
      title,
      description: remembered?.description || compareDescription(title),
      image: image || DEFAULT_OG_IMAGE,
      url,
      imageAlt: title,
    };
  }

  // Explore: store_id:external_id
  const compareKey = `${parsed.store_id}:${parsed.external_id}`;
  const remembered = await loadRememberedOg(env, compareKey);
  let title = remembered?.title || "";
  let image = remembered?.image || null;

  if (q) {
    const explore = await cacheGet(env, "explore-v5", { q: cacheQueryKey(q) });
    const hit = findExploreCandidate(explore, parsed.store_id, parsed.external_id);
    if (hit) {
      if (!title) title = String(hit.name || "").trim();
      if (!image) image = absoluteOgImage(hit.image_url);
    }
    if (!image) {
      const storeHit = await cacheGet(env, "store-search-v5", {
        store: parsed.store_id,
        q: cacheQueryKey(q),
      });
      const offer = (Array.isArray(storeHit?.offers) ? storeHit.offers : []).find(
        (o) => String(o.external_id) === parsed.external_id,
      );
      if (offer) {
        if (!title) title = String(offer.name || "").trim();
        if (!image) image = absoluteOgImage(offer.image_url);
      }
    }
  }

  if (!title) title = q || "Producto";
  title = title.slice(0, 200);
  if (image && !remembered?.image) {
    await rememberCompareOg(env, { key: compareKey, title, image });
  }
  return {
    title,
    description: remembered?.description || compareDescription(title),
    image: image || DEFAULT_OG_IMAGE,
    url,
    imageAlt: title,
  };
}

/**
 * Replace or insert a single meta tag (property= or name=).
 * @param {string} html
 * @param {"property"|"name"} attr
 * @param {string} key
 * @param {string} content
 */
function upsertMeta(html, attr, key, content) {
  const safe = escapeHtml(content);
  const re = new RegExp(
    `<meta\\s+[^>]*${attr}=["']${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`,
    "i",
  );
  const tag = `<meta ${attr}="${key}" content="${safe}" />`;
  if (re.test(html)) return html.replace(re, tag);
  // Insert before </head> if missing
  return html.replace(/<\/head>/i, `    ${tag}\n  </head>`);
}

/**
 * Inject/replace Open Graph + Twitter tags (and title / canonical) in HTML.
 * @param {string} html
 * @param {OgMeta} meta
 */
export function injectOgMeta(html, meta) {
  let out = String(html || "");
  const title = String(meta.title || DEFAULT_OG_TITLE).slice(0, 200);
  const description = String(meta.description || DEFAULT_OG_DESCRIPTION).slice(0, 300);
  const image = absoluteOgImage(meta.image) || DEFAULT_OG_IMAGE;
  const url = String(meta.url || "https://canastapy.com/");
  const imageAlt = String(meta.imageAlt || title).slice(0, 200);

  out = out.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(title)}</title>`);

  out = upsertMeta(out, "name", "description", description);
  out = upsertMeta(out, "property", "og:url", url);
  out = upsertMeta(out, "property", "og:title", title);
  out = upsertMeta(out, "property", "og:description", description);
  out = upsertMeta(out, "property", "og:image", image);
  out = upsertMeta(out, "property", "og:image:secure_url", image);
  out = upsertMeta(out, "property", "og:image:alt", imageAlt);
  out = upsertMeta(out, "name", "twitter:card", "summary_large_image");
  out = upsertMeta(out, "name", "twitter:title", title);
  out = upsertMeta(out, "name", "twitter:description", description);
  out = upsertMeta(out, "name", "twitter:image", image);

  out = out.replace(
    /<link\s+rel=["']canonical["'][^>]*>/i,
    `<link rel="canonical" href="${escapeHtml(url)}" />`,
  );

  return out;
}
