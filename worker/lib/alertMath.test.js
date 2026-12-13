import test from "node:test";
import assert from "node:assert/strict";
import {
  ALERT_PCT_THRESHOLD,
  alertDedupeKey,
  asuncionDayString,
  computePriceAlertDelta,
  normalizeSubscriptionStatus,
  subscriptionHasAccess,
  subscriptionNotificationsLive,
  welcomePlanVariant,
} from "./alertMath.js";

test("computePriceAlertDelta rejects tiny moves", () => {
  const r = computePriceAlertDelta(10000, 10200);
  assert.equal(r.ok, false);
  assert.equal(r.reason, "below_threshold");
  assert.ok(Math.abs(r.pct - 2) < 1e-9);
});

test("computePriceAlertDelta accepts 3% down", () => {
  const r = computePriceAlertDelta(10000, 9700);
  assert.equal(r.ok, true);
  assert.equal(r.direction, "down");
  assert.ok(Math.abs(r.pct + 3) < 1e-9);
});

test("computePriceAlertDelta accepts up moves", () => {
  const r = computePriceAlertDelta(10000, 11000, ALERT_PCT_THRESHOLD);
  assert.equal(r.ok, true);
  assert.equal(r.direction, "up");
});

test("subscriptionHasAccess for trialing", () => {
  const now = Date.parse("2026-07-25T12:00:00Z");
  assert.equal(
    subscriptionHasAccess(
      {
        status: "trialing",
        alerts_enabled: true,
        trial_ends_at: "2026-08-20T12:00:00Z",
      },
      now,
    ),
    true,
  );
  assert.equal(
    subscriptionHasAccess(
      {
        status: "trialing",
        alerts_enabled: true,
        trial_ends_at: "2026-07-01T12:00:00Z",
      },
      now,
    ),
    false,
  );
});

test("subscriptionHasAccess for active period", () => {
  const now = Date.parse("2026-07-25T12:00:00Z");
  assert.equal(
    subscriptionHasAccess(
      {
        status: "active",
        alerts_enabled: true,
        current_period_end: "2026-08-25T12:00:00Z",
      },
      now,
    ),
    true,
  );
  // Pause must not revoke entitlement (paywall / expired UX).
  assert.equal(
    subscriptionHasAccess(
      {
        status: "active",
        alerts_enabled: false,
        current_period_end: "2026-08-25T12:00:00Z",
      },
      now,
    ),
    true,
  );
  assert.equal(
    subscriptionNotificationsLive(
      {
        status: "active",
        alerts_enabled: false,
        current_period_end: "2026-08-25T12:00:00Z",
      },
      now,
    ),
    false,
  );
  assert.equal(
    subscriptionNotificationsLive(
      {
        status: "active",
        alerts_enabled: true,
        current_period_end: "2026-08-25T12:00:00Z",
      },
      now,
    ),
    true,
  );
});

test("normalizeSubscriptionStatus", () => {
  assert.equal(normalizeSubscriptionStatus("ACTIVE"), "active");
  assert.equal(normalizeSubscriptionStatus("nope"), "none");
});

test("welcomePlanVariant never claims a trial the user does not have", () => {
  const now = Date.parse("2026-07-26T12:00:00Z");
  // Brand-new account: no row yet → trial can still be started.
  assert.equal(welcomePlanVariant(null, now), "trial_available");
  assert.equal(welcomePlanVariant({ status: "none", trial_used: false }, now), "trial_available");
  // Live trial → the "activada" headline is truthful.
  assert.equal(
    welcomePlanVariant(
      { status: "trialing", trial_used: true, trial_ends_at: "2026-08-20T12:00:00Z" },
      now,
    ),
    "trial_active",
  );
  // Paid period → Pro variant, even while alerts are paused.
  assert.equal(
    welcomePlanVariant(
      {
        status: "active",
        alerts_enabled: false,
        trial_used: true,
        current_period_end: "2026-08-25T12:00:00Z",
      },
      now,
    ),
    "pro_active",
  );
  // Burned trial / dead period → renew copy, not a fake trial.
  assert.equal(
    welcomePlanVariant(
      { status: "trialing", trial_used: true, trial_ends_at: "2026-07-01T12:00:00Z" },
      now,
    ),
    "expired",
  );
  assert.equal(welcomePlanVariant({ status: "expired", trial_used: true }, now), "expired");
  assert.equal(welcomePlanVariant({ status: "past_due", trial_used: true }, now), "expired");
  assert.equal(welcomePlanVariant({ status: "canceled", trial_used: false }, now), "expired");
});

test("alertDedupeKey uses Asunción day", () => {
  const day = asuncionDayString("2026-07-25T15:00:00Z");
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
  const key = alertDedupeKey("u1", "p1", "2026-07-25T15:00:00Z");
  assert.equal(key, `u1:p1:${day}`);
});
