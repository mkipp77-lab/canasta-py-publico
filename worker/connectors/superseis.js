import { parseGs, decodeEntities } from "../lib/price.js";
import { fetchHtml } from "../lib/httpFetch.js";
import { safeHttpUrl, extractHtmlImageUrl } from "../lib/sanitize.js";

/**
 * @typedef {{ external_id: string, name: string, price_gs: number, url: string, image_url?: string|null, in_stock?: boolean }} Offer
 */

/**
 * @param {string} html
 * @returns {Offer[]}
 */
export function parseSuperseisHtml(html) {
  const offers = [];
  const blocks = html.split(/class="product-thumb"/i).slice(1);
  for (const block of blocks) {
    const idM = block.match(/data-product-id="(\d+)"/i);
    const priceM = block.match(/data-product-price="([^"]+)"/i);
    const nameM =
      block.match(/data-product-name="([^"]+)"/i) ||
      block.match(/alt="([^"]+)"/i);
    const hrefM = block.match(/href="(https?:\/\/[^"]*\/product\/[^"]+)"/i);
    if (!idM || !priceM || !nameM || !hrefM) continue;
    const price_gs = parseGs(priceM[1]);
    const url = safeHttpUrl(hrefM[1]);
    if (!price_gs || !url) continue;
    offers.push({
      external_id: idM[1],
      name: decodeEntities(nameM[1]),
      price_gs,
      url,
      image_url: extractHtmlImageUrl(block, "https://www.superseis.com.py"),
      in_stock: true,
    });
  }
  return offers;
}

/**
 * @param {string} query
 * @returns {Promise<Offer[]>}
 */
export async function searchSuperseis(query) {
  const q = encodeURIComponent(String(query || "").trim());
  if (!q) return [];
  const html = await fetchHtml(`https://www.superseis.com.py/search?search=${q}`);
  return parseSuperseisHtml(html);
}
