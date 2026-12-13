/**
 * Per-account UI preferences (Supabase RPCs, CRON_SECRET gated).
 * Today it only tracks whether the welcome / plans overlay was already shown,
 * so the modal appears once per account instead of once per browser.
 */

import { rpc } from "./supabase.js";

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @returns {Promise<{ welcome_seen_at: string|null, welcome_seen_variant: string|null }>}
 */
export async function getUserPrefs(env, userId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "get_user_prefs_for_user", {
    p_secret: secret,
    p_user_id: userId,
  });
  const r = /** @type {Record<string, any>} */ (raw && typeof raw === "object" ? raw : {});
  return {
    welcome_seen_at: r.welcome_seen_at || null,
    welcome_seen_variant: r.welcome_seen_variant || null,
  };
}

/**
 * Idempotent — the first call wins (reopening «Ver planes» keeps the original stamp).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} [variant]
 */
export async function markWelcomeSeen(env, userId, variant = "") {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "mark_welcome_seen_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_variant: String(variant || "").slice(0, 40) || null,
  });
  const r = /** @type {Record<string, any>} */ (raw && typeof raw === "object" ? raw : {});
  return { ok: r.ok !== false, welcome_seen_at: r.welcome_seen_at || null };
}
