import test from "node:test";
import assert from "node:assert/strict";
import { compactTrendRows } from "./trendsCompact.js";

test("compactTrendRows aggregates day×product into series", () => {
  const products = compactTrendRows([
    {
      slug: "aceite",
      name: "Aceite",
      brand: "X",
      size_label: "900 ml",
      category: "almacen",
      day: "2026-07-17",
      best_price_gs: 18500,
      best_store_id: "casarica",
      best_store_name: "Casa Rica",
      store_count: 2,
      updated_at: "2026-07-17T03:00:00+00:00",
    },
    {
      slug: "aceite",
      name: "Aceite",
      brand: "X",
      size_label: "900 ml",
      category: "almacen",
      day: "2026-07-18",
      best_price_gs: 17900,
      best_store_id: "stock",
      best_store_name: "Stock",
      store_count: 3,
      updated_at: "2026-07-18T03:00:00+00:00",
    },
    {
      slug: "leche",
      name: "Leche",
      brand: "Y",
      day: "2026-07-18",
      best_price_gs: 5000,
      best_store_id: "biggie",
      store_count: 1,
    },
  ]);
  assert.equal(products.length, 2);
  const aceite = products.find((p) => p.slug === "aceite");
  assert.ok(aceite);
  assert.equal(aceite.name, "Aceite");
  assert.equal(aceite.series.length, 2);
  assert.deepEqual(aceite.series[0], { day: "2026-07-17", p: 18500, sid: "casarica", sc: 2 });
  assert.deepEqual(aceite.series[1], { day: "2026-07-18", p: 17900, sid: "stock", sc: 3 });
  assert.equal(aceite.updated_at, "2026-07-18T03:00:00+00:00");
  assert.ok(!JSON.stringify(products).includes("best_store_name"));
  assert.ok(!JSON.stringify(products).includes("best_price_gs"));
});

test("compactTrendRows empty / invalid", () => {
  assert.deepEqual(compactTrendRows([]), []);
  assert.deepEqual(compactTrendRows(null), []);
});
