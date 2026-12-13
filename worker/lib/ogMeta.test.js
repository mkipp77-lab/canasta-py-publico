import assert from "node:assert/strict";
import { test } from "node:test";
import {
  absoluteOgImage,
  canonicalCompareUrl,
  injectOgMeta,
  parseCompareParam,
  resolveCompareOg,
  rememberCompareOg,
  DEFAULT_OG_IMAGE,
} from "./ogMeta.js";

test("parseCompareParam detects explore vs product", () => {
  assert.deepEqual(parseCompareParam("stock:0161556"), {
    kind: "explore",
    store_id: "stock",
    external_id: "0161556",
  });
  assert.deepEqual(parseCompareParam("leche-entera-1l"), {
    kind: "product",
    slug: "leche-entera-1l",
  });
  assert.equal(parseCompareParam(""), null);
  assert.equal(parseCompareParam(":::"), null);
});

test("absoluteOgImage upgrades http and rejects junk", () => {
  assert.equal(
    absoluteOgImage("http://stock.com.py/images/thumbs/x.png"),
    "https://stock.com.py/images/thumbs/x.png",
  );
  assert.equal(
    absoluteOgImage("/img/og-share.jpg"),
    "https://canastapy.com/img/og-share.jpg",
  );
  assert.equal(absoluteOgImage("javascript:alert(1)"), null);
  assert.equal(absoluteOgImage(""), null);
});

test("canonicalCompareUrl keeps q + compare on canastapy.com", () => {
  const u = canonicalCompareUrl(
    "http://www.canastapy.com/?utm=1&q=tomate&compare=stock:1&foo=bar",
  );
  assert.equal(u, "https://canastapy.com/?q=tomate&compare=stock%3A1");
});

test("injectOgMeta replaces title, og, twitter, canonical", () => {
  const html = `<!DOCTYPE html><html><head>
    <title>Old</title>
    <meta name="description" content="old desc" />
    <meta property="og:url" content="https://canastapy.com/" />
    <meta property="og:title" content="Old" />
    <meta property="og:description" content="old" />
    <meta property="og:image" content="https://canastapy.com/img/og-share.jpg?v=4" />
    <meta property="og:image:secure_url" content="https://canastapy.com/img/og-share.jpg?v=4" />
    <meta property="og:image:alt" content="Old" />
    <meta name="twitter:card" content="summary" />
    <meta name="twitter:title" content="Old" />
    <meta name="twitter:description" content="old" />
    <meta name="twitter:image" content="https://canastapy.com/img/og-share.jpg?v=4" />
    <link rel="canonical" href="https://canastapy.com/" />
  </head><body></body></html>`;

  const out = injectOgMeta(html, {
    title: 'Tomate "Santa Cruz" kg',
    description: "Compará precios de Tomate.",
    image: "https://cdn.example.com/tomate.jpg",
    url: "https://canastapy.com/?q=tomate&compare=stock%3A1",
  });

  assert.match(out, /<title>Tomate &quot;Santa Cruz&quot; kg<\/title>/);
  assert.match(out, /property="og:title" content="Tomate &quot;Santa Cruz&quot; kg"/);
  assert.match(out, /property="og:image" content="https:\/\/cdn\.example\.com\/tomate\.jpg"/);
  assert.match(out, /name="twitter:card" content="summary_large_image"/);
  assert.match(out, /name="twitter:image" content="https:\/\/cdn\.example\.com\/tomate\.jpg"/);
  assert.match(
    out,
    /rel="canonical" href="https:\/\/canastapy\.com\/\?q=tomate&amp;compare=stock%3A1"/,
  );
  assert.doesNotMatch(out, /content="Old"/);
});

test("extractShareOgFields prefers explicit fields then snapshot", async () => {
  const { extractShareOgFields } = await import("./ogMeta.js");
  const fromExplicit = extractShareOgFields("stock:99", {
    title: "Explicit",
    image: "http://cdn.example.com/a.jpg",
  });
  assert.equal(fromExplicit.title, "Explicit");
  assert.equal(fromExplicit.image, "https://cdn.example.com/a.jpg");

  const fromSnap = extractShareOgFields("stock:99", {
    snapshot: {
      compare: {
        product_name: "TOMATE KG",
        matches: [
          {
            is_source: true,
            store_id: "stock",
            external_id: "99",
            name: "TOMATE KG",
            image_url: "https://stock.com.py/img/t.jpg",
          },
        ],
      },
    },
  });
  assert.equal(fromSnap.title, "TOMATE KG");
  assert.equal(fromSnap.image, "https://stock.com.py/img/t.jpg");
});

test("resolveCompareOg uses canasta catalog name and default image", async () => {
  const meta = await resolveCompareOg({}, {
    compare: "leche-entera-1l",
    requestUrl: "https://canastapy.com/?compare=leche-entera-1l",
  });
  assert.match(meta.title, /Leche entera/i);
  assert.equal(meta.image, DEFAULT_OG_IMAGE);
  assert.equal(meta.url, "https://canastapy.com/?compare=leche-entera-1l");
  assert.match(meta.description, /Leche entera/i);
});

test("resolveCompareOg reads explore candidate from KV cache", async () => {
  const store = new Map();
  const env = {
    SEARCH_CACHE: {
      async get(key, type) {
        const v = store.get(key);
        if (v == null) return null;
        return type === "json" ? JSON.parse(v) : v;
      },
      async put(key, value) {
        store.set(key, value);
      },
    },
  };

  // Mirror searchCache key shape: sc:explore-v5:q=tomate
  await env.SEARCH_CACHE.put(
    "sc:explore-v5:q=tomate",
    JSON.stringify({
      candidates: [
        {
          id: "stock:99",
          store_id: "stock",
          external_id: "99",
          name: "TOMATE SANTA CRUZ KG",
          image_url: "http://stock.com.py/images/thumbs/tomate.png",
        },
      ],
    }),
  );

  const meta = await resolveCompareOg(env, {
    compare: "stock:99",
    q: "tomate",
    requestUrl: "https://canastapy.com/?q=tomate&compare=stock:99",
  });
  assert.equal(meta.title, "TOMATE SANTA CRUZ KG");
  assert.equal(meta.image, "https://stock.com.py/images/thumbs/tomate.png");
});

test("rememberCompareOg then resolve without explore cache", async () => {
  const store = new Map();
  const env = {
    SEARCH_CACHE: {
      async get(key) {
        return store.get(key) ?? null;
      },
      async put(key, value) {
        store.set(key, value);
      },
    },
  };

  await rememberCompareOg(env, {
    key: "biggie:abc",
    title: "Coca Cola 2L",
    image: "https://biggie.com.py/img/coke.jpg",
  });

  const meta = await resolveCompareOg(env, {
    compare: "biggie:abc",
    requestUrl: "https://canastapy.com/?compare=biggie:abc",
  });
  assert.equal(meta.title, "Coca Cola 2L");
  assert.equal(meta.image, "https://biggie.com.py/img/coke.jpg");
});
