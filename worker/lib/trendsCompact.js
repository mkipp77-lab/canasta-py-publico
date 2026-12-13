/**
 * Compact flat day×product trend rows into per-product series for /api/trends.
 * Drops repeated metadata and store display names (client has STORE_LABELS).
 */

/**
 * @param {Array<Record<string, unknown>>} rows
 * @returns {Array<Record<string, unknown>>}
 */
export function compactTrendRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  /** @type {Map<string, Record<string, unknown>>} */
  const map = new Map();
  for (const r of rows) {
    const slug = String(r?.slug || "").trim();
    if (!slug) continue;
    let cur = map.get(slug);
    if (!cur) {
      cur = {
        slug,
        name: r.name ?? null,
        brand: r.brand ?? null,
        size_label: r.size_label ?? null,
        category: r.category ?? null,
        product_id: r.product_id ?? null,
        updated_at: r.updated_at ?? null,
        series: [],
      };
      map.set(slug, cur);
    } else {
      if (r.product_id && !cur.product_id) cur.product_id = r.product_id;
      if (r.name && !cur.name) cur.name = r.name;
      if (r.brand && !cur.brand) cur.brand = r.brand;
      if (r.size_label && !cur.size_label) cur.size_label = r.size_label;
      if (r.category && !cur.category) cur.category = r.category;
      if (r.updated_at) cur.updated_at = r.updated_at;
    }
    if (r.day != null && Number.isFinite(Number(r.best_price_gs))) {
      /** @type {Record<string, unknown>} */
      const pt = {
        day: String(r.day).slice(0, 10),
        p: Math.round(Number(r.best_price_gs)),
      };
      if (r.best_store_id != null && String(r.best_store_id)) {
        pt.sid = String(r.best_store_id);
      }
      const sc = Number(r.store_count);
      if (Number.isFinite(sc) && sc > 0) pt.sc = sc;
      /** @type {Array<Record<string, unknown>>} */ (cur.series).push(pt);
    }
  }
  const products = [...map.values()];
  for (const g of products) {
    /** @type {Array<Record<string, unknown>>} */
    const series = /** @type {Array<Record<string, unknown>>} */ (g.series);
    series.sort((a, b) => String(a.day).localeCompare(String(b.day)));
    const last = series[series.length - 1];
    if (!g.updated_at && last?.day) g.updated_at = last.day;
  }
  products.sort((a, b) => String(a.name || a.slug).localeCompare(String(b.name || b.slug)));
  return products;
}
