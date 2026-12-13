import { parseGs, decodeEntities } from "../lib/price.js";
import { fetchHtml } from "../lib/httpFetch.js";
import { safeHttpUrl, extractHtmlImageUrl } from "../lib/sanitize.js";

/**
 * @typedef {{ external_id: string, name: string, price_gs: number, url: string, image_url?: string|null, in_stock?: boolean }} Offer
 */

const BASE = "https://salemmaonline.com.py";

/**
 * Salemma Online (Laravel). Search is GET /buscar?q=…; cards use
 * `.divproduct` with hidden cart fields (id / name / price).
 * @param {string} html
 * @returns {Offer[]}
 */
export function parseSalemmaHtml(html) {
  const offers = [];
  const seen = new Set();
  const blocks = String(html || "").split(/class="divproduct/i).slice(1);

  for (const block of blocks) {
    const idM = block.match(/name="id"\s+value="(\d+)"/i);
    const nameM = block.match(/name="name"\s+value="([^"]*)"/i);
    const priceM = block.match(/name="price"\s+value="([^"]*)"/i);
    const linkM = block.match(
      /href="(https?:\/\/(?:www\.)?salemmaonline\.com\.py\/producto\/[^"]+)"/i,
    );
    if (!idM || !linkM) continue;

    const external_id = idM[1];
    if (seen.has(external_id)) continue;

    let price_gs = null;
    if (priceM) {
      const n = Number(String(priceM[1]).replace(/,/g, "").trim());
      if (Number.isFinite(n) && n > 0) price_gs = Math.round(n);
    }
    if (!price_gs) {
      const displayM = block.match(/class="pprice"[^>]*>\s*Gs\.?\s*([\d.\s]+)/i);
      if (displayM) price_gs = parseGs(displayM[1]);
    }
    if (!price_gs) continue;

    const url = safeHttpUrl(linkM[1].replace("://www.", "://"));
    if (!url) continue;

    let name = nameM
      ? decodeEntities(nameM[1]).replace(/\s+/g, " ").trim()
      : "";
    if (!name) {
      const subM = block.match(/class="apsubtitle"[^>]*>\s*([^<]+?)\s*</i);
      if (subM) name = decodeEntities(subM[1]).replace(/\s+/g, " ").trim();
    }
    if (!name) continue;

    const brandM = block.match(/class="ptitle"[^>]*>\s*([^<]+?)\s*</i);
    const brand = brandM
      ? decodeEntities(brandM[1]).replace(/\s+/g, " ").trim()
      : "";
    if (brand && !new RegExp(`\\b${escapeRe(brand)}\\b`, "i").test(name)) {
      name = `${brand} ${name}`.trim();
    }

    seen.add(external_id);
    offers.push({
      external_id,
      name,
      price_gs,
      url,
      image_url: extractHtmlImageUrl(block, BASE),
      in_stock: true,
    });
  }
  return offers;
}

/** @param {string} s */
function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * @param {string} query
 * @returns {Promise<Offer[]>}
 */
export async function searchSalemma(query) {
  const q = encodeURIComponent(String(query || "").trim());
  if (!q) return [];
  const html = await fetchHtml(`${BASE}/buscar?q=${q}`);
  return parseSalemmaHtml(html);
}
