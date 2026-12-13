/** @param {string} value */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Allow only http(s) URLs for outbound store links. */
export function safeHttpUrl(value) {
  try {
    const u = new URL(String(value ?? ""));
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

const IMG_SKIP =
  /prod-error|placeholder|blank\.|spacer|lazy\.gif|loading\.gif|data:image\/svg|no-seleccionado|salemma-card/i;

/**
 * @param {string} raw
 * @param {string|null} baseUrl
 * @returns {string|null}
 */
function resolveImageCandidate(raw, baseUrl) {
  let src = String(raw || "")
    .replace(/&amp;/gi, "&")
    .trim();
  if (!src || src.startsWith("data:") || IMG_SKIP.test(src)) return null;
  if (src.startsWith("//")) src = `https:${src}`;
  // Absolute http(s) already OK; otherwise resolve against store base
  // (covers "/path", "userfiles/...", "./x", etc.).
  if (!/^https?:\/\//i.test(src)) {
    if (!baseUrl) return null;
    try {
      src = new URL(src, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`).toString();
    } catch {
      return null;
    }
  }
  return safeHttpUrl(src);
}

/**
 * First usable product image URL from a storefront HTML card.
 * Prefers data-src / data-lazy-src (lazy) over src; walks every <img>
 * so placeholders like Stock's prod-error.png do not hide a later real photo.
 * @param {string} htmlFragment
 * @param {string|null} [baseUrl]
 * @returns {string|null}
 */
export function extractHtmlImageUrl(htmlFragment, baseUrl = null) {
  const block = String(htmlFragment || "");
  const imgTagRe = /<img\b[^>]*>/gi;
  let tag;
  while ((tag = imgTagRe.exec(block)) !== null) {
    const attrs = tag[0];
    const candidates = [
      attrs.match(/\bdata-src=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bdata-lazy-src=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bdata-original=["']([^"']+)["']/i)?.[1],
      attrs.match(/\bsrcset=["']([^"'\s,]+)/i)?.[1],
      attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1],
    ];
    for (const c of candidates) {
      const safe = resolveImageCandidate(c, baseUrl);
      if (safe) return safe;
    }
  }
  return null;
}

/**
 * Allowed hostnames (and suffixes) per store_id for user-confirmed offer URLs.
 * Prevents confirm from persisting phishing / off-site links as canonical prices.
 * @type {Record<string, string[]>}
 */
export const STORE_URL_HOSTS = {
  superseis: ["superseis.com.py"],
  stock: ["stock.com.py"],
  casarica: ["casarica.com.py"],
  fortis: ["fortis.com.py"],
  arete: ["arete.com.py"],
  sancayetano: ["sancayetano.com.py"],
  supermas: ["supermas.com.py"],
  losjardines: ["losjardinesonline.com.py"],
  biggie: ["biggie.com.py", "app.biggie.com.py"],
  salemma: ["salemmaonline.com.py"],
};

/**
 * @param {string} hostname
 * @param {string} allowed
 */
function hostMatches(hostname, allowed) {
  const h = hostname.toLowerCase();
  const a = allowed.toLowerCase();
  return h === a || h.endsWith(`.${a}`);
}

/**
 * http(s) URL that belongs to the given supermarket store_id.
 * @param {string} storeId
 * @param {unknown} value
 * @returns {string|null}
 */
export function safeStoreOfferUrl(storeId, value) {
  const url = safeHttpUrl(value);
  if (!url) return null;
  const allowed = STORE_URL_HOSTS[String(storeId || "")];
  if (!allowed?.length) return null;
  try {
    const u = new URL(url);
    if (u.username || u.password) return null;
    if (!allowed.some((a) => hostMatches(u.hostname, a))) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** Reasonable Gs. bounds for a single grocery SKU (blocks absurd poison prices). */
export const PRICE_GS_MIN = 100;
export const PRICE_GS_MAX = 50_000_000;

/**
 * @param {unknown} value
 * @returns {number|null}
 */
export function sanePriceGs(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < PRICE_GS_MIN || n > PRICE_GS_MAX) return null;
  return n;
}

/** @param {number} gs */
export function formatGs(gs) {
  const n = Number(gs);
  if (!Number.isFinite(n)) return "—";
  return `Gs. ${Math.round(n).toLocaleString("es-PY")}`;
}

/**
 * Sanitize search query: length + strip control chars.
 * @param {string} raw
 * @param {number} [max=80]
 */
export function sanitizeQuery(raw, max = 80) {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .slice(0, max);
  return cleaned;
}

/**
 * @param {string[]} slugs
 * @param {number} [max=40]
 */
export function sanitizeSlugs(slugs, max = 40) {
  if (!Array.isArray(slugs)) return [];
  const out = [];
  const seen = new Set();
  for (const s of slugs) {
    const slug = String(s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .slice(0, 120);
    if (slug.length < 2 || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= max) break;
  }
  return out;
}
