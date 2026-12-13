import test from "node:test";
import assert from "node:assert/strict";
import {
  HARD_ADMIN_EMAIL,
  normalizeEmail,
  adminEmailAllowlist,
  isAdminEmail,
  isAdminUser,
  hashVisitorFingerprint,
  shapeAdminUser,
  deviceSummaryFromUserAgent,
  isActivePaidAdminRow,
  canAdminExtendTrial,
  computeAdminTrialExtension,
  ADMIN_TRIAL_EXTEND_DAYS,
} from "./admin.js";

test("normalizeEmail trims and lowercases", () => {
  assert.equal(normalizeEmail("  admin@example.invalid "), HARD_ADMIN_EMAIL);
  assert.equal(normalizeEmail(null), "");
});

test("adminEmailAllowlist always includes hard admin", () => {
  const a = adminEmailAllowlist({});
  assert.ok(a.has(HARD_ADMIN_EMAIL));
  const b = adminEmailAllowlist({ ADMIN_EMAILS: "other@x.com" });
  assert.ok(b.has(HARD_ADMIN_EMAIL));
  assert.ok(b.has("other@x.com"));
});

test("isAdminEmail hard-requires mkipp77 only for now", () => {
  assert.equal(isAdminEmail("admin@example.invalid", {}), true);
  assert.equal(isAdminEmail(" admin@example.invalid ", {}), true);
  assert.equal(isAdminEmail("other@x.com", { ADMIN_EMAILS: "other@x.com,admin@example.invalid" }), false);
  assert.equal(isAdminEmail("", {}), false);
  assert.equal(isAdminEmail(null, {}), false);
});

test("isAdminUser requires id + admin email", () => {
  assert.equal(isAdminUser({ id: "u1", email: HARD_ADMIN_EMAIL }, {}), true);
  assert.equal(isAdminUser({ id: "u1", email: "nope@x.com" }, {}), false);
  assert.equal(isAdminUser(null, {}), false);
});

test("deviceSummaryFromUserAgent gives coarse OS · Browser", () => {
  assert.equal(
    deviceSummaryFromUserAgent(
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
    ),
    "Android · Chrome",
  );
  assert.equal(
    deviceSummaryFromUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    ),
    "iOS · Safari",
  );
  assert.equal(
    deviceSummaryFromUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
    ),
    "Windows · Edge",
  );
  assert.equal(
    deviceSummaryFromUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    ),
    "macOS · Safari",
  );
  assert.equal(
    deviceSummaryFromUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.0.0 Mobile/15E148 Safari/604.1",
    ),
    "iOS · Chrome",
  );
  assert.equal(
    deviceSummaryFromUserAgent(
      "Mozilla/5.0 (Linux; Android 13; SM-A536B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
    ),
    "Android · Samsung",
  );
  assert.equal(deviceSummaryFromUserAgent("Googlebot/2.1 (+http://www.google.com/bot.html)"), "Bot");
  assert.equal(deviceSummaryFromUserAgent("curl/8.4.0"), "Bot");
  assert.equal(deviceSummaryFromUserAgent(""), null);
  assert.equal(deviceSummaryFromUserAgent(null), null);
  // Never leaks the raw UA (short, coarse string only).
  const long = `Mozilla/5.0 (${"x".repeat(300)})`;
  const out = deviceSummaryFromUserAgent(long);
  assert.ok(!out || out.length <= 40);
});

test("hashVisitorFingerprint is stable and hex", async () => {
  const a = await hashVisitorFingerprint("1.2.3.4", "Mozilla/5.0", "salt");
  const b = await hashVisitorFingerprint("1.2.3.4", "Mozilla/5.0", "salt");
  const c = await hashVisitorFingerprint("1.2.3.5", "Mozilla/5.0", "salt");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("shapeAdminUser redacts to safe fields", () => {
  const shaped = shapeAdminUser({
    id: "abc",
    email: " User@Example.COM ",
    created_at: "2026-01-01",
    last_sign_in_at: null,
    email_confirmed: true,
    sub_status: "trialing",
    trial_used: true,
    trial_started_at: "2026-01-01",
    trial_ends_at: "2026-01-31",
    current_period_end: null,
    alerts_enabled: true,
    last_paid_at: null,
    alert_pct_threshold: 3,
    push_device_count: 2,
    list_item_count: 5,
    password: "nope",
    endpoint: "https://push.example/secret",
  });
  assert.equal(shaped.email, "user@example.com");
  assert.equal(shaped.push_device_count, 2);
  assert.equal(shaped.sub_status, "trialing");
  assert.equal("password" in shaped, false);
  assert.equal("endpoint" in shaped, false);
});

test("isActivePaidAdminRow / canAdminExtendTrial gate paid users", () => {
  const now = Date.parse("2026-07-26T12:00:00Z");
  assert.equal(
    isActivePaidAdminRow(
      { sub_status: "active", current_period_end: "2026-08-26T12:00:00Z" },
      now,
    ),
    true,
  );
  assert.equal(
    canAdminExtendTrial(
      { sub_status: "active", current_period_end: "2026-08-26T12:00:00Z" },
      now,
    ),
    false,
  );
  assert.equal(
    canAdminExtendTrial(
      { sub_status: "active", current_period_end: "2026-07-01T12:00:00Z" },
      now,
    ),
    true,
  );
  assert.equal(canAdminExtendTrial({ sub_status: "trialing" }, now), true);
  assert.equal(canAdminExtendTrial({ sub_status: "expired" }, now), true);
  assert.equal(canAdminExtendTrial(null, now), false);
});

test("computeAdminTrialExtension extends future trial or renews from now", () => {
  const now = Date.parse("2026-07-26T12:00:00Z");
  const futureEnd = Date.parse("2026-08-01T12:00:00Z");
  const ext = computeAdminTrialExtension(
    { status: "trialing", trial_ends_at: "2026-08-01T12:00:00Z" },
    ADMIN_TRIAL_EXTEND_DAYS,
    now,
  );
  assert.equal(ext.mode, "extend");
  assert.equal(ext.reset_started_at, false);
  assert.equal(ext.trial_ends_at_ms, futureEnd + ADMIN_TRIAL_EXTEND_DAYS * 86_400_000);

  const renewExpired = computeAdminTrialExtension(
    { status: "trialing", trial_ends_at: "2026-07-01T12:00:00Z" },
    ADMIN_TRIAL_EXTEND_DAYS,
    now,
  );
  assert.equal(renewExpired.mode, "renew");
  assert.equal(renewExpired.reset_started_at, true);
  assert.equal(renewExpired.trial_ends_at_ms, now + ADMIN_TRIAL_EXTEND_DAYS * 86_400_000);

  const renewCanceled = computeAdminTrialExtension(
    { status: "expired", trial_ends_at: "2026-06-01T12:00:00Z" },
    15,
    now,
  );
  assert.equal(renewCanceled.mode, "renew");
  assert.equal(renewCanceled.trial_ends_at_ms, now + 15 * 86_400_000);
});
