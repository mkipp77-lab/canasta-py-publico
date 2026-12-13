import assert from "node:assert/strict";
import { test } from "node:test";
import {
  slugFromProductName,
  sanitizeOffersPayload,
  resolveListProductSlug,
  listItemLimitForSubscription,
  listFullMessage,
  LIST_LIMIT_DEFAULT,
  LIST_LIMIT_PAID,
} from "./userList.js";

test("slugFromProductName normalizes accents and spaces", () => {
  const s = slugFromProductName("Tomate Santa Cruz x kg");
  assert.ok(s.startsWith("u-"));
  assert.ok(s.includes("tomate"));
  assert.ok(!s.includes(" "));
});

test("sanitizeOffersPayload drops invalid rows", () => {
  const out = sanitizeOffersPayload([
    { store_id: "stock", external_id: "1", price_gs: 1000, name: "A" },
    { store_id: "stock", external_id: "", price_gs: 1000, name: "B" },
    { store_id: "x", external_id: "2", price_gs: -1, name: "C" },
    null,
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].external_id, "1");
});

test("resolveListProductSlug keeps known canasta slug", () => {
  assert.equal(resolveListProductSlug("leche-entera-1l", "Leche"), "leche-entera-1l");
});

test("resolveListProductSlug maps name to canasta instead of u-*", () => {
  const s = resolveListProductSlug(null, "Leche entera ultra La Fortuna 1 litro");
  assert.equal(s, "leche-entera-1l");
});

test("resolveListProductSlug strips live: and resolves canasta", () => {
  const s = resolveListProductSlug("live:stock:123", "Alcohol etílico 1 L");
  assert.equal(s, "alcohol-1l");
});

test("resolveListProductSlug falls back to u-* for unknown products", () => {
  const s = resolveListProductSlug(null, "Producto inventado xyzzy 99");
  assert.ok(s.startsWith("u-"));
});

test("listItemLimitForSubscription: free/trial stay at 30; active paid → 60", () => {
  assert.equal(listItemLimitForSubscription(null), LIST_LIMIT_DEFAULT);
  assert.equal(LIST_LIMIT_DEFAULT, 30);
  assert.equal(
    listItemLimitForSubscription({ status: "trialing", has_access: true }),
    LIST_LIMIT_DEFAULT,
  );
  assert.equal(
    listItemLimitForSubscription({ status: "expired", has_access: false }),
    LIST_LIMIT_DEFAULT,
  );
  assert.equal(
    listItemLimitForSubscription({
      status: "active",
      has_access: true,
      current_period_end: "2099-01-01T00:00:00.000Z",
    }),
    LIST_LIMIT_PAID,
  );
  // Pausing alerts (has_access false) must not revoke the paid list perk.
  assert.equal(
    listItemLimitForSubscription({
      status: "active",
      has_access: false,
      current_period_end: "2099-01-01T00:00:00.000Z",
    }),
    LIST_LIMIT_PAID,
  );
  assert.equal(
    listItemLimitForSubscription({
      status: "active",
      has_access: true,
      current_period_end: "2020-01-01T00:00:00.000Z",
    }),
    LIST_LIMIT_DEFAULT,
  );
});

test("listFullMessage nudges non-paid users toward subscription", () => {
  const free = listFullMessage({ status: "trialing", has_access: true });
  assert.match(free, /30/);
  assert.match(free, /60/);
  const paid = listFullMessage({
    status: "active",
    has_access: true,
    current_period_end: "2099-01-01T00:00:00.000Z",
  });
  assert.match(paid, /60/);
  assert.ok(!/Con suscripción/.test(paid));
});
