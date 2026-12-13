/**
 * Admin panel helpers — email gate + presence + user/subscription RPCs.
 * Admin APIs must call requireAdminUser after JWT auth; never trust client flags.
 */

import { rpc } from "./supabase.js";
import { clientIp } from "./http.js";
import { shapeSubscription } from "./alerts.js";

/** Hard-required admin (product owner). Always allowed; others blocked for now. */
export const HARD_ADMIN_EMAIL = "admin@example.invalid";
export const ADMIN_PUSH_DEFAULT_TITLE = "Prueba de alertas CanastaPY";
export const ADMIN_PUSH_DEFAULT_BODY = "Mensaje de prueba desde Admin.";

/**
 * @param {string|null|undefined} email
 */
export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

/**
 * Parse ADMIN_EMAILS allowlist (comma-separated). Always includes HARD_ADMIN_EMAIL.
 * @param {Record<string, any>} [env]
 * @returns {Set<string>}
 */
export function adminEmailAllowlist(env = {}) {
  const raw = String(env?.ADMIN_EMAILS || HARD_ADMIN_EMAIL);
  const set = new Set(
    raw
      .split(",")
      .map((s) => normalizeEmail(s))
      .filter(Boolean),
  );
  set.add(HARD_ADMIN_EMAIL);
  return set;
}

/**
 * Admin check: hard-require HARD_ADMIN_EMAIL for now (even if allowlist grows).
 * @param {string|null|undefined} email
 * @param {Record<string, any>} [env]
 */
export function isAdminEmail(email, env = {}) {
  const n = normalizeEmail(email);
  if (!n || n !== HARD_ADMIN_EMAIL) return false;
  return adminEmailAllowlist(env).has(n);
}

/**
 * @param {{ id: string, email?: string }|null|undefined} user
 * @param {Record<string, any>} [env]
 */
export function isAdminUser(user, env = {}) {
  return Boolean(user?.id) && isAdminEmail(user?.email, env);
}

/**
 * Coarse, privacy-safe device summary from a User-Agent: "OS · Browser"
 * (e.g. "Android · Chrome"). Never returns the raw UA; unknown → null.
 * @param {string|null|undefined} userAgent
 * @returns {string|null}
 */
export function deviceSummaryFromUserAgent(userAgent) {
  const ua = String(userAgent || "").trim();
  if (!ua) return null;
  if (/\b(bot|crawler|spider|curl|wget|python-requests)\b/i.test(ua)) return "Bot";

  const os = /android/i.test(ua)
    ? "Android"
    : /iphone|ipad|ipod/i.test(ua)
      ? "iOS"
      : /windows/i.test(ua)
        ? "Windows"
        : /mac os x|macintosh/i.test(ua)
          ? "macOS"
          : /linux|x11/i.test(ua)
            ? "Linux"
            : "Otro";

  // Order matters: Edge/Opera/Samsung ship "Chrome/…", Chrome ships "Safari/…".
  const browser = /edg(e|a|ios)?\//i.test(ua)
    ? "Edge"
    : /opr\/|opera/i.test(ua)
      ? "Opera"
      : /samsungbrowser\//i.test(ua)
        ? "Samsung"
        : /firefox\/|fxios\//i.test(ua)
          ? "Firefox"
          : /chrome\/|crios\//i.test(ua)
            ? "Chrome"
            : /safari\//i.test(ua)
              ? "Safari"
              : "Otro";

  return `${os} · ${browser}`.slice(0, 40);
}

/**
 * SHA-256 hex of IP + UA + salt (never store raw IP).
 * @param {string} ip
 * @param {string} userAgent
 * @param {string} salt
 */
export async function hashVisitorFingerprint(ip, userAgent, salt) {
  const enc = new TextEncoder();
  const material = `${String(ip || "unknown").trim()}|${String(userAgent || "").slice(0, 180)}|${String(salt || "canasta")}`;
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(material));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {Request} request
 * @param {Record<string, any>} env
 * @param {string|null} [userId]
 */
export async function recordAppPresence(env, request, userId = null) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const ip = clientIp(request);
  const ua = request.headers.get("user-agent") || "";
  const visitorHash = await hashVisitorFingerprint(ip, ua, secret);
  return rpc(env, "record_app_presence", {
    p_secret: secret,
    p_visitor_hash: visitorHash,
    p_user_id: userId || null,
    p_device: deviceSummaryFromUserAgent(ua),
  });
}

/**
 * @param {Record<string, any>} env
 * @param {number} [days]
 */
export async function listAdminActivity(env, days = 14) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "list_admin_activity_for_secret", {
    p_secret: secret,
    p_days: days,
  });
  return {
    ok: raw?.ok !== false,
    totals: raw?.totals || {},
    by_day: Array.isArray(raw?.by_day) ? raw.by_day : [],
    recent_anon: Array.isArray(raw?.recent_anon) ? raw.recent_anon : [],
  };
}

/**
 * Delete all `app_presence` rows (admin activity / anonymous tracking reset).
 * Does not touch users, subscriptions, push, outbox, or price data.
 * @param {Record<string, any>} env
 */
export async function adminResetPresence(env) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "admin_reset_presence_for_secret", {
    p_secret: secret,
  });
  return {
    ok: Boolean(raw?.ok),
    deleted: Number(raw?.deleted) || 0,
    error: raw?.error || null,
  };
}

/**
 * @param {Record<string, any>} env
 * @param {number} [limit]
 */
export async function listAdminUsers(env, limit = 200) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "list_admin_users_for_secret", {
    p_secret: secret,
    p_limit: limit,
  });
  const users = Array.isArray(raw?.users)
    ? raw.users.map((u) => shapeAdminUser(u))
    : [];
  return {
    ok: raw?.ok !== false,
    total_users: Number(raw?.total_users) || users.length,
    users,
  };
}

/**
 * Redact / normalize a user row from the admin RPC.
 * @param {Record<string, any>} raw
 */
export function shapeAdminUser(raw) {
  const u = raw && typeof raw === "object" ? raw : {};
  return {
    id: String(u.id || ""),
    email: normalizeEmail(u.email),
    created_at: u.created_at || null,
    last_sign_in_at: u.last_sign_in_at || null,
    email_confirmed: Boolean(u.email_confirmed),
    sub_status: u.sub_status ? String(u.sub_status) : null,
    trial_used: Boolean(u.trial_used),
    trial_started_at: u.trial_started_at || null,
    trial_ends_at: u.trial_ends_at || null,
    current_period_end: u.current_period_end || null,
    alerts_enabled: u.alerts_enabled == null ? null : Boolean(u.alerts_enabled),
    last_paid_at: u.last_paid_at || null,
    alert_pct_threshold: Number(u.alert_pct_threshold) || null,
    sub_updated_at: u.sub_updated_at || null,
    push_device_count: Number(u.push_device_count) || 0,
    list_item_count: Number(u.list_item_count) || 0,
  };
}

/** Default admin trial extension length (days). */
export const ADMIN_TRIAL_EXTEND_DAYS = 15;

/**
 * True when the row is an active paid subscriber with a valid period.
 * Used to gate UI and mirror SQL `active_paid` rejection.
 * @param {{ sub_status?: string|null, status?: string|null, current_period_end?: string|null }|null|undefined} u
 * @param {number} [nowMs]
 */
export function isActivePaidAdminRow(u, nowMs = Date.now()) {
  const status = u?.sub_status ?? u?.status;
  if (status !== "active") return false;
  const end = Date.parse(u?.current_period_end || 0);
  return Number.isFinite(end) && end > nowMs;
}

/**
 * Admin may extend/renew trial for anyone who is not currently active paid.
 * @param {{ sub_status?: string|null, status?: string|null, current_period_end?: string|null }|null|undefined} u
 * @param {number} [nowMs]
 */
export function canAdminExtendTrial(u, nowMs = Date.now()) {
  if (!u) return false;
  return !isActivePaidAdminRow(u, nowMs);
}

/**
 * Pure mirror of SQL trial-extension date semantics (for tests / docs).
 * @param {{ status?: string|null, sub_status?: string|null, trial_ends_at?: string|null }|null|undefined} sub
 * @param {number} [days]
 * @param {number} [nowMs]
 * @returns {{ mode: "extend"|"renew", trial_ends_at_ms: number, reset_started_at: boolean }}
 */
export function computeAdminTrialExtension(
  sub,
  days = ADMIN_TRIAL_EXTEND_DAYS,
  nowMs = Date.now(),
) {
  const nDays = Math.min(Math.max(Number(days) || ADMIN_TRIAL_EXTEND_DAYS, 1), 90);
  const addMs = nDays * 86_400_000;
  const status = sub?.status ?? sub?.sub_status;
  const endMs = sub?.trial_ends_at ? Date.parse(sub.trial_ends_at) : NaN;
  if (status === "trialing" && Number.isFinite(endMs) && endMs > nowMs) {
    return { mode: "extend", trial_ends_at_ms: endMs + addMs, reset_started_at: false };
  }
  return { mode: "renew", trial_ends_at_ms: nowMs + addMs, reset_started_at: true };
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {"activate"|"deactivate"} action
 * @param {number} [days]
 */
export async function adminSetSubscription(env, userId, action, days = 30) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "admin_set_subscription_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_action: action,
    p_days: days,
  });
  return {
    ok: Boolean(raw?.ok),
    action: raw?.action || action,
    days: raw?.days ?? null,
    error: raw?.error || null,
    subscription: shapeSubscription(raw?.subscription || {}),
  };
}

/**
 * Extend or renew a user's free alert trial by `days` (default 15).
 * Rejects active paid subscribers (`error: active_paid`).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {number} [days]
 */
export async function adminExtendTrial(env, userId, days = ADMIN_TRIAL_EXTEND_DAYS) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const nDays = Math.min(Math.max(Number(days) || ADMIN_TRIAL_EXTEND_DAYS, 1), 90);
  const raw = await rpc(env, "admin_extend_trial_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_days: nDays,
  });
  return {
    ok: Boolean(raw?.ok),
    action: "extend_trial",
    mode: raw?.mode || null,
    days: raw?.days ?? nDays,
    error: raw?.error || null,
    subscription: shapeSubscription(raw?.subscription || {}),
  };
}

/**
 * Enqueue and atomically claim admin test notifications so the caller can
 * dispatch only this request's rows immediately.
 * @param {Record<string, any>} env
 * @param {{
 *   scope: "user"|"all"|"subscribers",
 *   userId?: string|null,
 *   email?: string|null,
 *   title?: string|null,
 *   body?: string|null,
 * }} input
 */
export async function enqueueAdminPushTest(env, input) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const title =
    String(input?.title || ADMIN_PUSH_DEFAULT_TITLE).trim().slice(0, 80) ||
    ADMIN_PUSH_DEFAULT_TITLE;
  const body =
    String(input?.body || ADMIN_PUSH_DEFAULT_BODY).trim().slice(0, 180) ||
    ADMIN_PUSH_DEFAULT_BODY;
  const raw = await rpc(env, "admin_enqueue_push_test_for_secret", {
    p_secret: secret,
    p_scope: input?.scope,
    p_user_id: input?.userId || null,
    p_email: normalizeEmail(input?.email) || null,
    p_title: title,
    p_body: body,
  });
  return {
    ok: Boolean(raw?.ok),
    error: raw?.error || null,
    scope: raw?.scope || input?.scope,
    targets: Number(raw?.targets) || 0,
    devices: Number(raw?.devices) || 0,
    items: Array.isArray(raw?.items) ? raw.items : [],
  };
}
