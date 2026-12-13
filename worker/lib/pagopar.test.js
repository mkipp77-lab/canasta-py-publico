import test from "node:test";
import assert from "node:assert/strict";
import { sha1Hex, nextPedidoComercioId, alertsMonthlyPriceGs } from "./pagopar.js";
import { shapeSubscription } from "./alerts.js";

test("sha1Hex matches known digest", async () => {
  // echo -n abc | sha1sum
  assert.equal(await sha1Hex("abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
});

test("nextPedidoComercioId is positive int", () => {
  const id = nextPedidoComercioId("11111111-1111-1111-1111-111111111111");
  assert.ok(Number.isInteger(id));
  assert.ok(id > 0);
});

test("alertsMonthlyPriceGs clamps", () => {
  assert.equal(alertsMonthlyPriceGs({ ALERTS_MONTHLY_PRICE_GS: "25000" }), 25000);
  assert.equal(alertsMonthlyPriceGs({ ALERTS_MONTHLY_PRICE_GS: "10" }), 25000);
});

test("shapeSubscription defaults", () => {
  const s = shapeSubscription({ status: "trialing", has_access: true, days_remaining: 12 });
  assert.equal(s.status, "trialing");
  assert.equal(s.days_remaining, 12);
  assert.equal(s.ok, true);
});

test("shapeSubscription pause keeps entitlement", () => {
  const s = shapeSubscription({
    status: "active",
    has_access: false, // legacy RPC tied access to alerts_enabled
    alerts_enabled: false,
    current_period_end: "2099-01-01T00:00:00Z",
    days_remaining: 10,
  });
  assert.equal(s.has_access, true);
  assert.equal(s.alerts_enabled, false);
});
