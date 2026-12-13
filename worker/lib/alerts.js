/**
 * Alert subscription entitlements + product prefs (Supabase RPCs).
 */

import { rpc } from "./supabase.js";
import { subscriptionHasAccess, normalizeSubscriptionStatus } from "./alertMath.js";

/**
 * @param {Record<string, any>} env
 */
export function alertsFeatureEnabled(env) {
  const flag = String(env.ALERTS_ENABLED ?? "true").toLowerCase();
  return flag !== "false" && flag !== "0" && flag !== "off";
}

/**
 * Demo simulation UI/API (never enable in public production without care).
 * @param {Record<string, any>} env
 */
export function alertsDemoEnabled(env) {
  if (!alertsFeatureEnabled(env)) return false;
  const flag = String(env.ALERTS_DEMO ?? "false").toLowerCase();
  return flag === "true" || flag === "1" || flag === "on";
}

/** Default Ueno SIPAP alias (same as “Regalame un café” tip). */
export const DEFAULT_UENO_SIPAP_ALIAS = "";

/**
 * Alias SIPAP Ueno for tips + manual alert renewals until PagoPar is live.
 * @param {Record<string, any>} env
 */
export function uenoSipapAlias(env) {
  const a = String(env?.UENO_SIPAP_ALIAS || DEFAULT_UENO_SIPAP_ALIAS).trim();
  return a || DEFAULT_UENO_SIPAP_ALIAS;
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 */
export async function getAlertSubscription(env, userId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "get_alert_subscription_for_user", {
    p_secret: secret,
    p_user_id: userId,
  });
  return shapeSubscription(raw);
}

/**
 * @param {unknown} raw
 */
export function shapeSubscription(raw) {
  const s = /** @type {Record<string, any>} */ (raw && typeof raw === "object" ? raw : {});
  const status = normalizeSubscriptionStatus(s.status);
  const shaped = {
    ok: s.ok !== false,
    status,
    // Entitlement only (ignore pause). RPC has_access matches; recompute for clock skew.
    has_access: false,
    alerts_enabled: s.alerts_enabled !== false,
    trial_used: Boolean(s.trial_used),
    trial_started_at: s.trial_started_at || null,
    trial_ends_at: s.trial_ends_at || null,
    current_period_end: s.current_period_end || null,
    days_remaining: Number(s.days_remaining) || 0,
    // Effective threshold (RPC): paid pick 3/5/10/15; trial and rest fixed at 3%.
    alert_pct_threshold: Number(s.alert_pct_threshold) || 3,
    pagopar_pedido_comercio: s.pagopar_pedido_comercio ?? null,
    pagopar_hash: s.pagopar_hash || null,
  };
  shaped.has_access = Boolean(s.has_access) || subscriptionHasAccess(shaped);
  return shaped;
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 */
export async function startAlertTrial(env, userId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "start_alert_trial_for_user", {
    p_secret: secret,
    p_user_id: userId,
  });
  return {
    ok: Boolean(raw?.ok),
    already: Boolean(raw?.already),
    error: raw?.error || null,
    subscription: shapeSubscription(raw?.subscription || raw),
  };
}

/**
 * Force subscription state for demos (trial / active / expired / reset).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {"trial"|"active"|"expired"|"reset"} mode
 * @param {number} [days]
 */
export async function demoSetSubscription(env, userId, mode, days = 30) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "demo_set_subscription_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_mode: mode,
    p_days: days,
  });
  return {
    ok: Boolean(raw?.ok),
    mode: raw?.mode || mode,
    error: raw?.error || null,
    subscription: shapeSubscription(raw?.subscription || raw),
  };
}

/**
 * Enqueue a fake price alert for demos (bypasses ingest).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {{ productId?: string|null, direction?: "up"|"down", pct?: number }} [opts]
 */
export async function demoEnqueueAlert(env, userId, opts = {}) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  return rpc(env, "demo_enqueue_alert_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_product_id: opts.productId || null,
    p_direction: opts.direction || "down",
    p_pct: opts.pct ?? 5,
  });
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {boolean} enabled
 */
export async function setAlertsEnabled(env, userId, enabled) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "set_alert_enabled_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_enabled: Boolean(enabled),
  });
  if (raw?.error) return { ok: false, error: raw.error, subscription: shapeSubscription(raw) };
  return { ok: true, subscription: shapeSubscription(raw) };
}

/**
 * Set the account-wide alert threshold (paid subscribers only; DB enforces it).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {number} pct
 */
export async function setAlertThreshold(env, userId, pct) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "set_alert_threshold_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_pct: pct,
  });
  const r = /** @type {Record<string, any>} */ (raw && typeof raw === "object" ? raw : {});
  if (r.ok !== true) {
    return { ok: false, error: r.error || "unknown", subscription: null };
  }
  return { ok: true, error: null, subscription: shapeSubscription(r.subscription) };
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} productId
 * @param {boolean} enabled
 */
export async function setProductAlert(env, userId, productId, enabled) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  return rpc(env, "set_product_alert_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_product_id: productId,
    p_enabled: Boolean(enabled),
  });
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 */
export async function listProductAlerts(env, userId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const rows = await rpc(env, "list_product_alerts_for_user", {
    p_secret: secret,
    p_user_id: userId,
  });
  return Array.isArray(rows) ? rows : [];
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {number} [limit]
 */
export async function listRecentAlerts(env, userId, limit = 20) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const rows = await rpc(env, "list_recent_alerts_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_limit: limit,
  });
  return Array.isArray(rows) ? rows : [];
}

/**
 * Notification history for the Alertas tab (items + unread count).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {number} [limit]
 */
export async function listAlertFeed(env, userId, limit = 30) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "list_alert_feed_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_limit: limit,
  });
  const r = /** @type {Record<string, any>} */ (raw && typeof raw === "object" ? raw : {});
  return {
    ok: r.ok !== false,
    seen_at: r.seen_at || null,
    unread: Number(r.unread) || 0,
    items: Array.isArray(r.items) ? r.items : [],
  };
}

/**
 * Remove one alert from the user's history (swipe-to-delete).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {number} id
 */
export async function deleteAlertForUser(env, userId, id) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "delete_alert_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_id: id,
  });
  const r = /** @type {Record<string, any>} */ (raw && typeof raw === "object" ? raw : {});
  return { ok: Boolean(r.ok), deleted: Number(r.deleted) || 0 };
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 */
export async function markAlertsSeen(env, userId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  return rpc(env, "mark_alerts_seen_for_user", {
    p_secret: secret,
    p_user_id: userId,
  });
}

/**
 * @param {Record<string, any>} env
 */
export async function expireAlertSubscriptions(env) {
  const secret = env.CRON_SECRET || "";
  if (!secret) return { ok: false };
  return rpc(env, "expire_alert_subscriptions", { p_secret: secret });
}

/**
 * @param {Record<string, any>} env
 */
export async function purgeOldAlertRows(env) {
  const secret = env.CRON_SECRET || "";
  if (!secret) return { ok: false };
  return rpc(env, "purge_old_alert_rows", { p_secret: secret });
}
