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
export function parseStockHtml(html) {
  const offers = [];
  const blocks = html.split(/class="product-item\s+product/i).slice(1);
  for (const block of blocks) {
    const idM = block.match(/^(\d+)/);
    const priceM = block.match(/class=['"]price-label['"]>\s*([\d.\s]+)/i);
    const linkM = block.match(
      /class="product-title-link"[^>]*href="([^"]+)"[^>]*>([^<]+)</i,
    );
    if (!idM || !priceM || !linkM) continue;
    const price_gs = parseGs(priceM[1]);
    let href = linkM[1];
    if (href.startsWith("/")) href = `https://stock.com.py${href}`;
    const url = safeHttpUrl(href);
    if (!price_gs || !url) continue;
    const outOfStock = false;
    offers.push({
      external_id: idM[1],
      name: decodeEntities(linkM[2]).replace(/\s+/g, " ").trim(),
      price_gs,
      url,
      image_url: extractHtmlImageUrl(block, "https://stock.com.py"),
      in_stock: !outOfStock,
    });
  }
  return offers;
}

/**
 * @param {string} query
 * @returns {Promise<Offer[]>}
 */
export async function searchStock(query) {
  const q = encodeURIComponent(String(query || "").trim());
  if (!q) return [];
  const html = await fetchHtml(`https://stock.com.py/search.aspx?searchterms=${q}`);
  return parseStockHtml(html);
}
