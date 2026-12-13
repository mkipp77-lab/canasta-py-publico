/**
 * PWA install banner (Chromium beforeinstallprompt + iOS A2HS tip)
 * and login-page «Instalar app» CTA.
 */

/** localStorage key + quiet period for "Ahora no" on the install banner. */
const INSTALL_DISMISS_KEY = "canastapy_install_dismissed";
const INSTALL_DISMISS_MS = 14 * 24 * 60 * 60 * 1000;

/** @type {BeforeInstallPromptEvent | null} */
let deferredInstallPrompt = null;
/** True once the legal gate is cleared and the install UI may show. */
let installPromptAllowed = false;
let installPromptWired = false;
let loginInstallWired = false;

/**
 * @returns {boolean}
 */
export function isRunningAsInstalledPwa() {
  try {
    if (window.matchMedia("(display-mode: standalone)").matches) return true;
    if (window.matchMedia("(display-mode: fullscreen)").matches) return true;
    if (window.matchMedia("(display-mode: minimal-ui)").matches) return true;
  } catch {
    /* ignore */
  }
  // iOS Safari home-screen launch
  // @ts-ignore — non-standard
  if (typeof navigator !== "undefined" && navigator.standalone === true) return true;
  return false;
}

/**
 * @returns {boolean}
 */
function isIosAddToHomeCandidate() {
  const ua = navigator.userAgent || "";
  const iOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!iOS) return false;
  // Safari (not Chrome/Firefox/Edge on iOS) — only Safari has reliable A2HS.
  const webkit = /WebKit/i.test(ua);
  const other = /CriOS|FxiOS|EdgiOS|OPiOS|mercury/i.test(ua);
  return webkit && !other;
}

/**
 * @returns {boolean}
 */
function isAndroidBrowser() {
  return /Android/i.test(navigator.userAgent || "");
}

/**
 * @returns {boolean}
 */
function wasInstallDismissedRecently() {
  try {
    const raw = localStorage.getItem(INSTALL_DISMISS_KEY);
    if (!raw) return false;
    const at = Number(raw);
    if (!Number.isFinite(at)) return false;
    return Date.now() - at < INSTALL_DISMISS_MS;
  } catch {
    return false;
  }
}

function persistInstallDismiss() {
  try {
    localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
}

function hideInstallPrompt() {
  const el = document.getElementById("installPrompt");
  if (el) {
    el.hidden = true;
    el.setAttribute("aria-hidden", "true");
    el.classList.remove("is-ios");
  }
  document.body.classList.remove("install-prompt-visible");
}

function isLoginViewVisible() {
  const v = document.getElementById("view-login");
  return Boolean(v && !v.hidden);
}

/**
 * @param {"chromium" | "ios"} mode
 */
function showInstallPrompt(mode) {
  // Login already has its own install CTA — avoid a second bottom banner.
  if (isLoginViewVisible()) return;

  const el = document.getElementById("installPrompt");
  const title = document.getElementById("installPromptTitle");
  const desc = document.getElementById("installPromptDesc");
  const installBtn = document.getElementById("installPromptInstall");
  if (!el || !title || !desc) return;

  if (mode === "ios") {
    el.classList.add("is-ios");
    title.textContent = "Instalá CanastaPY";
    desc.textContent =
      'En Safari: tocá Compartir → “Añadir a pantalla de inicio”.';
    if (installBtn) installBtn.hidden = true;
  } else {
    el.classList.remove("is-ios");
    title.textContent = "Instalá CanastaPY";
    desc.textContent = "Acceso rápido como app";
    if (installBtn) installBtn.hidden = false;
  }

  el.hidden = false;
  el.setAttribute("aria-hidden", "false");
  document.body.classList.add("install-prompt-visible");
}

async function hasInstalledRelatedApps() {
  // @ts-ignore — experimental
  if (typeof navigator.getInstalledRelatedApps !== "function") return false;
  try {
    // @ts-ignore
    const apps = await navigator.getInstalledRelatedApps();
    return Array.isArray(apps) && apps.length > 0;
  } catch {
    return false;
  }
}

async function revealInstallPromptIfNeeded() {
  if (!installPromptAllowed) return;
  if (isRunningAsInstalledPwa()) {
    hideInstallPrompt();
    syncLoginInstallUi();
    return;
  }
  if (wasInstallDismissedRecently()) return;
  if (await hasInstalledRelatedApps()) return;
  if (isLoginViewVisible()) return;

  if (deferredInstallPrompt) {
    showInstallPrompt("chromium");
    return;
  }
  if (isIosAddToHomeCandidate()) {
    showInstallPrompt("ios");
  }
}

/**
 * Update login «Instalar app» visibility / hint (hide when already installed).
 */
export function syncLoginInstallUi() {
  wireLoginInstallControls();
  const wrap = document.getElementById("login-install");
  const btn = document.getElementById("login-install-btn");
  const hint = document.getElementById("login-install-hint");
  if (!wrap) return;

  if (isRunningAsInstalledPwa()) {
    wrap.hidden = true;
    return;
  }

  wrap.hidden = false;
  if (hint && !hint.dataset.sticky) {
    hint.hidden = true;
    hint.textContent = "";
  }
  if (btn) {
    btn.disabled = false;
    btn.setAttribute("aria-busy", "false");
  }
}

function setLoginInstallHint(text, { sticky = false } = {}) {
  const hint = document.getElementById("login-install-hint");
  if (!hint) return;
  const msg = String(text || "").trim();
  if (!msg) {
    hint.hidden = true;
    hint.textContent = "";
    delete hint.dataset.sticky;
    return;
  }
  hint.hidden = false;
  hint.textContent = msg;
  if (sticky) hint.dataset.sticky = "1";
  else delete hint.dataset.sticky;
}

/**
 * Trigger browser install flow from an explicit user gesture (login CTA).
 * Chromium/Edge/Samsung: native install sheet when available.
 * iOS Safari: show Add-to-Home-Screen steps (no programmatic install API).
 * @returns {Promise<{ mode: string, ok: boolean }>}
 */
export async function promptInstallApp() {
  syncLoginInstallUi();
  if (isRunningAsInstalledPwa()) {
    setLoginInstallHint("CanastaPY ya está instalada.", { sticky: true });
    return { mode: "installed", ok: true };
  }

  const btn = document.getElementById("login-install-btn");
  if (btn) {
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
  }

  try {
    if (deferredInstallPrompt) {
      try {
        await deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        hideInstallPrompt();
        if (choice?.outcome === "accepted") {
          persistInstallDismiss();
          setLoginInstallHint("Listo: CanastaPY se está instalando.", { sticky: true });
          syncLoginInstallUi();
          return { mode: "chromium", ok: true };
        }
        setLoginInstallHint("Podés instalarla cuando quieras desde este botón.");
        return { mode: "chromium", ok: false };
      } catch {
        setLoginInstallHint("No se pudo abrir el instalador. Probá de nuevo.");
        return { mode: "chromium", ok: false };
      }
    }

    if (isIosAddToHomeCandidate()) {
      setLoginInstallHint(
        'En Safari: tocá Compartir → “Añadir a pantalla de inicio”.',
        { sticky: true },
      );
      showInstallPrompt("ios");
      return { mode: "ios", ok: false };
    }

    if (isAndroidBrowser()) {
      setLoginInstallHint(
        "En Chrome: menú ⋮ → Instalar app / Añadir a pantalla principal.",
        { sticky: true },
      );
      return { mode: "android-manual", ok: false };
    }

    setLoginInstallHint(
      "En el menú del navegador elegí Instalar CanastaPY / Instalar app.",
      { sticky: true },
    );
    return { mode: "manual", ok: false };
  } finally {
    if (btn && !isRunningAsInstalledPwa()) {
      btn.disabled = false;
      btn.setAttribute("aria-busy", "false");
    }
  }
}

function wireLoginInstallControls() {
  if (loginInstallWired) return;
  loginInstallWired = true;
  document.getElementById("login-install-btn")?.addEventListener("click", () => {
    void promptInstallApp();
  });
  syncLoginInstallUi();
}

function wireInstallPromptControls() {
  if (installPromptWired) return;
  installPromptWired = true;

  const installBtn = document.getElementById("installPromptInstall");
  const dismissBtn = document.getElementById("installPromptDismiss");

  installBtn?.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    try {
      await deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
    } catch {
      /* user dismissed native sheet */
    }
    deferredInstallPrompt = null;
    hideInstallPrompt();
  });

  dismissBtn?.addEventListener("click", () => {
    persistInstallDismiss();
    hideInstallPrompt();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    persistInstallDismiss();
    hideInstallPrompt();
    syncLoginInstallUi();
    setLoginInstallHint("CanastaPY ya está instalada.", { sticky: true });
  });

  wireLoginInstallControls();
}

export function enableInstallPrompt() {
  installPromptAllowed = true;
  wireInstallPromptControls();
  syncLoginInstallUi();
  // Small delay so we don't compete with first paint / home movers.
  window.setTimeout(() => {
    void revealInstallPromptIfNeeded();
  }, 1200);
}

window.addEventListener("beforeinstallprompt", (ev) => {
  ev.preventDefault();
  // @ts-ignore — BeforeInstallPromptEvent
  deferredInstallPrompt = ev;
  syncLoginInstallUi();
  void revealInstallPromptIfNeeded();
});
