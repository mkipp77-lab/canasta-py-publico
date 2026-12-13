/**
 * Notification outbox dispatcher (Web Push).
 * Designed so a future Cloudflare Queue can replace claim+send.
 */

import { rpc } from "./supabase.js";
import { sendWebPush, vapidConfigured } from "./webPush.js";
import { alertsFeatureEnabled } from "./alerts.js";

/**
 * @param {Record<string, any>} env
 * @param {{ limit?: number }} [opts]
 */
export async function dispatchNotificationOutbox(env, opts = {}) {
  if (!alertsFeatureEnabled(env)) {
    return { ok: true, skipped: true, reason: "alerts_disabled" };
  }
  if (!vapidConfigured(env)) {
    return { ok: true, skipped: true, reason: "vapid_not_configured" };
  }
  const secret = env.CRON_SECRET || "";
  if (!secret) return { ok: false, error: "cron_secret_missing" };

  const limit = Math.min(Math.max(Number(opts.limit) || 40, 1), 100);
  const batch = await rpc(env, "claim_notification_outbox", {
    p_secret: secret,
    p_limit: limit,
  });
  const items = Array.isArray(batch) ? batch : [];
  return dispatchClaimedNotificationItems(env, items);
}

/**
 * Dispatch rows already claimed by an enqueue RPC.
 * @param {Record<string, any>} env
 * @param {Array<Record<string, any>>} items
 */
export async function dispatchClaimedNotificationItems(env, items) {
  if (!alertsFeatureEnabled(env)) {
    return { ok: true, skipped: true, reason: "alerts_disabled" };
  }
  if (!vapidConfigured(env)) {
    return { ok: true, skipped: true, reason: "vapid_not_configured" };
  }
  const secret = env.CRON_SECRET || "";
  if (!secret) return { ok: false, error: "cron_secret_missing" };

  let sent = 0;
  let failed = 0;
  let devicesAttempted = 0;
  let devicesSent = 0;
  let devicesFailed = 0;
  let cleanedExpired = 0;

  for (const item of items) {
    const subs = Array.isArray(item.subscriptions) ? item.subscriptions : [];
    if (!subs.length) {
      await rpc(env, "mark_outbox_failed", {
        p_secret: secret,
        p_id: item.id,
        p_error: "no_push_subscriptions",
      }).catch(() => {});
      failed += 1;
      continue;
    }

    let anyOk = false;
    /** @type {string|null} */
    let lastErr = null;
    for (const sub of subs) {
      devicesAttempted += 1;
      const result = await sendWebPush(
        env,
        {
          endpoint: sub.endpoint,
          p256dh: sub.p256dh,
          auth: sub.auth,
        },
        {
          title: item.title,
          body: item.body,
          url: item.url || "/",
          tag:
            item.kind === "admin_test" || !item.product_id
              ? `admin-test-${item.id}`
              : `alert-${item.product_id}`,
        },
      );
      const marked = await rpc(env, "mark_push_result", {
        p_secret: secret,
        p_subscription_id: sub.id,
        p_ok: Boolean(result.ok),
        p_gone: Boolean(result.gone),
      }).catch(() => null);
      if (marked?.removed) cleanedExpired += 1;
      if (result.ok) {
        anyOk = true;
        devicesSent += 1;
      } else {
        devicesFailed += 1;
        lastErr = result.error || `http_${result.status}`;
      }
    }

    if (anyOk) {
      await rpc(env, "mark_outbox_sent", {
        p_secret: secret,
        p_id: item.id,
      }).catch(() => {});
      sent += 1;
    } else {
      await rpc(env, "mark_outbox_failed", {
        p_secret: secret,
        p_id: item.id,
        p_error: lastErr || "push_failed",
      }).catch(() => {});
      failed += 1;
    }
  }

  return {
    ok: true,
    claimed: items.length,
    sent,
    failed,
    devices_attempted: devicesAttempted,
    devices_sent: devicesSent,
    devices_failed: devicesFailed,
    cleaned_expired: cleanedExpired,
  };
}
