/**
 * Web Push (VAPID) sender for Cloudflare Workers.
 * Uses @pushforge/builder (aes128gcm / RFC 8291) — required for reliable iOS delivery.
 */

import { buildPushHTTPRequest } from "@pushforge/builder";
import { rpc } from "./supabase.js";

/**
 * @param {Record<string, any>} env
 */
export function vapidConfigured(env) {
  return Boolean(
    String(env.VAPID_PUBLIC_KEY || "").trim() &&
      String(env.VAPID_PRIVATE_KEY || "").trim(),
  );
}

/**
 * @param {Record<string, any>} env
 */
export function vapidPublicKey(env) {
  return String(env.VAPID_PUBLIC_KEY || "").trim() || null;
}

/**
 * @param {Record<string, any>} env
 */
function vapidSubject(env) {
  const sub = String(env.VAPID_SUBJECT || "").trim();
  if (sub) return sub;
  return "mailto:soporte@example.invalid";
}

/**
 * @param {string} base64String
 * @returns {Uint8Array}
 */
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * @param {Uint8Array} bytes
 */
function uint8ToBase64Url(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Convert web-push style VAPID keys (base64url) to JWK for PushForge.
 * @param {string} publicKeyB64
 * @param {string} privateKeyB64
 */
function vapidKeysToJwk(publicKeyB64, privateKeyB64) {
  const pub = urlBase64ToUint8Array(publicKeyB64);
  const priv = urlBase64ToUint8Array(privateKeyB64);
  if (pub.length !== 65 || pub[0] !== 0x04) {
    throw new Error("vapid_public_key_invalid");
  }
  if (priv.length !== 32) {
    throw new Error("vapid_private_key_invalid");
  }
  return {
    kty: "EC",
    crv: "P-256",
    x: uint8ToBase64Url(pub.slice(1, 33)),
    y: uint8ToBase64Url(pub.slice(33, 65)),
    d: uint8ToBase64Url(priv),
  };
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {{ endpoint: string, keys: { p256dh: string, auth: string }, userAgent?: string|null }} sub
 */
export async function registerPushSubscription(env, userId, sub) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const endpoint = String(sub?.endpoint || "").trim();
  const p256dh = String(sub?.keys?.p256dh || "").trim();
  const auth = String(sub?.keys?.auth || "").trim();
  if (!endpoint || !p256dh || !auth) {
    return { ok: false, error: "invalid_subscription" };
  }
  return rpc(env, "register_push_subscription_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_endpoint: endpoint,
    p_p256dh: p256dh,
    p_auth: auth,
    p_user_agent: sub.userAgent ? String(sub.userAgent).slice(0, 300) : null,
  });
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} endpoint
 */
export async function unregisterPushSubscription(env, userId, endpoint) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  return rpc(env, "unregister_push_subscription_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_endpoint: String(endpoint || "").trim(),
  });
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @returns {Promise<Array<{ id: string, endpoint: string, fail_count: number }>>}
 */
export async function listPushSubscriptions(env, userId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const raw = await rpc(env, "list_push_subscriptions_for_user", {
    p_secret: secret,
    p_user_id: userId,
  });
  if (!Array.isArray(raw)) return [];
  return raw.map((row) => ({
    id: String(row?.id || ""),
    endpoint: String(row?.endpoint || ""),
    fail_count: Number(row?.fail_count) || 0,
  }));
}

/**
 * @param {Record<string, any>} env
 * @param {{
 *   endpoint: string,
 *   p256dh: string,
 *   auth: string,
 * }} subscription
 * @param {{ title: string, body: string, url?: string, tag?: string }} notification
 */
export async function sendWebPush(env, subscription, notification) {
  if (!vapidConfigured(env)) {
    return { ok: false, status: 503, error: "vapid_not_configured", gone: false };
  }
  const endpoint = String(subscription.endpoint || "").trim();
  if (!endpoint) {
    return { ok: false, status: 400, error: "missing_endpoint", gone: false };
  }

  const payload = {
    title: String(notification.title || "CanastaPY").slice(0, 80),
    body: String(notification.body || "").slice(0, 180),
    url: String(notification.url || "/").slice(0, 300),
    tag: String(notification.tag || `alert-${Date.now()}`).slice(0, 80),
  };

  try {
    const privateJWK = vapidKeysToJwk(
      String(env.VAPID_PUBLIC_KEY).trim(),
      String(env.VAPID_PRIVATE_KEY).trim(),
    );

    /** @type {Record<string, any>} */
    const messageOptions = {
      ttl: 60 * 60 * 12,
      urgency: "high",
    };
    // Apple is picky about Topic; omit for Apple endpoints.
    if (!/web\.push\.apple\.com/i.test(endpoint) && payload.tag) {
      messageOptions.topic = String(payload.tag).replace(/[^A-Za-z0-9\-_]/g, "").slice(0, 32);
    }

    const built = await buildPushHTTPRequest({
      privateJWK,
      subscription: {
        endpoint,
        keys: {
          p256dh: String(subscription.p256dh),
          auth: String(subscription.auth),
        },
      },
      message: {
        payload,
        adminContact: vapidSubject(env),
        options: messageOptions,
      },
    });

    const res = await fetch(built.endpoint || endpoint, {
      method: "POST",
      headers: built.headers,
      body: built.body,
    });
    const gone = res.status === 404 || res.status === 410;
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        ok: false,
        status: res.status,
        error: errText.slice(0, 200) || `http_${res.status}`,
        gone,
      };
    }
    return { ok: true, status: res.status, gone: false };
  } catch (e) {
    return {
      ok: false,
      status: 500,
      error: String(e?.message || e).slice(0, 200),
      gone: false,
    };
  }
}
