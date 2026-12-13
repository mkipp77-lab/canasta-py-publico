/**
 * Alerts card, push/trial flows, welcome/plans modal, notification feed.
 * alertsState is exported for Mi lista caps / board toggles in app.js.
 */

import { clearNode, el } from "./dom.js?v=1";
import { isLoggedIn, myListLimit, mylistState } from "./mylist.js?v=29";
import { refreshReceiptsCard } from "./receiptsUi.js?v=2";
import {
  deleteAlertsFeedItem,
  enablePushNotifications,
  fetchAlertsFeed,
  fetchAlertsState,
  formatGs as formatAlertGs,
  getBrowserPushSubscription,
  loadAlertsPublicConfig,
  markAlertsFeedSeen,
  notificationPermission,
  postAlertsAction,
  isAndroidDevice,
  isIosDevice,
  isStandaloneDisplay,
  pushBlockReason,
  pushSupported,
  requestNotificationPermissionNow,
  startAlertsCheckout,
  verifyAlertsPayment,
} from "./push.js?v=18";

/** @type {any} */
let els;
/** @type {(name: string, opts?: object) => void} */
let showView;
/** @type {(slug: string, opts?: object) => void|Promise<void>} */
let openProduct;
/** @type {(scored: any[], days: number) => void} */
let renderMyListBoard;
/** @type {() => string} */
let getView;
/** @type {() => boolean} */
let isDisclaimerOpen;

/**
 * @param {{
 *   els: object,
 *   showView: Function,
 *   openProduct: Function,
 *   renderMyListBoard: Function,
 *   getView: () => string,
 *   isDisclaimerOpen: () => boolean,
 * }} deps
 */
export function initAlertsUi(deps) {
  els = deps.els;
  showView = deps.showView;
  openProduct = deps.openProduct;
  renderMyListBoard = deps.renderMyListBoard;
  getView = deps.getView;
  isDisclaimerOpen = deps.isDisclaimerOpen;
  wireWelcomeModal();
}


/** @type {{
 *   loaded: boolean,
 *   loading: boolean,
 *   subscription: any,
 *   productPrefs: Map<string, boolean>,
 *   recent: any[],
 *   monthlyPriceGs: number,
 *   pushReady: boolean,
 *   pagoparReady: boolean,
 *   uenoSipapAlias: string,
 *   demo: boolean,
 *   hint: string,
 * }} */
export const alertsState = {
  loaded: false,
  loading: false,
  subscription: null,
  productPrefs: new Map(),
  recent: [],
  monthlyPriceGs: 25000,
  pushReady: false,
  /**
   * True when THIS browser has a PushSubscription (not “any device on the account”).
   * Other phones/browsers must still be able to activate independently.
   */
  pushRegistered: false,
  /** Server-side count of endpoints for this user (info only; never disables local CTA). */
  pushDeviceCount: 0,
  pagoparReady: false,
  /** Alias SIPAP Ueno (tips + renovación manual). */
  uenoSipapAlias: "",
  demo: false,
  hint: "",
  /** Welcome / plans overlay: variant computed by the Worker from the real entitlement. */
  welcomeVariant: "",
  /** Server-side «ya la vio» stamp (user_prefs.welcome_seen_at); null → show once. */
  welcomeSeenAt: null,
  /** Unread notifications (nav badge). */
  unread: 0,
  /** @type {Array<Record<string, any>>} */
  feed: [],
  feedLoading: false,
};

function alertsStatusCopy(sub) {
  const price = formatAlertGs(alertsState.monthlyPriceGs);
  if (!sub || sub.status === "none") {
    return `Probá 30 días gratis: alertas ≥3% en toda tu lista. Después, ${price}/mes.`;
  }
  // Pause ≠ expired: entitled users who paused only stop notifications.
  if (sub.has_access && sub.alerts_enabled === false) {
    if (sub.status === "trialing") {
      const days = sub.days_remaining || 0;
      return `Alertas pausadas · prueba con ${days} día(s) restantes. No recibirás avisos hasta reanudar.`;
    }
    if (sub.status === "active") {
      const days = sub.days_remaining || 0;
      return `Alertas pausadas · suscripción activa · ${days} día(s) del período. Tocá «Reanudar alertas» para volver a recibir avisos.`;
    }
    return "Alertas pausadas. Tocá «Reanudar alertas» para volver a recibir avisos.";
  }
  if (sub.status === "trialing" && sub.has_access) {
    const days = sub.days_remaining || 0;
    return `Prueba activa · ${days} día(s) restantes. Alertas ≥3% en toda tu lista. Al vencer se pausan hasta suscribirte.`;
  }
  if (sub.status === "active" && sub.has_access) {
    const days = sub.days_remaining || 0;
    return `Suscripción activa · ${days} día(s) del período actual.`;
  }
  if (sub.status === "past_due") {
    if (!alertsState.pagoparReady) {
      return "Pago pendiente. Renová con transferencia Ueno (abajo) y enviá el comprobante al mismo alias.";
    }
    return "Pago pendiente. Renová con PagoPar para seguir recibiendo alertas.";
  }
  if (sub.status === "expired" || sub.status === "canceled") {
    if (!alertsState.pagoparReady) {
      return `Tu prueba o suscripción venció. Las alertas están pausadas. Renová por ${price}/mes con transferencia Ueno (abajo).`;
    }
    return `Tu prueba o suscripción venció. Las alertas están pausadas. Suscribite por ${price}/mes para reactivarlas.`;
  }
  return "Gestioná tus alertas de precios desde acá.";
}

/**
 * Ask browser permission + register push. Keep requestPermission in the tap gesture
 * (no re-render / network before the permission prompt).
 *
 * Registration with our API requires an active trial/subscription — pass
 * { deferRegister: true } to only ask OS permission (e.g. before start_trial).
 *
 * @param {{ deferRegister?: boolean }} [opts]
 * @returns {Promise<{ ok: boolean, error?: string, permission?: string, registered?: boolean }>}
 */
async function activatePushFromUserGesture(opts = {}) {
  const blocked = pushBlockReason();
  if (blocked && notificationPermission() !== "granted") {
    return { ok: false, error: blocked, permission: notificationPermission(), registered: false };
  }
  const already = notificationPermission();
  let permission = already;
  if (already === "default") {
    permission = await requestNotificationPermissionNow();
  }
  if (permission !== "granted") {
    return {
      ok: false,
      permission,
      registered: false,
      error:
        permission === "denied"
          ? "Permiso denegado. Activá notificaciones en Ajustes del navegador para canastapy.com."
          : blocked || "Necesitamos permiso para enviarte alertas.",
    };
  }
  if (opts.deferRegister) {
    return { ok: true, permission: "granted", registered: false };
  }
  const res = await enablePushNotifications({ permission: "granted" });
  return { ...res, registered: Boolean(res.ok) };
}

/**
 * iOS (or other) install tip — shown in the alerts hint, not a separate accordion.
 * @param {"ios"|"android"|""} [platform]
 */
function openAlertsSetupGuide(platform = "") {
  showView("alerts");
  const ios = platform === "ios" || (platform !== "android" && isIosDevice());
  alertsState.hint = ios
    ? "En iPhone/iPad: abrí canastapy.com en Safari → Compartir → Añadir a pantalla de inicio, y entrá desde el ícono. Después tocá Activar notificaciones."
    : "En Android: Chrome → menú ⋮ → Instalar app / Añadir a pantalla principal. Abrí la app instalada y tocá Activar notificaciones.";
  if (els.alertsHint) els.alertsHint.textContent = alertsState.hint;
  window.requestAnimationFrame(() => {
    els.alertsCard?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

/**
 * Start the 30-day trial from a user gesture (Alertas card or welcome modal).
 * Order matters: OS permission first (the tap gesture is still alive), then
 * `start_trial` so the API grants access, then register this device's endpoint.
 *
 * @param {(msg: string) => void} [onProgress] Extra sink for the status copy.
 */
async function runStartTrialFlow(onProgress) {
  const setHint = (msg) => {
    alertsState.hint = msg;
    if (els.alertsHint) els.alertsHint.textContent = msg;
    onProgress?.(msg);
  };

  setHint("Solicitando permiso de notificaciones…");
  const permRes = await activatePushFromUserGesture({ deferRegister: true });

  setHint("Activando prueba…");
  const res = await postAlertsAction("start_trial");
  alertsState.subscription = res.subscription || res;

  let pushRes = permRes;
  if (permRes.permission === "granted") {
    setHint("Registrando este dispositivo…");
    pushRes = await activatePushFromUserGesture();
    alertsState.pushRegistered = Boolean(pushRes.registered);
  }
  if (pushRes.registered) {
    setHint("Prueba + notificaciones listas en este dispositivo.");
  } else if (permRes.permission === "granted") {
    setHint(
      pushRes.error ||
        "Permiso OK, pero no se registró el dispositivo. Tocá «Activar notificaciones».",
    );
  } else {
    setHint(
      permRes.error || "Prueba activada. Tocá «Activar notificaciones» para permitir el aviso.",
    );
  }

  await loadAlertsState(true);
  for (const { g } of mylistState.scored) {
    const pid = String(g.product_id || g.id || "");
    if (pid) alertsState.productPrefs.set(pid, true);
  }
  renderMyListBoard?.(mylistState.scored, mylistState.days);
}

/**
 * Trial/Pro chrome: navy+red accents + chip (not a full dark shell).
 * Driven by subscription.has_access so paused alerts still count as entitled.
 */
export function syncPremiumChrome() {
  const sub = alertsState.subscription;
  const access = isLoggedIn() && Boolean(sub?.has_access);
  document.body.classList.toggle("session-pro", access);

  const chip = document.getElementById("nav-pro-chip");
  if (chip) {
    chip.hidden = !access;
    if (access) {
      chip.textContent = sub?.status === "trialing" ? "Prueba" : "Pro";
      chip.title =
        sub?.status === "trialing"
          ? "Prueba Pro activa"
          : "Plan Pro activo";
    }
  }

  const proCard = document.getElementById("account-pro-card");
  const proTitle = document.getElementById("account-pro-title");
  const proCopy = document.getElementById("account-pro-copy");
  if (proCard) {
    proCard.hidden = !access;
    if (access) {
      const lim = myListLimit(sub);
      const days = Number(sub?.days_remaining) || 0;
      if (proTitle) {
        proTitle.textContent = sub?.status === "trialing" ? "Prueba Pro" : "Plan Pro";
      }
      if (proCopy) {
        if (sub?.status === "trialing") {
          proCopy.textContent = `Activa · ${days} día(s). Alertas, facturas y hasta ${lim} productos en Mi lista.`;
        } else if (sub?.status === "active") {
          proCopy.textContent = `Suscripción activa · ${days} día(s) del período · hasta ${lim} productos · alertas y facturas.`;
        } else {
          proCopy.textContent = `Acceso Pro · hasta ${lim} productos · alertas y facturas.`;
        }
      }
    }
  }
}

/**
 * «Ver planes» lives in Cuenta only — and only for logged-in users without
 * trial/Pro. First look is the one-time welcome modal.
 */
export function syncAccountPlansCard() {
  const card = document.getElementById("account-plans-card");
  if (!card) return;
  if (!isLoggedIn() || !alertsState.loaded) {
    card.hidden = true;
    syncPremiumChrome();
    return;
  }
  card.hidden = Boolean(alertsState.subscription?.has_access);
  syncPremiumChrome();
}

export function renderAlertsCard() {
  if (!els.alertsCard || !els.alertsActions) return;
  if (!isLoggedIn()) {
    els.alertsCard.hidden = true;
    syncAccountPlansCard();
    return;
  }
  els.alertsCard.hidden = false;
  if (els.alertsStatusLine) {
    els.alertsStatusLine.textContent = alertsStatusCopy(alertsState.subscription);
  }
  if (els.alertsHint) {
    els.alertsHint.textContent = alertsState.hint || "";
  }
  clearNode(els.alertsActions);
  const sub = alertsState.subscription;
  const access = Boolean(sub?.has_access);
  const perm = notificationPermission();
  const block = pushBlockReason();
  const deviceRegistered = Boolean(alertsState.pushRegistered);

  syncAccountPlansCard();

  if (!sub || sub.status === "none" || (!access && !sub.trial_used)) {
    const startBtn = el("button", {
      type: "button",
      className: "primary alerts-cta",
      text: "Probar 30 días gratis",
      onClick: async () => {
        startBtn.disabled = true;
        try {
          await runStartTrialFlow();
        } catch (e) {
          alertsState.hint = e?.message || "No se pudo iniciar la prueba.";
          renderAlertsCard();
        }
      },
    });
    els.alertsActions.appendChild(startBtn);
  }

  if (access) {
    // Per-device: never treat “another phone already registered” as done here.
    // iOS Safari (tab): PushManager missing until installed to Home Screen.
    const iosNeedsInstall = isIosDevice() && !isStandaloneDisplay() && !pushSupported();
    const pushLabel = iosNeedsInstall
      ? "Push no compatible · instalá la app"
      : !pushSupported()
        ? "Push no compatible"
        : deviceRegistered
          ? "Notificaciones activas ✓"
          : perm === "granted"
            ? "Completar registro push"
            : alertsState.pushDeviceCount > 0
              ? "Activar en este dispositivo"
              : "Activar notificaciones";
    const runPushActivate = async (btn) => {
      // Do NOT re-render before the permission prompt — it breaks the user gesture on mobile.
      btn.disabled = true;
      alertsState.hint = "Solicitando permiso del navegador…";
      if (els.alertsHint) els.alertsHint.textContent = alertsState.hint;
      try {
        const res = await activatePushFromUserGesture();
        alertsState.pushRegistered = Boolean(res.registered);
        if (!res.ok) {
          alertsState.hint = res.error || "No se pudo activar push.";
        } else {
          alertsState.hint = "Listo. Te avisaremos en este dispositivo.";
          alertsState.pushDeviceCount = Math.max(1, Number(alertsState.pushDeviceCount) || 0);
        }
      } catch (e) {
        alertsState.hint = e?.message || "Error al activar notificaciones.";
        alertsState.pushRegistered = false;
      }
      renderAlertsCard();
    };
    const pushBtn = el("button", {
      type: "button",
      className: deviceRegistered ? "ghost alerts-cta" : "primary alerts-cta",
      text: pushLabel,
      title: iosNeedsInstall
        ? "En iPhone/iPad hay que instalar CanastaPY en el inicio para recibir avisos"
        : undefined,
      // Status chip when linked; iOS-without-app stays clickable → install guide.
      disabled: (!pushSupported() && !iosNeedsInstall) || deviceRegistered,
      onClick: async () => {
        if (iosNeedsInstall) {
          openAlertsSetupGuide("ios");
          return;
        }
        await runPushActivate(pushBtn);
      },
    });
    els.alertsActions.appendChild(pushBtn);

    if (deviceRegistered && pushSupported()) {
      const relinkBtn = el("button", {
        type: "button",
        className: "ghost alerts-cta",
        text: "Volver a vincular",
        title: "Útil si restableciste permisos o cambiaste de cuenta en este navegador",
        onClick: async () => runPushActivate(relinkBtn),
      });
      els.alertsActions.appendChild(relinkBtn);
    }

    if (block && !deviceRegistered) {
      els.alertsActions.appendChild(
        el("p", { className: "alerts-hint meta", text: block }),
      );
    } else if (perm === "granted" && !deviceRegistered) {
      els.alertsActions.appendChild(
        el("p", {
          className: "alerts-hint meta",
          text: "Permiso OK en este dispositivo, pero falta registrarlo en CanastaPY. Tocá el botón de arriba.",
        }),
      );
    } else if (!deviceRegistered && alertsState.pushDeviceCount > 0) {
      els.alertsActions.appendChild(
        el("p", {
          className: "alerts-hint meta",
          text: "Ya tenés avisos en otro dispositivo. Activá también en este teléfono o navegador.",
        }),
      );
    }

    const pauseBtn = el("button", {
      type: "button",
      className: "ghost alerts-cta",
      text: sub.alerts_enabled === false ? "Reanudar alertas" : "Pausar alertas",
      onClick: async () => {
        pauseBtn.disabled = true;
        try {
          const next = sub.alerts_enabled === false;
          const res = await postAlertsAction("set_enabled", { enabled: next });
          alertsState.subscription = res.subscription || alertsState.subscription;
          alertsState.hint = next ? "Alertas reanudadas." : "Alertas pausadas.";
          await loadAlertsState(true);
        } catch (e) {
          alertsState.hint = e?.message || "No se pudo cambiar.";
          renderAlertsCard();
        }
      },
    });
    els.alertsActions.appendChild(pauseBtn);

    // Alert threshold — paid perk. Trial locked at 3%; paid pick 3/5/10/15.
    const isPaid = sub.status === "active";
    const currentPct = Number(sub.alert_pct_threshold) || 3;
    const thresholdRow = el("div", { className: "alerts-threshold-row" }, [
      el("span", { className: "meta alerts-threshold-label", text: "Avisar con cambios de:" }),
    ]);
    for (const pct of [3, 5, 10, 15]) {
      const active = pct === currentPct;
      const pctBtn = el("button", {
        type: "button",
        className: `alerts-threshold-btn${active ? " active" : ""}`,
        text: `${pct}%`,
        disabled: !isPaid || active,
        "aria-pressed": active ? "true" : "false",
        onClick: async () => {
          pctBtn.disabled = true;
          try {
            const res = await postAlertsAction("set_threshold", { pct });
            if (res.subscription) alertsState.subscription = res.subscription;
            alertsState.hint = `Listo: te avisamos con subas o bajas de ${pct}% o más.`;
          } catch (e) {
            alertsState.hint = e?.message || "No se pudo guardar el umbral.";
          }
          renderAlertsCard();
        },
      });
      thresholdRow.appendChild(pctBtn);
    }
    if (!isPaid) {
      thresholdRow.appendChild(
        el("span", {
          className: "meta alerts-threshold-lock",
          text: "Fijo en 3% durante la prueba · con la suscripción elegís 3/5/10/15%.",
        }),
      );
    }
    els.alertsActions.appendChild(thresholdRow);
  }

  // Paywall only without entitlement — never when paused (has_access + alerts_enabled=false).
  const needsPay =
    sub &&
    !access &&
    (sub.status === "expired" ||
      sub.status === "canceled" ||
      sub.status === "past_due" ||
      Boolean(sub.trial_used));
  if (needsPay) {
    if (alertsState.pagoparReady) {
      const payBtn = el("button", {
        type: "button",
        className: "primary alerts-cta",
        text: `Suscribirme · ${formatAlertGs(alertsState.monthlyPriceGs)}/mes`,
        onClick: async () => {
          payBtn.disabled = true;
          alertsState.hint = "Abriendo PagoPar…";
          renderAlertsCard();
          try {
            const res = await startAlertsCheckout();
            if (res.checkout_url) {
              window.location.href = res.checkout_url;
              return;
            }
            alertsState.hint = "No se pudo obtener el link de pago.";
          } catch (e) {
            alertsState.hint = e?.message || "Error al iniciar el pago.";
          }
          renderAlertsCard();
        },
      });
      els.alertsActions.appendChild(payBtn);
    } else {
      // Until PagoPar is configured: renew via Ueno SIPAP alias + comprobante.
      const price = formatAlertGs(alertsState.monthlyPriceGs);
      const alias = String(alertsState.uenoSipapAlias || "").trim();
      const aliasCode = el("code", { text: alias });
      const copyBtn = el("button", {
        type: "button",
        className: "coffee-copy",
        text: "Copiar",
        onClick: async () => {
          try {
            await navigator.clipboard.writeText(alias);
          } catch {
            const r = document.createRange();
            r.selectNodeContents(aliasCode);
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(r);
            try {
              document.execCommand("copy");
            } catch {
              /* ignore */
            }
            sel?.removeAllRanges();
          }
          copyBtn.textContent = "Copiado";
          copyBtn.classList.add("copied");
          window.setTimeout(() => {
            copyBtn.textContent = "Copiar";
            copyBtn.classList.remove("copied");
          }, 1600);
        },
      });
      els.alertsActions.appendChild(
        el("div", { className: "alerts-renew" }, [
          el("p", {
            className: "alerts-renew-lead",
            text: `Renová por ${price}/mes`,
          }),
          el("div", { className: "coffee-alias" }, [
            el("span", {
              className: "coffee-alias-label",
              text: "Alias · Ueno (transferencia SIPAP)",
            }),
            el("div", { className: "coffee-alias-row" }, [aliasCode, copyBtn]),
          ]),
          el("p", {
            className: "alerts-renew-note meta",
            text: `Transferí ${price} al alias y enviá el comprobante a ese mismo correo. Te reactivamos las alertas al verificar el pago.`,
          }),
        ]),
      );
      if (
        !alertsState.hint ||
        /PagoPar|pagopar/i.test(alertsState.hint)
      ) {
        alertsState.hint = "";
        if (els.alertsHint) els.alertsHint.textContent = "";
      }
    }
  }

  if (alertsState.demo) {
    const demoRow = el("div", { className: "alerts-demo-row" }, [
      el("span", { className: "meta alerts-demo-label", text: "Demo:" }),
    ]);
    const mkDemo = (label, action, extra = {}) =>
      el("button", {
        type: "button",
        className: "ghost alerts-cta alerts-demo-btn",
        text: label,
        onClick: async () => {
          alertsState.hint = `Demo · ${label}…`;
          if (els.alertsHint) els.alertsHint.textContent = alertsState.hint;
          try {
            let pushRes = null;
            if (action === "demo_trial" || action === "demo_paid") {
              // OS permission first, register after entitlement exists.
              const permRes = await activatePushFromUserGesture({ deferRegister: true });
              const res = await postAlertsAction(action, extra);
              if (res.subscription) alertsState.subscription = res.subscription;
              if (permRes.permission === "granted") {
                pushRes = await activatePushFromUserGesture();
                alertsState.pushRegistered = Boolean(pushRes.registered);
              } else {
                pushRes = permRes;
              }
              if (pushRes?.registered) {
                alertsState.hint = `${label} + notificaciones listas.`;
              } else {
                alertsState.hint =
                  pushRes?.error ||
                  `${label} ok. Tocá «Completar registro push» / «Activar notificaciones».`;
              }
            } else {
              const res = await postAlertsAction(action, extra);
              if (res.subscription) alertsState.subscription = res.subscription;
              if (action === "demo_notify") {
                const sent = res.dispatched?.sent || 0;
                const claimed = res.dispatched?.claimed || 0;
                if (!sent) {
                  alertsState.hint =
                    "Alerta encolada pero sin push: tocá «Completar registro push» y después Alerta ↓ otra vez.";
                } else {
                  alertsState.hint = res.dispatched?.skipped
                    ? `Alerta encolada (${res.enqueued?.name || "producto"}). Push no configurado.`
                    : `Alerta demo: ${res.enqueued?.name || "ok"} · push enviados ${sent}/${claimed}.`;
                }
              } else if (action === "demo_reset") {
                alertsState.hint = "Demo reiniciado.";
                alertsState.pushRegistered = false;
              } else if (action === "demo_expire") {
                alertsState.hint = "Suscripción demo vencida.";
              }
            }
            await loadAlertsState(true);
            renderMyListBoard?.(mylistState.scored, mylistState.days);
          } catch (e) {
            alertsState.hint = e?.message || "Falló la acción demo.";
            renderAlertsCard();
          }
        },
      });
    demoRow.appendChild(mkDemo("Trial", "demo_trial"));
    demoRow.appendChild(mkDemo("Pago", "demo_paid"));
    demoRow.appendChild(mkDemo("Alerta ↓", "demo_notify", { direction: "down", pct: 5 }));
    demoRow.appendChild(mkDemo("Alerta ↑", "demo_notify", { direction: "up", pct: 5 }));
    demoRow.appendChild(mkDemo("Vencer", "demo_expire"));
    demoRow.appendChild(mkDemo("Reset", "demo_reset"));
    els.alertsActions.appendChild(demoRow);
  }
}


/** In-flight alerts load so concurrent callers await the same fetch. */
let alertsLoadPromise = null;

export async function loadAlertsState(force = false) {
  if (!isLoggedIn()) return;
  if (alertsState.loaded && !force) {
    renderAlertsCard();
    void refreshReceiptsCard();
    // Do NOT maybeShowWelcome here — re-entering Mi lista used to re-open the
    // plans overlay on mobile and felt like the page restarted.
    return;
  }
  if (alertsLoadPromise) {
    try {
      await alertsLoadPromise;
    } catch {
      /* surfaced by the original caller */
    }
    return;
  }
  alertsState.loading = true;
  alertsLoadPromise = (async () => {
    try {
      const pub = await loadAlertsPublicConfig();
      alertsState.monthlyPriceGs = pub.monthlyPriceGs;
      alertsState.pushReady = pub.pushReady;
      alertsState.demo = Boolean(pub.alertsDemo);
      if (pub.uenoSipapAlias) alertsState.uenoSipapAlias = pub.uenoSipapAlias;
      if (!pub.alertsEnabled) {
        if (els.alertsCard) els.alertsCard.hidden = true;
        // Still show the free/trial/pro comparison once per account.
        if (!alertsState.welcomeVariant) alertsState.welcomeVariant = "trial_available";
        maybeShowWelcome();
        return;
      }
      const data = await fetchAlertsState();
      alertsState.subscription = data.subscription || null;
      mylistState.listLimit = myListLimit(alertsState.subscription);
      alertsState.recent = Array.isArray(data.recent) ? data.recent : [];
      alertsState.productPrefs = new Map();
      for (const row of data.product_prefs || []) {
        if (row?.product_id) {
          alertsState.productPrefs.set(String(row.product_id), row.enabled !== false);
        }
      }
      alertsState.pushReady = data.push_ready !== false && pub.pushReady;
      // Local PushSubscription only — never lock the CTA from another device's row.
      alertsState.pushDeviceCount = Number(data.push_device_count || 0) || 0;
      const localSub = await getBrowserPushSubscription().catch(() => null);
      alertsState.pushRegistered = Boolean(localSub);
      alertsState.pagoparReady = Boolean(data.pagopar_ready);
      alertsState.demo = Boolean(data.alerts_demo) || pub.alertsDemo;
      if (data.monthly_price_gs) alertsState.monthlyPriceGs = Number(data.monthly_price_gs);
      if (data.ueno_sipap_alias) {
        alertsState.uenoSipapAlias = String(data.ueno_sipap_alias).trim();
      }
      alertsState.unread = Number(data.alerts_unread) || 0;
      applyWelcomeFromServer(data.welcome);
      alertsState.loaded = true;
      // New device / other browser: nudge if account already has push elsewhere.
      const accessNow = Boolean(alertsState.subscription?.has_access);
      if (
        accessNow &&
        !alertsState.pushRegistered &&
        alertsState.pushDeviceCount > 0 &&
        !alertsState.hint
      ) {
        alertsState.hint =
          "Activá notificaciones en este dispositivo para recibir avisos aquí también.";
      }
      renderAlertsCard();
      updateAlertsNav();
      maybeShowWelcome();
      // Quiet rebind: same browser after account switch, or permission already granted.
      void maybeSyncPushRegistrationQuiet();
      void refreshReceiptsCard();
    } catch (e) {
      alertsState.hint = e?.message || "No se pudo cargar alertas.";
      if (els.alertsCard) {
        els.alertsCard.hidden = false;
        renderAlertsCard();
      }
      // Welcome should not depend on a perfect alerts fetch.
      if (!alertsState.welcomeSeenAt && !alertsState.welcomeVariant) {
        alertsState.welcomeVariant = "trial_available";
      }
      maybeShowWelcome();
      void refreshReceiptsCard();
      throw e;
    } finally {
      alertsState.loading = false;
      alertsLoadPromise = null;
    }
  })();
  try {
    await alertsLoadPromise;
  } catch {
    /* hint already set */
  }
}

/**
 * If OS permission is already granted, (re)register this endpoint for the
 * current user. New device without permission is untouched (CTA stays primary).
 * Account switch on the same browser reassigns endpoint via ON CONFLICT.
 */
async function maybeSyncPushRegistrationQuiet() {
  if (!isLoggedIn()) return;
  if (!Boolean(alertsState.subscription?.has_access)) return;
  if (!pushSupported()) return;
  if (notificationPermission() !== "granted") return;
  try {
    const res = await enablePushNotifications({ permission: "granted" });
    const linked = Boolean(res.ok);
    if (linked !== alertsState.pushRegistered) {
      alertsState.pushRegistered = linked;
      if (linked && !alertsState.hint) {
        alertsState.hint = "Notificaciones vinculadas en este dispositivo.";
      }
      renderAlertsCard();
    } else if (linked) {
      alertsState.pushRegistered = true;
    }
  } catch {
    /* best-effort; user can tap Activar / Volver a vincular */
  }
}

/**
 * Show the Alertas nav tab only for subscribers (trial or paid) and keep the
 * unread badge in sync.
 */
export function updateAlertsNav() {
  if (!els.navAlerts) return;
  const show = isLoggedIn() && Boolean(alertsState.subscription?.has_access);
  els.navAlerts.hidden = !show;
  if (els.alertsNavBadge) {
    const n = Number(alertsState.unread) || 0;
    els.alertsNavBadge.hidden = !show || n <= 0;
    els.alertsNavBadge.textContent = n > 9 ? "9+" : String(n);
  }
  syncPremiumChrome();
  syncAccountPlansCard();
}

/**
 * Bienvenida / planes overlay.
 *
 * Shown once per ACCOUNT: the server keeps `welcome_seen_at` in `user_prefs`
 * (GET /api/me/alerts → `welcome`), so switching phone or browser does not
 * bring it back. Reopenable any time with the «Ver planes» buttons.
 * The variant comes from the Worker (`welcomePlanVariant`) so the headline can
 * never claim a trial the account does not actually have.
 */
export const welcomeState = {
  open: false,
  wired: false,
  busy: false,
  /** Auto-show was requested while the legal gate was still blocking the app. */
  pendingAutoShow: false,
  /** True after we auto-opened once this page lifetime — never re-nag on Mi lista taps. */
  autoShown: false,
  /** @type {HTMLElement|null} */
  lastFocus: null,
};

export const WELCOME_SEEN_SESSION_KEY = "canasta_welcome_seen_v1";

/** Prefer server stamp; never wipe a local/session optimistic «ya la vi». */
function applyWelcomeFromServer(welcome) {
  alertsState.welcomeVariant = String(
    welcome?.variant || alertsState.welcomeVariant || "trial_available",
  );
  const serverSeen = welcome?.seen_at || null;
  if (serverSeen) {
    alertsState.welcomeSeenAt = serverSeen;
    try {
      sessionStorage.setItem(WELCOME_SEEN_SESSION_KEY, serverSeen);
    } catch {
      /* private mode */
    }
    return;
  }
  if (alertsState.welcomeSeenAt) return;
  try {
    const cached = sessionStorage.getItem(WELCOME_SEEN_SESSION_KEY);
    if (cached) alertsState.welcomeSeenAt = cached;
  } catch {
    /* private mode */
  }
}

/**
 * @param {string} variant
 * @param {any} sub
 */
function welcomeCopyFor(variant, sub) {
  const price = formatAlertGs(alertsState.monthlyPriceGs);
  const days = Number(sub?.days_remaining) || 0;
  if (variant === "trial_active") {
    const left = days > 0 ? ` Te quedan ${days} día(s).` : "";
    return {
      eyebrow: "Bienvenido a CanastaPY",
      title: "Pro activado con tu prueba de 30 días",
      lede:
        `Tenés Pro: avisos, análisis de factura y lista ampliada.${left} Al terminar, eso se` +
        ` pausa y podés seguir con Pro por ${price} al mes.`,
    };
  }
  if (variant === "pro_active") {
    const left = days > 0 ? ` Te quedan ${days} día(s) de este período.` : "";
    return {
      eyebrow: "Gracias por bancar CanastaPY",
      title: "Plan Pro activo",
      lede:
        `Tenés todo desbloqueado: avisos, análisis de factura, umbral 3/5/10/15% y lista de` +
        ` 60 productos.${left}`,
    };
  }
  if (variant === "expired") {
    return {
      eyebrow: "Tu acceso Pro venció",
      title: `Seguí con Pro por ${price} al mes`,
      lede:
        "Avisos y análisis de factura están pausados. Con Pro vuelven: ticket con ahorro," +
        " avisos al celular, umbral a elección y lista de 60. El comparador y Mi lista (30)" +
        " siguen gratis.",
    };
  }
  if (variant === "trial_available") {
    return {
      eyebrow: "Bienvenido a CanastaPY",
      title: "Tenés 30 días de Pro gratis",
      lede:
        "Activala y desbloqueás Pro: avisos al celular, análisis de factura y más cupo en" +
        ` tu lista. No pedimos tarjeta. Después seguís con Pro por ${price} al mes, o te` +
        " quedás en el plan gratis.",
    };
  }
  return {
    eyebrow: "Planes de CanastaPY",
    title: "Gratis vs Pro",
    lede: `La prueba de 30 días es Pro. Después Pro cuesta ${price} al mes.`,
  };
}

/** Jump to Notificaciones (trial CTA, umbral, panel de renovación Ueno). */
function goToAlertsCard() {
  showView("alerts");
  window.requestAnimationFrame(() => {
    els.alertsCard?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function renderWelcomeModal() {
  const titleEl = document.getElementById("welcomeTitle");
  const ledeEl = document.getElementById("welcomeLede");
  const eyebrowEl = document.getElementById("welcomeEyebrow");
  const priceEl = document.getElementById("welcomeProPrice");
  const actionsEl = document.getElementById("welcomeActions");
  if (!titleEl || !ledeEl || !actionsEl) return;

  const variant = alertsState.welcomeVariant || "plans";
  const copy = welcomeCopyFor(variant, alertsState.subscription);
  if (eyebrowEl) eyebrowEl.textContent = copy.eyebrow;
  titleEl.textContent = copy.title;
  ledeEl.textContent = copy.lede;
  if (priceEl) priceEl.textContent = `${formatAlertGs(alertsState.monthlyPriceGs)}/mes`;

  clearNode(actionsEl);
  const status = document.getElementById("welcomeStatus");
  const setStatus = (msg) => {
    if (status) status.textContent = msg || "";
  };

  if (variant === "trial_available") {
    const startBtn = el("button", {
      type: "button",
      className: "primary welcome-cta",
      text: "Activar prueba gratis",
      onClick: async () => {
        if (welcomeState.busy) return;
        welcomeState.busy = true;
        startBtn.disabled = true;
        try {
          await runStartTrialFlow(setStatus);
        } catch (e) {
          setStatus(e?.message || "No se pudo iniciar la prueba.");
          startBtn.disabled = false;
        } finally {
          welcomeState.busy = false;
        }
      },
    });
    actionsEl.appendChild(startBtn);
    actionsEl.appendChild(
      el("button", {
        type: "button",
        className: "ghost welcome-cta",
        text: "Ahora no",
        onClick: () => closeWelcomeModal(),
      }),
    );
  } else if (variant === "expired") {
    actionsEl.appendChild(
      el("button", {
        type: "button",
        className: "primary welcome-cta",
        text: "Cómo activar Pro",
        onClick: () => {
          closeWelcomeModal();
          goToAlertsCard();
        },
      }),
    );
    actionsEl.appendChild(
      el("button", {
        type: "button",
        className: "ghost welcome-cta",
        text: "Ahora no",
        onClick: () => closeWelcomeModal(),
      }),
    );
  } else if (variant === "trial_active" || variant === "pro_active") {
    actionsEl.appendChild(
      el("button", {
        type: "button",
        className: "primary welcome-cta",
        text: "Ir a Mi lista",
        onClick: () => {
          closeWelcomeModal();
          goToAlertsCard();
        },
      }),
    );
    actionsEl.appendChild(
      el("button", {
        type: "button",
        className: "ghost welcome-cta",
        text: "Entendido",
        onClick: () => closeWelcomeModal(),
      }),
    );
  } else {
    actionsEl.appendChild(
      el("button", {
        type: "button",
        className: "ghost welcome-cta",
        text: "Cerrar",
        onClick: () => closeWelcomeModal(),
      }),
    );
  }
}

export function wireWelcomeModal() {
  if (welcomeState.wired) return;
  welcomeState.wired = true;
  document.getElementById("welcomeCloseBtn")?.addEventListener("click", () => closeWelcomeModal());
  document.getElementById("welcomeOverlay")?.addEventListener("click", (ev) => {
    if (ev.target === ev.currentTarget) closeWelcomeModal();
  });
  document.addEventListener("keydown", (ev) => {
    if (welcomeState.open && ev.key === "Escape") closeWelcomeModal();
  });
  document.querySelectorAll("[data-welcome-open]").forEach((btn) => {
    btn.addEventListener("click", () => openWelcomeModal());
  });
}

export function openWelcomeModal() {
  if (!isLoggedIn()) return;
  const overlay = document.getElementById("welcomeOverlay");
  if (!overlay) return;
  wireWelcomeModal();
  renderWelcomeModal();
  welcomeState.lastFocus = /** @type {HTMLElement|null} */ (document.activeElement);
  welcomeState.open = true;
  overlay.hidden = false;
  const panel = overlay.querySelector(".welcome-panel");
  // Always start at the title — tall plan tables used to open scrolled to the CTAs.
  if (panel) panel.scrollTop = 0;
  overlay.scrollTop = 0;
  window.requestAnimationFrame(() => {
    overlay.classList.add("open");
    if (panel) panel.scrollTop = 0;
    overlay.scrollTop = 0;
  });
  overlay.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
  const status = document.getElementById("welcomeStatus");
  if (status) status.textContent = "";
  window.requestAnimationFrame(() => {
    document.getElementById("welcomeCloseBtn")?.focus({ preventScroll: true });
    if (panel) panel.scrollTop = 0;
    overlay.scrollTop = 0;
  });
}

/**
 * @param {{ markSeen?: boolean }} [opts]
 *   markSeen=false for auth teardown so a racey SIGNED_OUT cannot burn the
 *   once-per-account flag before the user ever reads the plans table.
 */
export function closeWelcomeModal(opts = {}) {
  const markSeen = opts.markSeen !== false;
  const overlay = document.getElementById("welcomeOverlay");
  if (!overlay) return;
  welcomeState.open = false;
  overlay.classList.remove("open");
  overlay.setAttribute("aria-hidden", "true");
  window.setTimeout(() => {
    if (!welcomeState.open) overlay.hidden = true;
  }, 280);
  document.body.style.overflow = "";
  welcomeState.lastFocus?.focus?.({ preventScroll: true });
  welcomeState.lastFocus = null;
  if (markSeen) markWelcomeSeenOnce();
}

/** Persist the account-wide flag once; optimistic so a failed POST cannot re-nag. */
function markWelcomeSeenOnce() {
  if (!isLoggedIn()) return;
  welcomeState.autoShown = true;
  if (!alertsState.welcomeSeenAt) {
    alertsState.welcomeSeenAt = new Date().toISOString();
  }
  try {
    sessionStorage.setItem(WELCOME_SEEN_SESSION_KEY, alertsState.welcomeSeenAt);
  } catch {
    /* private mode */
  }
  postAlertsAction("welcome_seen", { variant: alertsState.welcomeVariant || "" }).catch(() => {
    /* best-effort: sessionStorage + autoShown keep the overlay closed anyway */
  });
}

/** Auto-show on the first session of an account (server flag decides). */
export function maybeShowWelcome() {
  if (!isLoggedIn()) return;
  if (welcomeState.autoShown) return;
  if (welcomeState.open) {
    renderWelcomeModal();
    return;
  }
  if (alertsState.welcomeSeenAt || !alertsState.welcomeVariant) return;
  try {
    if (sessionStorage.getItem(WELCOME_SEEN_SESSION_KEY)) {
      alertsState.welcomeSeenAt = sessionStorage.getItem(WELCOME_SEEN_SESSION_KEY);
      welcomeState.autoShown = true;
      return;
    }
  } catch {
    /* private mode */
  }
  if (mylistState.passwordRecovery) return;
  if (isDisclaimerOpen()) {
    // Legal gate owns the screen; show right after «Aceptar».
    welcomeState.pendingAutoShow = true;
    return;
  }
  // Don't cover the first Mi lista paint — wait until the board finished loading.
  if (mylistState.loading || (getView() === "mylist" && !mylistState.loadedAt)) {
    welcomeState.pendingAutoShow = true;
    return;
  }
  welcomeState.autoShown = true;
  openWelcomeModal();
}

/**
 * Alertas tab: load the notification history, render it with the same
 * title/body the push carried, then mark everything as read.
 */
export async function openAlertsFeedView() {
  if (!els.alertsFeedList || alertsState.feedLoading) return;
  alertsState.feedLoading = true;
  if (els.alertsFeedStatus) {
    els.alertsFeedStatus.textContent = alertsState.feed.length ? "" : "Cargando…";
  }
  try {
    const feed = await fetchAlertsFeed();
    alertsState.feed = Array.isArray(feed?.items) ? feed.items : [];
    alertsState.unread = Number(feed?.unread) || 0;
    renderAlertsFeed();
    if (alertsState.unread > 0) {
      markAlertsFeedSeen()
        .then(() => {
          alertsState.unread = 0;
          updateAlertsNav();
        })
        .catch(() => {});
    } else {
      updateAlertsNav();
    }
  } catch (e) {
    if (els.alertsFeedStatus) {
      els.alertsFeedStatus.textContent = e?.message || "No se pudieron cargar las alertas.";
    }
  } finally {
    alertsState.feedLoading = false;
  }
}

function renderAlertsFeed() {
  if (!els.alertsFeedList) return;
  clearNode(els.alertsFeedList);
  if (els.alertsFeedStatus) els.alertsFeedStatus.textContent = "";
  const items = alertsState.feed;
  if (!items.length) {
    els.alertsFeedList.appendChild(
      el("p", {
        className: "alerts-feed-empty meta",
        text: "Cuando un producto de tu lista cambie de precio según tu umbral, el aviso aparece acá.",
      }),
    );
    return;
  }
  for (const item of items) {
    const when = item.created_at ? new Date(item.created_at) : null;
    const whenLabel =
      when && !Number.isNaN(when.getTime())
        ? when.toLocaleString("es-PY", {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })
        : "";
    const card = el(
      "button",
      {
        type: "button",
        className: `alerts-feed-item${item.unread ? " unread" : ""}`,
        onClick: () => {
          // While the Eliminar button is parked open, a tap just closes it.
          if (row.classList.contains("swiped")) {
            row.classList.remove("swiped");
            card.style.transform = "";
            return;
          }
          const slug = String(item.slug || "").trim();
          if (slug) {
            openProduct(slug, {
              back: "alerts",
              name: String(item.product_name || item.title || ""),
            });
            return;
          }
          showView("mylist");
        },
      },
      [
        el("span", { className: "alerts-feed-dot", "aria-hidden": "true" }),
        el("span", { className: "alerts-feed-main" }, [
          el("span", { className: "alerts-feed-title", text: String(item.title || "Alerta de precio") }),
          el("span", { className: "alerts-feed-body", text: String(item.body || "") }),
        ]),
        el("span", { className: "alerts-feed-time meta", text: whenLabel }),
      ],
    );
    const removeBtn = el("button", {
      type: "button",
      className: "alerts-feed-remove",
      text: "Eliminar",
      "aria-label": "Eliminar alerta",
      onClick: () => removeAlertFromFeed(item, row),
    });
    const row = el("div", { className: "alerts-feed-row" }, [removeBtn, card]);
    attachAlertSwipe(row, card, () => removeAlertFromFeed(item, row));
    els.alertsFeedList.appendChild(row);
  }
}

/**
 * Delete one alert from the history: collapse the row, then persist.
 * Restores the row when the API call fails.
 * @param {Record<string, any>} item
 * @param {HTMLElement} row
 */
async function removeAlertFromFeed(item, row) {
  const id = Number(item?.id);
  if (!Number.isFinite(id)) return;
  row.classList.add("removing");
  try {
    await deleteAlertsFeedItem(id);
    alertsState.feed = alertsState.feed.filter((it) => Number(it?.id) !== id);
    row.remove();
    if (!alertsState.feed.length) renderAlertsFeed();
  } catch (e) {
    row.classList.remove("removing");
    row.classList.remove("swiped");
    if (els.alertsFeedStatus) {
      els.alertsFeedStatus.textContent = e?.message || "No se pudo eliminar la alerta.";
    }
  }
}

/**
 * Swipe left to reveal / confirm delete (iOS-style). Past `COMMIT_PX` the row
 * deletes itself; a shorter swipe just parks the Eliminar button open.
 * @param {HTMLElement} row
 * @param {HTMLElement} card
 * @param {() => void} onDelete
 */
function attachAlertSwipe(row, card, onDelete) {
  const OPEN_PX = 96;
  const COMMIT_PX = 160;
  let startX = 0;
  let startY = 0;
  let dx = 0;
  /** null until the first move decides horizontal vs vertical. */
  let horizontal = null;

  const setOffset = (px) => {
    card.style.transform = px ? `translateX(${px}px)` : "";
  };

  row.addEventListener(
    "touchstart",
    (ev) => {
      if (ev.touches.length !== 1) return;
      startX = ev.touches[0].clientX;
      startY = ev.touches[0].clientY;
      dx = 0;
      horizontal = null;
      card.style.transition = "none";
    },
    { passive: true },
  );

  row.addEventListener(
    "touchmove",
    (ev) => {
      if (ev.touches.length !== 1) return;
      const moveX = ev.touches[0].clientX - startX;
      const moveY = ev.touches[0].clientY - startY;
      if (horizontal === null) {
        if (Math.abs(moveX) < 8 && Math.abs(moveY) < 8) return;
        horizontal = Math.abs(moveX) > Math.abs(moveY);
      }
      if (!horizontal) return;
      // Keep the page from scrolling while dragging the card.
      ev.preventDefault();
      const open = row.classList.contains("swiped") ? -OPEN_PX : 0;
      dx = Math.min(0, open + moveX);
      setOffset(dx);
      row.classList.toggle("will-delete", dx <= -COMMIT_PX);
    },
    { passive: false },
  );

  const finish = () => {
    card.style.transition = "";
    row.classList.remove("will-delete");
    if (horizontal && dx <= -COMMIT_PX) {
      setOffset(0);
      row.classList.remove("swiped");
      onDelete();
      return;
    }
    const parkOpen = horizontal ? dx <= -OPEN_PX / 2 : row.classList.contains("swiped");
    row.classList.toggle("swiped", parkOpen);
    setOffset(parkOpen ? -OPEN_PX : 0);
    horizontal = null;
  };

  row.addEventListener("touchend", finish);
  row.addEventListener("touchcancel", finish);
}

export async function maybeVerifyAlertsPaymentFromUrl() {
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.get("alerts") !== "paid") return;
    const hash = u.searchParams.get("hash") || u.searchParams.get("hash_pedido");
    if (!hash || !isLoggedIn()) return;
    alertsState.hint = "Verificando pago…";
    renderAlertsCard();
    await verifyAlertsPayment(hash, u.searchParams.get("id_pedido_comercio"));
    alertsState.hint = "Pago verificado. ¡Alertas reactivadas!";
    await loadAlertsState(true);
    u.searchParams.delete("alerts");
    u.searchParams.delete("hash");
    u.searchParams.delete("hash_pedido");
    u.searchParams.delete("id_pedido_comercio");
    window.history.replaceState({}, "", u.pathname + u.search + u.hash);
  } catch (e) {
    alertsState.hint = e?.message || "No se pudo verificar el pago.";
    renderAlertsCard();
  }
}
