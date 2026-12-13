import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isCanastaSlug,
  productsFromTrendRows,
  LIST_REFRESH_BATCH,
  LIST_PROGRESS_BATCH,
  selectCheapestSameNameHits,
  canastaRefreshMeta,
  asuncionDayStartMs,
  asuncionDateString,
  productRefreshLockKey,
  tryAcquireProductRefreshLock,
  releaseProductRefreshLock,
  PRODUCT_REFRESH_LOCK_TTL_SEC,
} from "./listRefresh.js";
import {
  isStrongNameMatch,
  pickCheapestSameNameOffer,
  typeCompatible,
} from "./price.js";

test("isCanastaSlug recognizes alcohol-1l", () => {
  assert.equal(isCanastaSlug("alcohol-1l"), true);
  assert.equal(isCanastaSlug("u-alcohol-etilico"), false);
});

test("canastaRefreshMeta exposes match query for alcohol", () => {
  const meta = canastaRefreshMeta("alcohol-1l");
  assert.ok(meta);
  assert.match(meta.matchQuery, /alcohol/i);
  assert.match(meta.matchQuery, /etilico/i);
});

test("productsFromTrendRows dedupes and sorts oldest first", () => {
  const out = productsFromTrendRows([
    {
      product_id: "a",
      slug: "alcohol-1l",
      name: "Alcohol",
      day: "2026-07-24",
      updated_at: "2026-07-24T12:00:00Z",
    },
    {
      product_id: "b",
      slug: "leche-entera-1l",
      name: "Leche",
      day: "2026-07-24",
      updated_at: "2026-07-15T12:00:00Z",
    },
    {
      product_id: "a",
      slug: "alcohol-1l",
      name: "Alcohol",
      day: "2026-07-10",
      updated_at: "2026-07-10T12:00:00Z",
    },
  ]);
  assert.equal(out.length, 2);
  // latest day row wins per product; then sort oldest-first for refresh priority
  assert.equal(out[0].slug, "leche-entera-1l");
  assert.equal(out[1].slug, "alcohol-1l");
  assert.ok(out[1].updated_at > out[0].updated_at);
});

test("productsFromTrendRows prefers latest day even if its scraped_at is older", () => {
  // Historical day stamps (midnight) must not mask a week-old live scraped_at on today.
  const out = productsFromTrendRows([
    {
      product_id: "h",
      slug: "harina-000-1kg",
      name: "Harina",
      day: "2026-07-23",
      updated_at: "2026-07-23T03:00:00Z",
    },
    {
      product_id: "h",
      slug: "harina-000-1kg",
      name: "Harina",
      day: "2026-07-24",
      updated_at: "2026-07-17T22:21:41Z",
    },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].updated_at, Date.parse("2026-07-17T22:21:41Z"));
  assert.equal(out[0].day, "2026-07-24");
});

test("LIST_REFRESH_BATCH is a small Worker-safe default", () => {
  assert.ok(LIST_REFRESH_BATCH >= 2 && LIST_REFRESH_BATCH <= 8);
});

test("asuncionDayStartMs is midnight Asunción (03:00 UTC)", () => {
  // 2026-07-24 14:00 UTC = 11:00 Asunción → day start 03:00 UTC
  const start = asuncionDayStartMs(Date.parse("2026-07-24T14:00:00Z"));
  assert.equal(start, Date.parse("2026-07-24T03:00:00Z"));
  // Just after Asunción midnight (03:01 UTC) still same day
  assert.equal(
    asuncionDayStartMs(Date.parse("2026-07-24T03:01:00Z")),
    Date.parse("2026-07-24T03:00:00Z"),
  );
  // 02:59 UTC is still previous Asunción day (23:59 local)
  assert.equal(
    asuncionDayStartMs(Date.parse("2026-07-24T02:59:00Z")),
    Date.parse("2026-07-23T03:00:00Z"),
  );
});

test("asuncionDateString follows Asunción calendar day", () => {
  assert.equal(asuncionDateString(Date.parse("2026-07-24T14:00:00Z")), "2026-07-24");
  assert.equal(asuncionDateString(Date.parse("2026-07-24T02:59:00Z")), "2026-07-23");
  assert.equal(asuncionDateString(Date.parse("2026-07-24T03:00:00Z")), "2026-07-24");
});

test("typeCompatible rejects alcohol de quemar even for bare alcohol query", () => {
  assert.equal(typeCompatible("alcohol", "Alcohol de Quemar Alcofuego 1L"), false);
  assert.equal(typeCompatible("Alcohol etílico 1 L", "Alcohol de Quemar 1L"), false);
  assert.equal(
    typeCompatible("alcohol etilico 1 litro", "ALCOHOL ETILICO DESINGEL 1L"),
    true,
  );
});

test("isStrongNameMatch requires overlap and rejects wrong alcohol variant", () => {
  assert.equal(
    isStrongNameMatch("alcohol etilico 1 litro", "ALCOHOL ETILICO DESINGEL 70% 1L"),
    true,
  );
  assert.equal(
    isStrongNameMatch("alcohol etilico 1 litro", "Alcohol de Quemar Alcofuego 1L"),
    false,
  );
});

test("pickCheapestSameNameOffer picks cheapest among same-name matches", () => {
  const best = pickCheapestSameNameOffer("alcohol etilico 1 litro", [
    {
      name: "ALCOHOL ETILICO AMITA 1LT",
      price_gs: 18500,
      external_id: "a1",
    },
    {
      name: "Alcohol de Quemar Alcofuego 1L",
      price_gs: 9000,
      external_id: "q1",
    },
    {
      name: "ALCOHOL ETILICO DESINGEL 1L",
      price_gs: 15200,
      external_id: "d1",
    },
  ]);
  assert.ok(best);
  assert.equal(best.external_id, "d1");
  assert.equal(best.price_gs, 15200);
  assert.equal(best.match_via, "cheapest_same_name");
});

test("selectCheapestSameNameHits drops quemar and keeps cheapest etílico", () => {
  const picked = selectCheapestSameNameHits("Alcohol etílico 1 L", [
    {
      name: "Alcohol de Quemar 1L",
      price_gs: 8000,
      external_id: "quemar",
    },
    {
      name: "ALCOHOL ETILICO RECTIFICADO 1LT",
      price_gs: 21000,
      external_id: "hi",
    },
    {
      name: "ALCOHOL ETILICO 70% 1L",
      price_gs: 14900,
      external_id: "lo",
    },
  ]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].external_id, "lo");
  assert.equal(picked[0].price_gs, 14900);
});

test("selectCheapestSameNameHits returns empty when no same-name match", () => {
  const picked = selectCheapestSameNameHits("alcohol etilico 1 litro", [
    { name: "Alcohol de Quemar 1L", price_gs: 8000, external_id: "q" },
    { name: "Lavandina Ayudin 1L", price_gs: 7000, external_id: "l" },
  ]);
  assert.equal(picked.length, 0);
});

test("LIST_PROGRESS_BATCH matches Worker-safe scrape chunk size", () => {
  assert.ok(LIST_PROGRESS_BATCH >= 2 && LIST_PROGRESS_BATCH <= 6);
  assert.ok(PRODUCT_REFRESH_LOCK_TTL_SEC >= 30 && PRODUCT_REFRESH_LOCK_TTL_SEC <= 180);
});

test("productRefreshLockKey is canonical per slug", () => {
  assert.equal(productRefreshLockKey("alcohol-1l"), "list-refresh-lock:alcohol-1l");
  assert.equal(productRefreshLockKey("  leche-1l "), "list-refresh-lock:leche-1l");
});

test("tryAcquireProductRefreshLock dedupes; release unlocks only when called", async () => {
  /** @type {Map<string, string>} */
  const store = new Map();
  /** @type {string[]} */
  const deleted = [];
  const env = {
    SEARCH_CACHE: {
      async get(key) {
        return store.has(key) ? store.get(key) : null;
      },
      async put(key, value) {
        store.set(key, String(value));
      },
      async delete(key) {
        deleted.push(key);
        store.delete(key);
      },
    },
  };
  assert.equal(await tryAcquireProductRefreshLock(env, "arroz-1kg"), true);
  assert.equal(await tryAcquireProductRefreshLock(env, "arroz-1kg"), false);
  assert.equal(await tryAcquireProductRefreshLock(env, "aceite-900ml"), true);
  // Successful scrapes leave the lock for TTL expiry — no delete yet.
  assert.equal(deleted.length, 0);
  assert.equal(await tryAcquireProductRefreshLock(env, "arroz-1kg"), false);
  // Error / failed path may unlock early.
  await releaseProductRefreshLock(env, "arroz-1kg");
  assert.equal(deleted.length, 1);
  assert.equal(await tryAcquireProductRefreshLock(env, "arroz-1kg"), true);
});

test("tryAcquireProductRefreshLock allows scrape when KV is absent", async () => {
  assert.equal(await tryAcquireProductRefreshLock({}, "harina-000-1kg"), true);
});

test("Asunción midnight freshness gate matches Admin Mercado day rule", () => {
  const dayStart = asuncionDayStartMs(Date.parse("2026-07-26T15:00:00Z"));
  // Same calendar day (after midnight Asunción) counts as fresh.
  assert.ok(Date.parse("2026-07-26T04:00:00Z") >= dayStart);
  // Previous calendar day is stale for "today" refresh.
  assert.ok(Date.parse("2026-07-25T22:00:00Z") < dayStart);
});
