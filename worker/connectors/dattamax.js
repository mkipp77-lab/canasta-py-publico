import { parseGs, decodeEntities } from "../lib/price.js";
import { fetchHtml } from "../lib/httpFetch.js";
import { safeHttpUrl, extractHtmlImageUrl } from "../lib/sanitize.js";

/**
 * @typedef {{ external_id: string, name: string, price_gs: number, url: string, image_url?: string|null, in_stock?: boolean }} Offer
 */

/**
 * Current shelf price from a dattamax product card / PDP snippet.
 * On sale: `<del>₲. 8.200</del><ins>₲. 7.600</ins>` — prefer `<ins>`, never
 * the struck-through list price. When `<ins>` is an empty placeholder, fall
 * back to the first guaraní amount outside `<del>`.
 * @param {string} block
 * @returns {number|null}
 */
export function extractDattamaxPrice(block) {
  const insChunks = [...block.matchAll(/<ins\b[^>]*>([\s\S]*?)<\/ins>/gi)].map((m) => m[1]);
  for (const chunk of insChunks) {
    const m = chunk.match(/(?:\u20B2|Gs)\s*\.?\s*([\d][\d.]*)/i);
    if (m) {
      const n = parseGs(m[1]);
      if (n) return n;
    }
    const am = chunk.match(/class="[^"]*amount[^"]*">\s*([^<]*)/i);
    if (am && /\d/.test(am[1])) {
      const n = parseGs(am[1]);
      if (n) return n;
    }
  }

  // Drop struck-through / previous prices so we don't pick the list price.
  const withoutDel = block.replace(/<del\b[^>]*>[\s\S]*?<\/del>/gi, " ");
  const priceM = withoutDel.match(/(?:\u20B2|Gs)\s*\.?\s*([\d][\d.]*)/i);
  if (priceM) {
    const n = parseGs(priceM[1]);
    if (n) return n;
  }
  const amountRe = /class="[^"]*amount[^"]*">\s*([^<]*)/gi;
  let am;
  while ((am = amountRe.exec(withoutDel)) !== null) {
    if (/\d/.test(am[1])) {
      const n = parseGs(am[1]);
      if (n) return n;
    }
  }
  return null;
}

/**
 * Shared parser for the "dattamax / ecommercepro" storefront used by several
 * Paraguayan supermarkets (Casa Rica, Areté, San Cayetano, Supermas,
 * Los Jardines). Cards are server-rendered:
 *   <div class="product">
 *     <a href="...-p<ID>" class="ecommercepro-LoopProduct-link"> ... <img alt="NAME">
 *     <span class="price"><del>₲. 8.200</del><ins>₲. 7.600</ins>
 *       <!-- or --><span class="amount">₲. 23.200</span>
 * Prefer `<ins>` sale price; skip `<del>` list price; empty `<ins>` falls back.
 * @param {string} html
 * @param {string} baseUrl
 * @returns {Offer[]}
 */
export function parseDattamaxHtml(html, baseUrl) {
  const offers = [];
  const seen = new Set();
  const blocks = html.split(/class="product"/i).slice(1);
  for (const block of blocks.slice(0, 120)) {
    // Both the "ecommercepro" and WooCommerce skins of this platform.
    if (!/(?:ecommercepro|woocommerce)-LoopProduct-link|ecommercepro-loop-product__title/i.test(block)) {
      continue;
    }
    const hrefM = block.match(/href="([^"]+-p\d+)"/i);
    if (!hrefM) continue;
    const idM =
      block.match(/data-product_id="(\d+)"/i) || hrefM[1].match(/-p(\d+)/i);
    if (!idM) continue;

    const price_gs = extractDattamaxPrice(block);
    if (!price_gs) continue;

    const nameM =
      block.match(/class="ecommercepro-loop-product__title">\s*([^<]+)/i) ||
      block.match(/class="(?:ecommercepro|woocommerce)-LoopProduct-link"[^>]*title="([^"]+)"/i) ||
      block.match(/<img[^>]*\balt="([^"]+)"/i);
    if (!nameM) continue;
    const name = decodeEntities(nameM[1]).replace(/\s+/g, " ").trim();
    if (!name) continue;

    let href = hrefM[1];
    if (href.startsWith("/")) href = `${baseUrl}${href}`;
    else if (!/^https?:/i.test(href)) href = `${baseUrl}/${href}`;
    const url = safeHttpUrl(href);
    if (!url) continue;

    const key = String(idM[1]);
    if (seen.has(key)) continue;
    seen.add(key);

    offers.push({
      external_id: key,
      name,
      price_gs,
      url,
      image_url: extractHtmlImageUrl(block, baseUrl),
      in_stock: true,
    });
  }
  return offers;
}

/**
 * Build a search function bound to a dattamax storefront base URL.
 * @param {string} baseUrl e.g. "https://www.arete.com.py"
 */
export function makeDattamaxSearch(baseUrl) {
  return async function search(query) {
    const q = encodeURIComponent(String(query || "").trim());
    if (!q) return [];
    try {
      const html = await fetchHtml(`${baseUrl}/productos?q=${q}`);
      return parseDattamaxHtml(html, baseUrl);
    } catch (e) {
      // The ecommercepro platform returns HTTP 404 (with a product-less page)
      // for searches with no results; treat that as an empty result set.
      if (e && e.status === 404) return [];
      throw e;
    }
  };
}

export const searchArete = makeDattamaxSearch("https://www.arete.com.py");
export const searchSanCayetano = makeDattamaxSearch("https://www.sancayetano.com.py");
export const searchSupermas = makeDattamaxSearch("https://www.supermas.com.py");
export const searchLosJardines = makeDattamaxSearch("https://www.losjardinesonline.com.py");
