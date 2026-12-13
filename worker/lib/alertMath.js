/**
 * Pure helpers for alert thresholds / entitlement windows (unit-tested).
 */

export const ALERT_PCT_THRESHOLD = 3;

/**
 * @param {number} oldBest
 * @param {number} newBest
 * @param {number} [thresholdPct]
 * @returns {{ ok: boolean, pct: number, direction: 'up'|'down'|null, reason?: string }}
 */
export function computePriceAlertDelta(oldBest, newBest, thresholdPct = ALERT_PCT_THRESHOLD) {
  const oldP = Number(oldBest);
  const newP = Number(newBest);
  if (!Number.isFinite(oldP) || !Number.isFinite(newP) || oldP <= 0 || newP <= 0) {
    return { ok: false, pct: 0, direction: null, reason: "invalid" };
  }
  if (oldP === newP) {
    return { ok: false, pct: 0, direction: null, reason: "no_change" };
  }
  const pct = ((newP - oldP) / oldP) * 100;
  if (Math.abs(pct) < thresholdPct) {
    return { ok: false, pct, direction: null, reason: "below_threshold" };
  }
  return {
    ok: true,
    pct,
    direction: newP < oldP ? "down" : "up",
  };
}

/**
 * Subscription entitlement (trialing|active with valid dates).
 * Ignores `alerts_enabled` — that flag only pauses notification delivery.
 * DB `_alert_access_ok` still requires alerts_enabled for outbox queueing.
 *
 * @param {{
 *   status?: string|null,
 *   alerts_enabled?: boolean|null,
 *   trial_ends_at?: string|null,
 *   current_period_end?: string|null,
 * }} sub
 * @param {number} [nowMs]
 */
export function subscriptionHasAccess(sub, nowMs = Date.now()) {
  if (!sub) return false;
  const status = String(sub.status || "");
  if (status === "trialing") {
    const end = sub.trial_ends_at ? Date.parse(sub.trial_ends_at) : NaN;
    return Number.isFinite(end) && end > nowMs;
  }
  if (status === "active") {
    if (!sub.current_period_end) return true;
    const end = Date.parse(sub.current_period_end);
    return Number.isFinite(end) && end > nowMs;
  }
  return false;
}

/**
 * True when the user should receive push (entitled + not paused).
 * @param {{
 *   status?: string|null,
 *   alerts_enabled?: boolean|null,
 *   trial_ends_at?: string|null,
 *   current_period_end?: string|null,
 * }} sub
 * @param {number} [nowMs]
 */
export function subscriptionNotificationsLive(sub, nowMs = Date.now()) {
  return subscriptionHasAccess(sub, nowMs) && sub?.alerts_enabled !== false;
}

/**
 * @param {Date|number|string} when
 */
export function asuncionDayString(when = Date.now()) {
  const ms = typeof when === "number" ? when : Date.parse(String(when));
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Asuncion",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // en-CA → YYYY-MM-DD
  return fmt.format(Number.isFinite(ms) ? ms : Date.now());
}

/**
 * Dedupe key: one alert per user+product per Asunción day.
 * @param {string} userId
 * @param {string} productId
 * @param {Date|number|string} [when]
 */
export function alertDedupeKey(userId, productId, when = Date.now()) {
  const d = asuncionDayString(when);
  return `${userId}:${productId}:${d}`;
}

/**
 * Which welcome / plans copy an account should see.
 *
 * - `trial_active`   — trialing with a live window (headline may claim the trial is on)
 * - `pro_active`     — paid period still valid
 * - `trial_available`— never used the trial: it can be started right now
 * - `expired`        — trial burned or period over: invite to renew (no fake trial claim)
 *
 * @param {{
 *   status?: string|null,
 *   has_access?: boolean|null,
 *   trial_used?: boolean|null,
 *   trial_ends_at?: string|null,
 *   current_period_end?: string|null,
 * }|null|undefined} sub
 * @param {number} [nowMs]
 * @returns {"trial_active"|"pro_active"|"trial_available"|"expired"}
 */
export function welcomePlanVariant(sub, nowMs = Date.now()) {
  if (!sub) return "trial_available";
  const status = normalizeSubscriptionStatus(sub.status);
  const access = Boolean(sub.has_access) || subscriptionHasAccess(sub, nowMs);
  if (access) return status === "active" ? "pro_active" : "trial_active";
  if (sub.trial_used) return "expired";
  if (status === "none") return "trial_available";
  // A row exists but the window is over (expired / canceled / past_due).
  return "expired";
}

/**
 * @param {unknown} status
 */
export function normalizeSubscriptionStatus(status) {
  const s = String(status || "none").toLowerCase();
  if (["trialing", "active", "past_due", "canceled", "expired", "none"].includes(s)) {
    return s;
  }
  return "none";
}
