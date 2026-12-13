import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCompareFromExplore } from "./exploreCompare.js";
import { sanitizeOfferRef, offerRefKey } from "./productLinks.js";

test("sanitizeOfferRef requires store + external id", () => {
  assert.equal(sanitizeOfferRef({ store_id: "stock", name: "x" }), null);
  const ok = sanitizeOfferRef({
    store_id: "stock",
    external_id: "123",
    name: "TOMATE SANTA CRUZ KG",
    price_gs: 14950,
  });
  assert.equal(ok.store_id, "stock");
  assert.equal(ok.external_id, "123");
  assert.equal(offerRefKey("stock", "123"), "stock:123");
});

test("buildCompareFromExplore picks one candidate per other store", async () => {
  const source = {
    id: "supermas:1",
    store_id: "supermas",
    store_name: "Supermas",
    external_id: "1",
    name: "TOMATE SANTA CRUZ KG",
    price_gs: 12600,
  };
  const candidates = [
    source,
    {
      id: "stock:2",
      store_id: "stock",
      store_name: "Stock",
      external_id: "2",
      name: "TOMATE SANTA CRUZ POR KILO",
      price_gs: 14950,
    },
    {
      id: "stock:3",
      store_id: "stock",
      store_name: "Stock",
      external_id: "3",
      name: "TOMATE CHERRY X KG",
      price_gs: 20000,
    },
    {
      id: "biggie:4",
      store_id: "biggie",
      store_name: "Biggie",
      external_id: "4",
      name: "Tomate perita-santacruz x kg.",
      price_gs: 14950,
    },
  ];
  const detail = await buildCompareFromExplore(source.name, candidates, source, []);
  assert.equal(detail.paradigm, "explore_compare");
  assert.ok(detail.matches.some((m) => m.is_source));
  const stock = detail.matches.find((m) => m.store_id === "stock");
  assert.ok(stock);
  assert.match(stock.name, /SANTA CRUZ/i);
  assert.ok(detail.matches.some((m) => m.store_id === "biggie"));
});

test("buildCompareFromExplore promotes confirmed links", async () => {
  const source = {
    id: "superseis:a",
    store_id: "superseis",
    external_id: "a",
    name: "Yogurt Los Colonos Sin Lactosa Arandano 190 ml",
    price_gs: 3500,
  };
  const detail = await buildCompareFromExplore(
    source.name,
    [source],
    source,
    [
      {
        store_id: "stock",
        external_id: "b",
        name: "YOGHURT S/LACT ARANDANO LOS COLONOS 190G",
        price_gs: 3500,
      },
    ],
  );
  const stock = detail.matches.find((m) => m.store_id === "stock");
  assert.ok(stock);
  assert.equal(stock.confirmed, true);
  assert.equal(stock.match_via, "user_link");
});

test("buildCompareFromExplore does not match bicarbonato for charcoal seed", async () => {
  const source = {
    id: "stock:c1",
    store_id: "stock",
    store_name: "Stock",
    external_id: "c1",
    name: "CARBON VEGETAL X KG",
    price_gs: 4500,
  };
  const candidates = [
    source,
    {
      id: "biggie:b1",
      store_id: "biggie",
      store_name: "Biggie",
      external_id: "b1",
      name: "BICARBONATO DE SODIO ARCOR 500G",
      price_gs: 8900,
    },
    {
      id: "biggie:b2",
      store_id: "biggie",
      store_name: "Biggie",
      external_id: "b2",
      name: "CARBON VEGETAL POR KILO",
      price_gs: 4800,
    },
    {
      id: "supermas:s1",
      store_id: "supermas",
      store_name: "Supermas",
      external_id: "s1",
      name: "BICARBONATO LA PARAGUAYA 1KG",
      price_gs: 9500,
    },
  ];
  const detail = await buildCompareFromExplore(source.name, candidates, source, []);
  assert.ok(detail.matches.every((m) => !/bicarbonat/i.test(String(m.name || ""))));
  assert.ok(detail.suggestions.every((s) => !/bicarbonat/i.test(String(s.name || ""))));
  const biggie = detail.matches.find((m) => m.store_id === "biggie");
  assert.ok(biggie);
  assert.match(String(biggie.name), /carbon/i);
  assert.ok(!detail.matches.some((m) => m.store_id === "supermas"));
});

test("buildCompareFromExplore does not match salsa for sal seed", async () => {
  const source = {
    id: "arete:1",
    store_id: "arete",
    external_id: "1",
    name: "SAL FINA CELUSAL 1KG",
    price_gs: 4000,
  };
  const candidates = [
    source,
    {
      id: "stock:2",
      store_id: "stock",
      external_id: "2",
      name: "SALSA DE TOMATE HELLMANNS 340G",
      price_gs: 7500,
    },
    {
      id: "stock:3",
      store_id: "stock",
      external_id: "3",
      name: "SAL FINA DOS ANCLAS 1KG",
      price_gs: 4200,
    },
    {
      id: "stock:4",
      store_id: "stock",
      external_id: "4",
      name: "SAL FINA CELUSAL 1KG",
      price_gs: 4100,
    },
  ];
  const detail = await buildCompareFromExplore(source.name, candidates, source, []);
  assert.ok(detail.matches.every((m) => !/\bsalsa\b/i.test(String(m.name || ""))));
  const stock = detail.matches.find((m) => m.store_id === "stock");
  assert.ok(stock);
  assert.match(String(stock.name), /CELUSAL/i);
  assert.ok(!/DOS ANCLAS/i.test(String(stock.name)));
});

test("buildCompareFromExplore does not match canned pelado for fresh tomate kg", async () => {
  const source = {
    id: "losjardines:32996",
    store_id: "losjardines",
    store_name: "losjardines",
    external_id: "32996",
    name: "TOMATE PERITA X KG**.-",
    price_gs: 14950,
  };
  const candidates = [
    source,
    {
      id: "arete:127557",
      store_id: "arete",
      store_name: "Areté",
      external_id: "127557",
      name: "TOMATE PELADO PERITA ARCOR 400GR.",
      price_gs: 7650,
    },
    {
      id: "fortis:14853",
      store_id: "fortis",
      store_name: "Fortis",
      external_id: "14853",
      name: "Tomate perita pelado arcor 400gr",
      price_gs: 8150,
    },
    {
      id: "stock:99",
      store_id: "stock",
      store_name: "Stock",
      external_id: "99",
      name: "TOMATE PERITA POR KILO",
      price_gs: 13900,
    },
  ];
  const detail = await buildCompareFromExplore(source.name, candidates, source, []);
  assert.ok(detail.matches.every((m) => !/pelado/i.test(String(m.name || ""))));
  assert.ok(detail.suggestions.every((s) => !/pelado/i.test(String(s.name || ""))));
  const stock = detail.matches.find((m) => m.store_id === "stock");
  assert.ok(stock);
  assert.match(String(stock.name), /PERITA/i);
  assert.ok(!detail.matches.some((m) => m.store_id === "arete"));
  assert.ok(!detail.matches.some((m) => m.store_id === "fortis"));
});

test("revalidateComparePayload drops canned matches from stale share", async () => {
  const { revalidateComparePayload } = await import("./exploreCompare.js");
  const cleaned = revalidateComparePayload({
    product_name: "TOMATE PERITA X KG**.-",
    matches: [
      {
        store_id: "losjardines",
        external_id: "32996",
        name: "TOMATE PERITA X KG**.-",
        price_gs: 14950,
        is_source: true,
        confirmed: true,
      },
      {
        store_id: "arete",
        external_id: "127557",
        name: "TOMATE PELADO PERITA ARCOR 400GR.",
        price_gs: 7650,
        provisional: true,
        match_score: 1,
      },
    ],
    suggestions: [
      {
        store_id: "arete",
        external_id: "127557",
        name: "TOMATE PELADO PERITA ARCOR 400GR.",
        price_gs: 7650,
        match_score: 1,
      },
    ],
    best_price_gs: 7650,
    worst_price_gs: 14950,
    savings_gs: 7300,
  });
  assert.equal(cleaned.matches.length, 1);
  assert.equal(cleaned.suggestions.length, 0);
  assert.equal(cleaned.best_price_gs, 14950);
  assert.equal(cleaned.worst_price_gs, 14950);
  assert.equal(cleaned.savings_gs, 0);
});

test("buildCompareFromExplore prefers La Serenísima over cheaper Lactolanda", async () => {
  const source = {
    id: "stock:293367",
    store_id: "stock",
    store_name: "Stock",
    external_id: "293367",
    name: "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT",
    price_gs: 10000,
  };
  const candidates = [
    source,
    {
      id: "arete:87316",
      store_id: "arete",
      store_name: "Areté",
      external_id: "87316",
      name: "LECHE LACTOLANDA SEMIDESC. S/ LACTOSA UAT 1L",
      price_gs: 7900,
    },
    {
      id: "arete:191318",
      store_id: "arete",
      store_name: "Areté",
      external_id: "191318",
      name: "LECHE LA SERENISIMA DESLACTOSADA EN BOTELLA 1LT.",
      price_gs: 10050,
    },
    {
      id: "salemma:20483",
      store_id: "salemma",
      store_name: "Salemma",
      external_id: "20483",
      name: "LA SERENISIMA LECHE LA SEREN DESLACTOSADA 0% BT X 1 LT",
      price_gs: 15000,
    },
  ];
  const detail = await buildCompareFromExplore(source.name, candidates, source, []);
  const arete = detail.matches.find((m) => m.store_id === "arete");
  assert.ok(arete, "arete should match");
  assert.match(String(arete.name), /SERENISIMA/i);
  assert.ok(!/LACTOLANDA/i.test(String(arete.name)));
  const salemma = detail.matches.find((m) => m.store_id === "salemma");
  assert.ok(salemma);
  assert.match(String(salemma.name), /SEREN/i);
});

test("buildCompareFromExplore drops other brands when seed brand is known", async () => {
  const source = {
    id: "stock:293367",
    store_id: "stock",
    store_name: "Stock",
    external_id: "293367",
    name: "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT",
    price_gs: 10000,
  };
  const candidates = [
    source,
    {
      id: "sancayetano:16627",
      store_id: "sancayetano",
      store_name: "San Cayetano",
      external_id: "16627",
      name: "LECHE LARGA VIDA SIN LACTOSA LA PRADERA 1L SACHET",
      price_gs: 8100,
    },
    {
      id: "losjardines:172905",
      store_id: "losjardines",
      store_name: "Los Jardines",
      external_id: "172905",
      name: "LECHE SIN LACTOSA LA PRADERA LARGA VIDA SACHET 1L",
      price_gs: 8450,
    },
  ];
  const detail = await buildCompareFromExplore(source.name, candidates, source, []);
  assert.ok(!detail.matches.some((m) => m.store_id === "sancayetano"));
  assert.ok(!detail.matches.some((m) => m.store_id === "losjardines"));
  assert.ok(!detail.suggestions.some((s) => /PRADERA/i.test(String(s.name || ""))));
});

test("revalidateComparePayload drops cross-brand milk provisionals", async () => {
  const { revalidateComparePayload } = await import("./exploreCompare.js");
  const cleaned = revalidateComparePayload({
    product_name: "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT",
    matches: [
      {
        store_id: "stock",
        external_id: "293367",
        name: "LECHE UAT DESLACTOSADA LA SERENISIMA 1L BOT",
        price_gs: 10000,
        is_source: true,
        confirmed: true,
      },
      {
        store_id: "arete",
        external_id: "87316",
        name: "LECHE LACTOLANDA SEMIDESC. S/ LACTOSA UAT 1L",
        price_gs: 7900,
        provisional: true,
        match_score: 0.57,
      },
    ],
    suggestions: [
      {
        store_id: "arete",
        external_id: "191318",
        name: "LECHE LA SERENISIMA DESLACTOSADA EN BOTELLA 1LT.",
        price_gs: 10050,
        match_score: 0.57,
      },
      {
        store_id: "salemma",
        external_id: "20483",
        name: "LA SERENISIMA LECHE LA SEREN DESLACTOSADA 0% BT X 1 LT",
        price_gs: 15000,
        match_score: 0.57,
      },
    ],
  });
  assert.ok(cleaned.matches.every((m) => !/LACTOLANDA/i.test(String(m.name || ""))));
  const arete = cleaned.matches.find((m) => m.store_id === "arete");
  assert.ok(arete);
  assert.match(String(arete.name), /SERENISIMA/i);
  assert.ok(cleaned.matches.some((m) => m.store_id === "salemma"));
});
