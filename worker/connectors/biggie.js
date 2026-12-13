import { UA } from "../lib/httpFetch.js";
import { safeHttpUrl } from "../lib/sanitize.js";

/**
 * @typedef {{ external_id: string, name: string, price_gs: number, url: string, image_url?: string|null, in_stock?: boolean }} Offer
 */

const API = "https://api.app.biggie.com.py/api/articles";
const WEB = "https://biggie.com.py";

/**
 * Biggie product pages live at /item/<slug>-<code>. The slug is cosmetic — the
 * SPA resolves the product from the trailing `code` alone — but we build a
 * readable slug anyway to match the canonical URL.
 * @param {string} name
 * @returns {string}
 */
function slugify(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/**
 * Biggie is a Nuxt SPA backed by a public JSON API. Response bodies can be
 * served as UTF-16, so decode from the raw bytes using the BOM before parsing.
 * @param {ArrayBuffer} buf
 * @returns {any}
 */
function decodeJson(buf) {
  const bytes = new Uint8Array(buf);
  let enc = "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) enc = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) enc = "utf-16be";
  const text = new TextDecoder(enc).decode(bytes);
  return JSON.parse(text);
}

/**
 * Prefer a mid-size product photo from Biggie's images[] array.
 * @param {any} article
 * @returns {string|null}
 */
function biggieImageUrl(article) {
  const imgs = Array.isArray(article?.images) ? article.images : [];
  const withSrc = imgs.map((i) => safeHttpUrl(i?.src)).filter(Boolean);
  if (withSrc.length) {
    // Prefer ~200–300px variants when present in the path; else first.
    const mid = withSrc.find((u) => /\/(200|300)\//.test(u));
    return mid || withSrc[0];
  }
  return (
    safeHttpUrl(article?.family?.classification?.photoUrl) ||
    safeHttpUrl(article?.family?.classification?.iconUrl) ||
    null
  );
}

/**
 * @param {any[]} items
 * @returns {Offer[]}
 */
export function mapBiggieItems(items) {
  const offers = [];
  if (!Array.isArray(items)) return offers;
  for (const a of items) {
    if (!a || a.isDeleted || a.isDeletedWeb) continue;
    if (a.storeType && a.storeType !== "Market") continue; // skip pharma
    const name = String(a.name || "").replace(/\s+/g, " ").trim();
    const onOffer = a.isOnOffer && Number(a.priceSaleOffer) > 0;
    const price_gs = Math.round(Number(onOffer ? a.priceSaleOffer : a.price) || 0);
    if (!name || !price_gs || price_gs <= 0) continue;
    const code = String(a.code || a.id || "").trim();
    if (!code) continue;
    const slug = slugify(name) || "producto";
    offers.push({
      external_id: code,
      name,
      price_gs,
      url: `${WEB}/item/${slug}-${encodeURIComponent(code)}`,
      image_url: biggieImageUrl(a),
      in_stock: a.enabled !== 0,
    });
  }
  return offers;
}

/**
 * @param {string} query
 * @param {number} [take=24]
 * @returns {Promise<Offer[]>}
 */
export async function searchBiggie(query, take = 24) {
  const q = encodeURIComponent(String(query || "").trim());
  if (!q) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(`${API}?query=${q}&take=${take}&skip=0&classificationId=0`, {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal,
      headers: {
        "User-Agent": UA,
        Accept: "application/json,*/*;q=0.8",
        "Accept-Language": "es-PY,es;q=0.9,en;q=0.5",
      },
    });
    if (!res.ok) {
      const err = new Error(`http_${res.status}`);
      err.status = res.status;
      throw err;
    }
    const data = decodeJson(await res.arrayBuffer());
    return mapBiggieItems(data?.items || data?.data || []);
  } finally {
    clearTimeout(timer);
  }
}
