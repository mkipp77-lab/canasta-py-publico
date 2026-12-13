import { parseGs, decodeEntities } from "../lib/price.js";
import { fetchHtml } from "../lib/httpFetch.js";
import { safeHttpUrl, extractHtmlImageUrl } from "../lib/sanitize.js";

/**
 * @typedef {{ external_id: string, name: string, price_gs: number, url: string, image_url?: string|null, in_stock?: boolean }} Offer
 */

/**
 * Fortis is a Rails/Turbo store. Cards are server-rendered. Fortis is a
 * wholesaler that shows both a bulk price ("a partir de N") and a single-unit
 * price ("Unitario ₲ ..."). We use the Unitario price so comparisons stay fair
 * against retail supermarkets.
 * @param {string} html
 * @returns {Offer[]}
 */
export function parseFortisHtml(html) {
  const offers = [];
  const blocks = html.split(/data-product-id="/i).slice(1);
  for (const block of blocks) {
    const idM = block.match(/^(\d+)/);
    const linkM = block.match(
      /href="(\/producto\/[^"]+)"[^>]*class="[^"]*text-dark[^"]*"\s*>\s*([^<]+?)\s*<\/a>/i,
    );
    if (!idM || !linkM) continue;

    const specsM = block.match(
      /class="product-specs[^"]*"[^>]*>\s*([^<]+?)\s*</i,
    );
    const size = specsM ? decodeEntities(specsM[1]).replace(/\s+/g, " ").trim() : "";

    // Prefer the single-unit price; fall back to the first guaraní amount.
    const unitM = block.match(/Unitario[^\d]*([\d.\s]+)/i);
    const anyM = unitM || block.match(/\u20B2[^\d]*([\d.\s]+)/);
    if (!anyM) continue;
    const price_gs = parseGs(anyM[1]);
    if (!price_gs) continue;

    let href = linkM[1];
    if (href.startsWith("/")) href = `https://www.fortis.com.py${href}`;
    const url = safeHttpUrl(href);
    if (!url) continue;

    let name = decodeEntities(linkM[2]).replace(/\s+/g, " ").trim();
    if (size && !new RegExp(size.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(name)) {
      name = `${name} ${size}`.trim();
    }
    if (!name) continue;

    offers.push({
      external_id: idM[1],
      name,
      price_gs,
      url,
      image_url: extractHtmlImageUrl(block, "https://www.fortis.com.py"),
      in_stock: true,
    });
  }
  return offers;
}

/**
 * @param {string} query
 * @returns {Promise<Offer[]>}
 */
export async function searchFortis(query) {
  const q = encodeURIComponent(String(query || "").trim());
  if (!q) return [];
  const html = await fetchHtml(`https://www.fortis.com.py/busqueda?query=${q}`);
  return parseFortisHtml(html);
}
