/**
 * Web Push client helpers for price alerts.
 */

// Keep this ?v= in sync with app.js — a mismatched specifier loads a second
// mylist.js module instance (see the warning in auth.js).
import { apiAuth } from "./mylist.js?v=29";

/** @type {{ vapidPublicKey: string|null, pushReady: boolean, alertsEnabled: boolean, alertsDemo: boolean, monthlyPriceGs: number, uenoSipapAlias: string }|null} */
let publicAlertsConfig = null;

/** Same default as Worker `uenoSipapAlias` / coffee tip. */
const DEFAULT_UENO_SIPAP_ALIAS = "";

/**
 * @returns {Promise<{ vapidPublicKey: string|null, pushReady: boolean, alertsEnabled: boolean, alertsDemo: boolean, monthlyPriceGs: number, uenoSipapAlias: string }>}
 */
export async function loadAlertsPublicConfig() {
  if (publicAlertsConfig) return publicAlertsConfig;
  try {
    const res = await fetch("/api/public-config", { headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => ({}));
    publicAlertsConfig = {
      vapidPublicKey: data.vapid_public_key || null,
      pushReady: Boolean(data.push_ready),
      alertsEnabled: data.alerts_enabled !== false,
      alertsDemo: Boolean(data.alerts_demo),
      monthlyPriceGs: Number(data.monthly_price_gs) || 25000,
      uenoSipapAlias:
        String(data.ueno_sipap_alias || DEFAULT_UENO_SIPAP_ALIAS).trim() || DEFAULT_UENO_SIPAP_ALIAS,
    };
    return publicAlertsConfig;
  } catch {
    // Do not memoize a hard-fail as alertsEnabled:false — that permanently
    // skips the welcome/plans overlay and Alertas for the whole page session.
    return {
      vapidPublicKey: null,
      pushReady: false,
      alertsEnabled: true,
      alertsDemo: false,
      monthlyPriceGs: 25000,
      uenoSipapAlias: DEFAULT_UENO_SIPAP_ALIAS,
    };
  }
}

export function pushSupported() {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/** iPhone/iPad (incl. iPadOS desktop UA). */
export function isIosDevice() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPad|iPhone|iPod/i.test(ua)) return true;
  return navigator.platform === "MacIntel" && Number(navigator.maxTouchPoints || 0) > 1;
}

/** Android phone/tablet (Chrome and WebView UAs). */
export function isAndroidDevice() {
  if (typeof navigator === "undefined") return false;
  return /Android/i.test(navigator.userAgent || "");
}

/** Installed to home screen / standalone display. */
export function isStandaloneDisplay() {
  if (typeof window === "undefined") return false;
  // @ts-ignore — iOS Safari
  if (window.navigator.standalone === true) return true;
  try {
    return window.matchMedia("(display-mode: standalone)").matches;
  } catch {
    return false;
  }
}

/**
 * Why push may be blocked on this device (null if OK to try).
 * @returns {string|null}
 */
export function pushBlockReason() {
  if (!pushSupported()) {
    if (isIosDevice() && !isStandaloneDisplay()) {
      return "En iPhone/iPad: Compartir → «Agregar a inicio» y abrí CanastaPY desde el ícono. Safari en pestaña no permite push.";
    }
    return "Este navegador no soporta notificaciones push.";
  }
  if (isIosDevice() && !isStandaloneDisplay()) {
    return "En iPhone/iPad: instalá la app (Compartir → Agregar a inicio) y abrila desde el ícono para poder recibir alertas.";
  }
  if (typeof Notification !== "undefined" && Notification.permission === "denied") {
    return "Notificaciones bloqueadas. Activálas en la configuración del navegador / sitio y volvé a intentar.";
  }
  return null;
}

/**
 * @returns {"default"|"granted"|"denied"|"unsupported"}
 */
export function notificationPermission() {
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission;
}

/**
 * @param {string} base64String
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
 * @returns {Promise<PushSubscription|null>}
 */
export async function getBrowserPushSubscription() {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

/**
 * Ask for Notification permission immediately (must stay in the user-gesture stack).
 * Call this before any unrelated await/fetch/render.
 * @returns {Promise<"default"|"granted"|"denied"|"unsupported">}
 */
export async function requestNotificationPermissionNow() {
  if (!("Notification" in window)) return "unsupported";
  if (Notification.permission === "granted" || Notification.permission === "denied") {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Request permission + subscribe + register with API.
 * Prefer calling requestNotificationPermissionNow() first from the click handler,
 * then pass { permission } so we don't lose the gesture after awaits.
 *
 * @param {{ permission?: string }} [opts]
 * @returns {Promise<{ ok: boolean, error?: string, permission?: string }>}
 */
export async function enablePushNotifications(opts = {}) {
  const blocked = pushBlockReason();
  if (blocked && notificationPermission() !== "granted") {
    // Still allow retry when already granted but needing resubscribe.
    if (!pushSupported()) {
      return { ok: false, error: blocked };
    }
  }
  if (!pushSupported()) {
    return { ok: false, error: blocked || "Tu navegador no soporta notificaciones push." };
  }

  // Permission FIRST — never await network before this when permission is still default.
  let permission = opts.permission || Notification.permission;
  if (permission !== "granted" && permission !== "denied") {
    permission = await requestNotificationPermissionNow();
  }
  if (permission !== "granted") {
    return {
      ok: false,
      permission,
      error:
        permission === "denied"
          ? "Permiso denegado. Activá notificaciones en la configuración del navegador."
          : blocked || "Necesitamos permiso para enviarte alertas.",
    };
  }

  const cfg = await loadAlertsPublicConfig();
  if (!cfg.alertsEnabled) {
    return { ok: false, error: "Las alertas están deshabilitadas temporalmente.", permission };
  }
  if (!cfg.vapidPublicKey) {
    return { ok: false, error: "Push no está configurado en el servidor.", permission };
  }

  // Ensure SW is registered and active before pushManager.subscribe.
  let reg = await navigator.serviceWorker.getRegistration();
  if (!reg) {
    reg = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  }
  reg = await navigator.serviceWorker.ready;

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.vapidPublicKey),
    });
  }

  const json = sub.toJSON();
  try {
    await apiAuth("/api/me/push", {
      method: "POST",
      body: JSON.stringify({
        endpoint: json.endpoint,
        keys: json.keys,
      }),
    });
  } catch (e) {
    return {
      ok: false,
      permission: "granted",
      error: e?.message || "No se pudo registrar el dispositivo en el servidor.",
    };
  }
  return { ok: true, permission: "granted" };
}

/**
 * Unregister current browser endpoint from API (does not wipe other devices).
 */
export async function disablePushOnThisDevice() {
  if (!pushSupported()) return { ok: true };
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return { ok: true, removed: false };
  const endpoint = sub.endpoint;
  try {
    await apiAuth("/api/me/push", {
      method: "DELETE",
      body: JSON.stringify({ endpoint }),
    });
  } catch {
    /* still unsubscribe locally */
  }
  await sub.unsubscribe().catch(() => {});
  return { ok: true, removed: true };
}

/**
 * @returns {Promise<any>}
 */
export async function fetchAlertsState() {
  return apiAuth("/api/me/alerts");
}

/**
 * Notification history for the Alertas tab.
 * @returns {Promise<{ ok: boolean, unread: number, seen_at: string|null, items: Array<Record<string, any>> }>}
 */
export async function fetchAlertsFeed() {
  return apiAuth("/api/me/alerts/feed");
}

/**
 * Remove one alert from the history (swipe-to-delete).
 * @param {number|string} id
 */
export async function deleteAlertsFeedItem(id) {
  return apiAuth("/api/me/alerts/feed", {
    method: "DELETE",
    body: JSON.stringify({ id: Number(id) }),
  });
}

/** Mark every alert as read (clears the nav badge). */
export async function markAlertsFeedSeen() {
  return apiAuth("/api/me/alerts/feed", {
    method: "POST",
    body: JSON.stringify({ action: "seen" }),
  });
}

/**
 * @param {"start_trial"|"set_enabled"|"set_product"} action
 * @param {Record<string, unknown>} [extra]
 */
export async function postAlertsAction(action, extra = {}) {
  return apiAuth("/api/me/alerts", {
    method: "POST",
    body: JSON.stringify({ action, ...extra }),
  });
}

/**
 * One request for multi-select alert toggles (avoids per-item rate limits).
 * @param {string[]} productIds
 * @param {boolean} enabled
 */
export async function setManyProductAlerts(productIds, enabled) {
  const product_ids = [...new Set((productIds || []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (!product_ids.length) return { ok: true, updated: 0, failed: 0, count: 0, enabled: Boolean(enabled) };
  return postAlertsAction("set_product", { product_ids, enabled: Boolean(enabled) });
}

export async function startAlertsCheckout() {
  return apiAuth("/api/me/alerts/checkout", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

/**
 * @param {string} hash
 * @param {number|null} [pedido]
 */
export async function verifyAlertsPayment(hash, pedido = null) {
  return apiAuth("/api/me/alerts/verify-payment", {
    method: "POST",
    body: JSON.stringify({
      hash,
      pedido_comercio: pedido,
    }),
  });
}

/**
 * Format Gs for UI.
 * @param {number} n
 */
export function formatGs(n) {
  const v = Math.round(Number(n) || 0);
  return `Gs ${v.toLocaleString("es-PY")}`;
}
