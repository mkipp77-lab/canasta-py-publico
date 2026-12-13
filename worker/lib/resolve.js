import { CANASTA_PRODUCTS } from "../data/canasta.js";
import { normalizeText } from "./price.js";

/**
 * Resolve a free-text query to the best canasta slug (or null).
 * @param {string} q
 * @returns {{ slug: string, name: string, score: number }|null}
 */
export function resolveCanastaSlug(q) {
  const term = normalizeText(q);
  if (!term || term.length < 2) return null;
  const termSlug = term.replace(/\s+/g, "-");
  const termTokens = term.split(" ").filter((t) => t.length > 1);

  let best = null;
  for (const p of CANASTA_PRODUCTS) {
    const nameN = normalizeText(p.name);
    const hay = normalizeText(
      [p.slug.replace(/-/g, " "), p.name, p.search, p.match, p.brand || ""].join(" "),
    );
    let score = 0;
    if (p.slug === termSlug) score = 120;
    else if (p.slug.startsWith(`${termSlug}-`) || p.slug === `${termSlug}-1kg`) score = 100;
    else if (nameN.startsWith(term)) score = 95;
    else if (hay.includes(term)) score = 70 + Math.min(term.length, 15);
    else {
      if (!termTokens.length) continue;
      const hits = termTokens.filter((t) => hay.includes(t)).length;
      score = (hits / termTokens.length) * 55;
    }

    // Prefer plain "tomate" / "papa" over extracto/puré/congelado when query has no qualifier
    if (
      !/\b(extracto|pure|triturado|salsa|congelad|descremad)\b/.test(term) &&
      /\b(extracto|pure|triturado|salsa|congelad)\b/.test(hay)
    ) {
      score -= 40;
    }

    if (score < 35) continue;
    if (!best || score > best.score) {
      best = { slug: p.slug, name: p.name, score };
    }
  }
  return best;
}

/**
 * Public catalog (no prices) for autocomplete / resolution.
 */
export function listCanastaCatalog() {
  return CANASTA_PRODUCTS.map((p) => ({
    slug: p.slug,
    name: p.name,
    brand: p.brand || null,
    size_label: p.size_label,
    category: p.category,
  }));
}
