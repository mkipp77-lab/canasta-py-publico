// Fetch a supermarket product page URL (e.g. from Google) and extract a
// minimal offer: name, price, image. Used to seed explore after image search.

import { parseGs, decodeEntities } from "./price.js";
import { fetchHtml } from "./httpFetch.js";
import {
  STORE_URL_HOSTS,
  safeStoreOfferUrl,
  safeHttpUrl,
  extractHtmlImageUrl,
  sanePriceGs,
} from "./sanitize.js";

const STORE_NAMES = {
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
 * Stable external_id from a product URL when the page has no SKU.
 * @param {string} storeId
 * @param {string} url
 */
export function externalIdFromUrl(storeId, url) {
  try {
    const u = new URL(url);
    const digits = u.pathname.match(/(\d{4,})/);
    if (digits) return digits[1];
    const slug = u.pathname.replace(/\/+$/, "").split("/").filter(Boolean).pop();
    if (slug && slug.length >= 3) return `${storeId}:${slug}`.slice(0, 120);
  } catch {
    /* ignore */
  }
  return `${storeId}:${url}`.slice(0, 120);
}

/**
 * Best-effort product title from common meta / heading tags.
 * @param {string} html
 */
export function extractProductTitle(html) {
  const h = String(html || "");
  const patterns = [
    /property=["']og:title["'][^>]*content=["']([^"']+)["']/i,
    /content=["']([^"']+)["'][^>]*property=["']og:title["']/i,
    /<h1[^>]*>\s*([^<]{3,200})\s*<\/h1>/i,
    /<title[^>]*>\s*([^<]{3,200})\s*<\/title>/i,
  ];
  for (const re of patterns) {
    const m = h.match(re);
    if (!m?.[1]) continue;
    let title = decodeEntities(m[1]).replace(/\s+/g, " ").trim();
    // Drop site suffixes: "Producto | Stock", "X - Casa Rica"
    title = title
      .replace(/\s*[\|–—-]\s*(Superseis|Stock|Casa Rica|Fortis|Areté|Arete|Biggie|Salemma|Supermas|Los Jardines|San Cayetano).*$/i, "")
      .replace(/\s*[\|–—-]\s*Supermercados?.*$/i, "")
      .trim();
    if (title.length >= 3) return title.slice(0, 240);
  }
  return null;
}

/**
 * Best-effort Guaraní price from product HTML.
 * @param {string} html
 */
export function extractProductPriceGs(html) {
  const h = String(html || "");
  const patterns = [
    /itemprop=["']price["'][^>]*content=["']([\d.,]+)/i,
    /content=["']([\d.,]+)["'][^>]*itemprop=["']price["']/i,
    /"price"\s*:\s*"?([\d.,]+)"?/i,
    /class=["'][^"']*price[^"']*["'][^>]*>\s*(?:Gs\.?\s*)?([\d.\s]+)/i,
    /(?:Gs\.?|₲)\s*([\d.\s]{3,})/i,
  ];
  for (const re of patterns) {
    const m = h.match(re);
    if (!m?.[1]) continue;
    const n = sanePriceGs(parseGs(m[1]));
    if (n != null) return n;
  }
  return null;
}

/**
 * Parse a product detail page into an explore-shaped offer.
 * @param {string} storeId
 * @param {string} url
 * @param {string} html
 * @param {{ name?: string|null, price_gs?: number|null }} [hint]
 */
export function parseProductPageOffer(storeId, url, html, hint = {}) {
  const safeUrl = safeStoreOfferUrl(storeId, url);
  if (!safeUrl || !STORE_URL_HOSTS[storeId]) return null;

  const name =
    extractProductTitle(html) ||
    String(hint.name || "").replace(/\s+/g, " ").trim().slice(0, 240) ||
    null;
  const price_gs =
    extractProductPriceGs(html) ??
    (Number.isFinite(Number(hint.price_gs)) ? sanePriceGs(hint.price_gs) : null);

  if (!name || price_gs == null) return null;

  const hosts = STORE_URL_HOSTS[storeId];
  const base = `https://${hosts[0]}`;
  return {
    store_id: storeId,
    store_name: STORE_NAMES[storeId] || storeId,
    external_id: externalIdFromUrl(storeId, safeUrl),
    name,
    price_gs,
    url: safeUrl,
    image_url: extractHtmlImageUrl(html, base) || safeHttpUrl(hint.image_url) || null,
    relevance: 1.35,
    from_google: true,
  };
}

/**
 * Fetch + parse Google-discovered product URLs (max a few, one per store).
 * @param {Array<{ store_id?: string, url: string, name?: string|null, price_gs?: number|null }>} links
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
export async function offersFromGoogleLinks(links) {
  const list = Array.isArray(links) ? links : [];
  /** @type {Map<string, { store_id?: string, url: string, name?: string|null, price_gs?: number|null }>} */
  const byStore = new Map();
  for (const link of list) {
    const store_id = String(link?.store_id || "").trim();
    const url = String(link?.url || "").trim();
    if (!store_id || !url || !STORE_URL_HOSTS[store_id]) continue;
    if (!safeStoreOfferUrl(store_id, url)) continue;
    if (!byStore.has(store_id)) byStore.set(store_id, link);
  }

  const out = [];
  for (const [store_id, link] of byStore) {
    if (out.length >= 8) break;
    try {
      const html = await fetchHtml(String(link.url), 8000, 1);
      const offer = parseProductPageOffer(store_id, String(link.url), html, {
        name: link.name,
        price_gs: link.price_gs,
      });
      if (offer) {
        out.push({
          id: `${offer.store_id}:${offer.external_id}`,
          ...offer,
        });
      }
      // Do not invent an offer from Gemini name+price when the page failed —
      // those hallucinated links become the only "result" and look broken.
    } catch {
      /* skip flaky pages */
    }
  }
  return out;
}
