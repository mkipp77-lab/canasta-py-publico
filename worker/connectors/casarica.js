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
export function parseCasaRicaHtml(html) {
  const offers = [];
  const blocks = html.split(/class="product"/i).slice(1);
  for (const block of blocks.slice(0, 80)) {
    // Skip nav leftovers that aren't product cards
    if (!/ecommercepro-LoopProduct-link|ecommercepro-loop-product__title/i.test(block)) {
      continue;
    }
    const idM =
      block.match(/data-product_id="(\d+)"/i) ||
      block.match(/href="[^"]*-p(\d+)"/i);
    const priceM = block.match(/class="amount">\s*([^<]+)/i);
    const nameM = block.match(
      /class="ecommercepro-loop-product__title">\s*([^<]+)/i,
    );
    const hrefM = block.match(/href="([^"]+-p\d+)"/i);
    if (!idM || !priceM || !nameM || !hrefM) continue;
    const price_gs = parseGs(priceM[1]);
    let href = hrefM[1];
    if (href.startsWith("/")) href = `https://www.casarica.com.py${href}`;
    else if (!/^https?:/i.test(href)) href = `https://www.casarica.com.py/${href}`;
    const url = safeHttpUrl(href);
    if (!price_gs || !url) continue;
    offers.push({
      external_id: idM[1],
      name: decodeEntities(nameM[1]).replace(/\s+/g, " ").trim(),
      price_gs,
      url,
      image_url: extractHtmlImageUrl(block, "https://www.casarica.com.py"),
      in_stock: true,
    });
  }
  return offers;
}

/**
 * @param {string} query
 * @returns {Promise<Offer[]>}
 */
export async function searchCasaRica(query) {
  const q = encodeURIComponent(String(query || "").trim());
  if (!q) return [];
  try {
    const html = await fetchHtml(`https://www.casarica.com.py/catalogo?q=${q}`);
    return parseCasaRicaHtml(html);
  } catch (e) {
    // Casa Rica's /catalogo returns HTTP 404 (with a valid, product-less page)
    // when a search yields no results. Long/noisy queries sometimes get 403.
    // Treat both as "no results" so explore can try shorter variants.
    if (e && (e.status === 404 || e.status === 403)) return [];
    throw e;
  }
}
