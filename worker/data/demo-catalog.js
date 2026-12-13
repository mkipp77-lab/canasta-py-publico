/**
 * Demo / seed catalog for local and INGEST_DEMO_MODE.
 * Prices are illustrative (Gs) so the UI works before live connectors are wired.
 * Replace via ingest from real stores when ready.
 */

export const DEMO_PRODUCTS = [
  {
    slug: "leche-entera-1l",
    name: "Leche entera 1 L",
    brand: "Generica",
    size_label: "1 L",
    category: "lacteos",
    prices: {
      superseis: { price_gs: 7500, url: "https://www.superseis.com.py/", external_id: "demo-leche-ss" },
      stock: { price_gs: 7800, url: "https://stock.com.py/", external_id: "demo-leche-st" },
      casarica: { price_gs: 7200, url: "https://www.casarica.com.py/", external_id: "demo-leche-cr" },
    },
  },
  {
    slug: "arroz-tipo1-5kg",
    name: "Arroz tipo 1 5 kg",
    brand: "Generica",
    size_label: "5 kg",
    category: "almacen",
    prices: {
      superseis: { price_gs: 28500, url: "https://www.superseis.com.py/", external_id: "demo-arroz-ss" },
      stock: { price_gs: 27900, url: "https://stock.com.py/", external_id: "demo-arroz-st" },
      casarica: { price_gs: 29200, url: "https://www.casarica.com.py/", external_id: "demo-arroz-cr" },
    },
  },
  {
    slug: "aceite-gira-900ml",
    name: "Aceite de girasol 900 ml",
    brand: "Generica",
    size_label: "900 ml",
    category: "almacen",
    prices: {
      superseis: { price_gs: 12500, url: "https://www.superseis.com.py/", external_id: "demo-aceite-ss" },
      stock: { price_gs: 11900, url: "https://stock.com.py/", external_id: "demo-aceite-st" },
      casarica: { price_gs: 12200, url: "https://www.casarica.com.py/", external_id: "demo-aceite-cr" },
    },
  },
  {
    slug: "yerba-1kg",
    name: "Yerba mate 1 kg",
    brand: "Generica",
    size_label: "1 kg",
    category: "almacen",
    prices: {
      superseis: { price_gs: 18500, url: "https://www.superseis.com.py/", external_id: "demo-yerba-ss" },
      stock: { price_gs: 17900, url: "https://stock.com.py/", external_id: "demo-yerba-st" },
      casarica: { price_gs: 19200, url: "https://www.casarica.com.py/", external_id: "demo-yerba-cr" },
    },
  },
  {
    slug: "harina-000-1kg",
    name: "Harina 000 1 kg",
    brand: "Generica",
    size_label: "1 kg",
    category: "almacen",
    prices: {
      superseis: { price_gs: 6200, url: "https://www.superseis.com.py/", external_id: "demo-harina-ss" },
      stock: { price_gs: 5900, url: "https://stock.com.py/", external_id: "demo-harina-st" },
      casarica: { price_gs: 6100, url: "https://www.casarica.com.py/", external_id: "demo-harina-cr" },
    },
  },
  {
    slug: "azucar-1kg",
    name: "Azúcar común 1 kg",
    brand: "Generica",
    size_label: "1 kg",
    category: "almacen",
    prices: {
      superseis: { price_gs: 5800, url: "https://www.superseis.com.py/", external_id: "demo-azucar-ss" },
      stock: { price_gs: 5600, url: "https://stock.com.py/", external_id: "demo-azucar-st" },
      casarica: { price_gs: 5700, url: "https://www.casarica.com.py/", external_id: "demo-azucar-cr" },
    },
  },
  {
    slug: "fideos-spaghetti-500g",
    name: "Fideos spaghetti 500 g",
    brand: "Generica",
    size_label: "500 g",
    category: "almacen",
    prices: {
      superseis: { price_gs: 4500, url: "https://www.superseis.com.py/", external_id: "demo-fideos-ss" },
      stock: { price_gs: 4300, url: "https://stock.com.py/", external_id: "demo-fideos-st" },
      casarica: { price_gs: 4700, url: "https://www.casarica.com.py/", external_id: "demo-fideos-cr" },
    },
  },
  {
    slug: "huevos-docena",
    name: "Huevos docena",
    brand: "Generica",
    size_label: "12 u",
    category: "frescos",
    prices: {
      superseis: { price_gs: 16500, url: "https://www.superseis.com.py/", external_id: "demo-huevos-ss" },
      stock: { price_gs: 15900, url: "https://stock.com.py/", external_id: "demo-huevos-st" },
      casarica: { price_gs: 16200, url: "https://www.casarica.com.py/", external_id: "demo-huevos-cr" },
    },
  },
  {
    slug: "pan-lactal",
    name: "Pan lactal",
    brand: "Generica",
    size_label: "1 u",
    category: "panaderia",
    prices: {
      superseis: { price_gs: 9800, url: "https://www.superseis.com.py/", external_id: "demo-pan-ss" },
      stock: { price_gs: 9500, url: "https://stock.com.py/", external_id: "demo-pan-st" },
      casarica: { price_gs: 9900, url: "https://www.casarica.com.py/", external_id: "demo-pan-cr" },
    },
  },
  {
    slug: "detergente-1l",
    name: "Detergente líquido 1 L",
    brand: "Generica",
    size_label: "1 L",
    category: "limpieza",
    prices: {
      superseis: { price_gs: 14500, url: "https://www.superseis.com.py/", external_id: "demo-det-ss" },
      stock: { price_gs: 13900, url: "https://stock.com.py/", external_id: "demo-det-st" },
      casarica: { price_gs: 14200, url: "https://www.casarica.com.py/", external_id: "demo-det-cr" },
    },
  },
  {
    slug: "papel-higienico-4u",
    name: "Papel higiénico 4 rollos",
    brand: "Generica",
    size_label: "4 u",
    category: "limpieza",
    prices: {
      superseis: { price_gs: 11200, url: "https://www.superseis.com.py/", external_id: "demo-ph-ss" },
      stock: { price_gs: 10800, url: "https://stock.com.py/", external_id: "demo-ph-st" },
      casarica: { price_gs: 11500, url: "https://www.casarica.com.py/", external_id: "demo-ph-cr" },
    },
  },
  {
    slug: "jabon-tocador",
    name: "Jabón de tocador",
    brand: "Generica",
    size_label: "1 u",
    category: "higiene",
    prices: {
      superseis: { price_gs: 3500, url: "https://www.superseis.com.py/", external_id: "demo-jabon-ss" },
      stock: { price_gs: 3200, url: "https://stock.com.py/", external_id: "demo-jabon-st" },
      casarica: { price_gs: 3400, url: "https://www.casarica.com.py/", external_id: "demo-jabon-cr" },
    },
  },
];
