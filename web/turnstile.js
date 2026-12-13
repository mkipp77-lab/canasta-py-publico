/**
 * Cloudflare Turnstile helpers (explicit render).
 * Auth tokens are verified by Supabase Auth; support tokens by the Worker siteverify.
 *
 * Supabase Auth has captcha protection enabled globally (Dashboard → Auth →
 * Bot and Abuse Protection), so **login also requires a captchaToken** —
 * omitting it fails with `captcha_failed` (verified against prod GoTrue).
 * Tokens are single-use: GoTrue siteverifies them BEFORE checking credentials,
 * so a wrong password still consumes the token. Instead of resetting the
 * widget right after a failed login (which re-challenges the user while they
 * are retyping), callers mark tokens as used (markTurnstileTokenUsed) and get
 * the next one via takeTurnstileToken(), which resets lazily only when the
 * current token was already consumed.
 *
 * SPA note: hiding `#view-login` often destroys the Turnstile iframe. Mounts
 * are serialized per host and we revive the widget when the login view is
 * visible again — overlapping `force` remounts used to wipe a live iframe.
 */

const TURNSTILE_SDK_SRC =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

/** @type {Record<string, string>} */
const HOST_ACTIONS = {
  "auth-turnstile": "canasta-auth",
  "support-turnstile": "canasta-support",
  "receipt-turnstile": "canasta-receipt",
};

/** @type {string|null} */
let sitekeyCache = null;

/** @type {Map<string, string|number>} */
const widgetIds = new Map();

/** @type {Map<string, Promise<boolean>>} */
const mountInflight = new Map();

/** @type {Promise<void> | null} */
let sdkLoadPromise = null;

/** @type {ReturnType<typeof setInterval> | null} */
let authWatchTimer = null;

/** @type {MutationObserver | null} */
let authViewObserver = null;

/**
 * Inject Turnstile api.js once (only when auth/support needs a widget).
 * @returns {Promise<void>}
 */
function ensureTurnstileSdk() {
  if (window.turnstile?.render) return Promise.resolve();
  if (sdkLoadPromise) return sdkLoadPromise;
  sdkLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-canasta-turnstile="1"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("turnstile_sdk_load_failed")),
        { once: true },
      );
      if (window.turnstile?.render) resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = TURNSTILE_SDK_SRC;
    s.async = true;
    s.dataset.canastaTurnstile = "1";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("turnstile_sdk_load_failed"));
    document.head.appendChild(s);
  }).catch((err) => {
    sdkLoadPromise = null;
    throw err;
  });
  return sdkLoadPromise;
}

/**
 * @returns {Promise<string|null>}
 */
export async function loadTurnstileSitekey() {
  if (sitekeyCache !== null) return sitekeyCache || null;
  try {
    const res = await fetch("/api/public-config", { headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => ({}));
    sitekeyCache = data?.turnstile_sitekey ? String(data.turnstile_sitekey).trim() : "";
    return sitekeyCache || null;
  } catch {
    sitekeyCache = "";
    return null;
  }
}

function waitForTurnstileApi(ms = 8000) {
  return new Promise((resolve, reject) => {
    if (window.turnstile?.render) {
      resolve();
      return;
    }
    const start = Date.now();
    const t = setInterval(() => {
      if (window.turnstile?.render) {
        clearInterval(t);
        resolve();
      } else if (Date.now() - start > ms) {
        clearInterval(t);
        reject(new Error("turnstile_sdk_missing"));
      }
    }, 40);
  });
}

/**
 * Prefetch sitekey + SDK so the first login open does not hitch while the
 * Cloudflare script downloads (that late inject felt like a page blink).
 * @returns {Promise<boolean>}
 */
export async function warmTurnstile() {
  try {
    const sitekey = await loadTurnstileSitekey();
    if (!sitekey) return false;
    await ensureTurnstileSdk();
    await waitForTurnstileApi();
    return true;
  } catch {
    return false;
  }
}

/**
 * True when we still have a live Turnstile iframe/input in the host.
 * Widget ids alone are not enough — leaving login and coming back often
 * leaves a stale id with an empty host (widget “disappears”).
 * @param {string} hostId
 */
function widgetDomOk(hostId) {
  const host = document.getElementById(hostId);
  if (!host || host.hidden) return false;
  return Boolean(
    host.querySelector("iframe") ||
      host.querySelector('textarea[name="cf-turnstile-response"]') ||
      host.querySelector('input[name="cf-turnstile-response"]'),
  );
}

/** True while a mount is queued/running or the host shows the loading placeholder. */
function isMountBusy(hostId) {
  if (mountInflight.has(hostId)) return true;
  const host = document.getElementById(hostId);
  return Boolean(host?.classList.contains("is-loading"));
}

/**
 * @param {string} hostId
 * @param {number} [timeoutMs]
 */
async function waitForWidgetDom(hostId, timeoutMs = 2500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (widgetDomOk(hostId)) return true;
    await sleep(80);
  }
  return widgetDomOk(hostId);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Drop a dead widget id so the next mount recreates it.
 * @param {string} hostId
 */
function forgetWidget(hostId) {
  const prev = widgetIds.get(hostId);
  if (prev != null && window.turnstile?.remove) {
    try {
      window.turnstile.remove(prev);
    } catch {
      /* ignore */
    }
  }
  widgetIds.delete(hostId);
  const host = document.getElementById(hostId);
  if (host) {
    host.classList.remove("is-loading");
    if (host.childElementCount) host.replaceChildren();
  }
}

/**
 * @param {HTMLElement} host
 * @param {boolean} loading
 */
function setHostLoading(host, loading) {
  host.classList.toggle("is-loading", loading);
  if (loading) host.setAttribute("aria-busy", "true");
  else host.removeAttribute("aria-busy");
}

/**
 * Actually render (or revive) one host. Always called through the per-host queue.
 * @param {string} hostId
 * @param {{ action?: string, theme?: string, force?: boolean }} options
 * @returns {Promise<boolean>}
 */
async function mountTurnstileNow(hostId, options = {}) {
  const host = document.getElementById(hostId);
  if (!host) return false;

  const force = Boolean(options.force) || (widgetIds.has(hostId) && !widgetDomOk(hostId));

  if (!force && widgetDomOk(hostId)) {
    host.hidden = false;
    setHostLoading(host, false);
    return true;
  }

  const sitekey = await loadTurnstileSitekey();
  if (!sitekey) {
    // Keep auth host visible (placeholder height) so login layout does not jump.
    if (hostId !== "auth-turnstile") host.hidden = true;
    forgetWidget(hostId);
    return false;
  }

  try {
    await ensureTurnstileSdk();
    await waitForTurnstileApi();
  } catch {
    setHostLoading(host, false);
    return false;
  }

  // Another queued job may have revived it while we awaited the SDK.
  if (!force && widgetDomOk(hostId)) {
    host.hidden = false;
    setHostLoading(host, false);
    return true;
  }

  host.hidden = false;
  setHostLoading(host, true);
  forgetWidget(hostId);
  setHostLoading(host, true);

  const action = options.action || HOST_ACTIONS[hostId] || "canasta-auth";
  const theme = options.theme || "light";

  const renderOnce = () => {
    const node = document.getElementById(hostId);
    if (!node || !window.turnstile?.render) return null;
    return window.turnstile.render(node, {
      sitekey,
      theme,
      action,
      size: "normal",
      appearance: "always",
      language: "es",
      "refresh-expired": "auto",
      "expired-callback": () => {
        resetTurnstile(hostId);
      },
      "error-callback": () => {
        // Network / client glitch: queue a serialized remount (do not race).
        window.setTimeout(() => {
          if (!widgetDomOk(hostId)) {
            void mountTurnstile(hostId, { action, force: true });
          }
        }, 700);
        return true;
      },
    });
  };

  let widgetId = renderOnce();
  if (widgetId == null) {
    setHostLoading(host, false);
    return false;
  }
  widgetIds.set(hostId, widgetId);

  let ok = await waitForWidgetDom(hostId, 2800);
  if (!ok) {
    forgetWidget(hostId);
    setHostLoading(host, true);
    widgetId = renderOnce();
    if (widgetId != null) {
      widgetIds.set(hostId, widgetId);
      ok = await waitForWidgetDom(hostId, 2800);
    }
  }

  const live = document.getElementById(hostId);
  if (live) setHostLoading(live, false);
  return ok && widgetDomOk(hostId);
}

/**
 * Render a Turnstile widget once per host. Remounts automatically when the
 * previous iframe was destroyed (common after hiding #view-login).
 * Mounts are serialized so overlapping force remounts cannot wipe each other.
 * @param {string} hostId
 * @param {{ action?: string, theme?: string, force?: boolean }} [options]
 * @returns {Promise<boolean>} true if widget is ready
 */
export async function mountTurnstile(hostId, options = {}) {
  const host = document.getElementById(hostId);
  if (!host) return false;

  const force = Boolean(options.force) || (widgetIds.has(hostId) && !widgetDomOk(hostId));
  if (!force && widgetDomOk(hostId)) {
    host.hidden = false;
    return true;
  }

  const prev = mountInflight.get(hostId) || Promise.resolve(false);
  /** @type {Promise<boolean>} */
  const job = prev
    .catch(() => false)
    .then(() => mountTurnstileNow(hostId, options))
    .finally(() => {
      if (mountInflight.get(hostId) === job) mountInflight.delete(hostId);
    });
  mountInflight.set(hostId, job);
  return job;
}

/**
 * Mount (or revive) the auth Turnstile into #auth-turnstile.
 * Prefer ensureAuthTurnstile() from UI — only force when the iframe is gone.
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<boolean>} true if widget is ready
 */
export async function mountAuthTurnstile(opts = {}) {
  return mountTurnstile("auth-turnstile", {
    action: "canasta-auth",
    force: Boolean(opts.force),
  });
}

/**
 * Revive auth Turnstile if missing; avoid tearing down a healthy widget.
 * Skips while a mount is already in flight (watcher used to remount every
 * 1.8s during load and wipe the iframe mid-challenge).
 * @returns {Promise<boolean>}
 */
export async function ensureAuthTurnstile() {
  const host = document.getElementById("auth-turnstile");
  if (!host) return false;
  host.hidden = false;
  if (widgetDomOk("auth-turnstile")) return true;
  // Wait for an in-flight mount — returning early let callers/watchers
  // queue another force remount and wipe the iframe mid-load.
  if (isMountBusy("auth-turnstile")) {
    const inflight = mountInflight.get("auth-turnstile");
    if (inflight) {
      try {
        await inflight;
      } catch {
        /* ignore */
      }
      if (widgetDomOk("auth-turnstile")) return true;
    }
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      if (widgetDomOk("auth-turnstile")) return true;
      if (!isMountBusy("auth-turnstile")) break;
    }
    if (widgetDomOk("auth-turnstile")) return true;
  }
  return mountAuthTurnstile({ force: true });
}

function loginViewVisible() {
  const view = document.getElementById("view-login");
  return Boolean(view && !view.hidden);
}

/** Consecutive empty checks before the watcher force-remounts. */
let authMissingStreak = 0;

/**
 * While login is open, periodically revive a vanished Turnstile iframe and
 * remount when `#view-login` loses `hidden`.
 * @param {boolean} enabled
 */
export function watchAuthTurnstile(enabled) {
  if (!enabled) {
    if (authWatchTimer != null) {
      clearInterval(authWatchTimer);
      authWatchTimer = null;
    }
    authViewObserver?.disconnect();
    authViewObserver = null;
    authMissingStreak = 0;
    return;
  }

  void ensureAuthTurnstile();

  if (authWatchTimer == null) {
    authWatchTimer = setInterval(() => {
      if (!loginViewVisible()) {
        authMissingStreak = 0;
        return;
      }
      if (widgetDomOk("auth-turnstile") || isMountBusy("auth-turnstile")) {
        authMissingStreak = 0;
        return;
      }
      authMissingStreak += 1;
      // ~2×3s empty → remount (avoids fighting a slow first paint).
      if (authMissingStreak >= 2) {
        authMissingStreak = 0;
        void ensureAuthTurnstile();
      }
    }, 3000);
  }

  const view = document.getElementById("view-login");
  if (view && !authViewObserver) {
    authViewObserver = new MutationObserver(() => {
      if (!loginViewVisible()) return;
      authMissingStreak = 0;
      void ensureAuthTurnstile();
    });
    authViewObserver.observe(view, { attributes: true, attributeFilter: ["hidden"] });
  }
}

/**
 * Mount the support Turnstile into #support-turnstile (once until forced).
 * @returns {Promise<boolean>} true if widget is ready
 */
export async function mountSupportTurnstile() {
  return mountTurnstile("support-turnstile", { action: "canasta-support" });
}

/**
 * Mount Turnstile for receipt upload into #receipt-turnstile.
 * @returns {Promise<boolean>}
 */
export async function mountReceiptTurnstile() {
  return mountTurnstile("receipt-turnstile", { action: "canasta-receipt" });
}

/** @returns {string} */
export function readReceiptTurnstileToken() {
  return readTurnstileToken("receipt-turnstile");
}

export function resetReceiptTurnstile() {
  resetTurnstile("receipt-turnstile");
}

/**
 * @param {string} [hostId]
 * @returns {string}
 */
export function readTurnstileToken(hostId = "auth-turnstile") {
  const host = document.getElementById(hostId);
  const input = host?.querySelector(
    'input[name="cf-turnstile-response"], textarea[name="cf-turnstile-response"]',
  );
  const fromInput = input && "value" in input ? String(input.value || "").trim() : "";
  if (fromInput) return fromInput;
  const widgetId = widgetIds.get(hostId);
  if (widgetId != null && window.turnstile?.getResponse) {
    try {
      return String(window.turnstile.getResponse(widgetId) || "").trim();
    } catch {
      return "";
    }
  }
  return "";
}

/** Tokens already submitted to Supabase / siteverify (consumed even on error). */
const usedTokens = new Set();

/**
 * Remember that a token was sent to Supabase (or the Worker siteverify) and is
 * therefore consumed, whether the call succeeded or not.
 * @param {string} token
 */
export function markTurnstileTokenUsed(token) {
  const t = String(token || "").trim();
  if (!t) return;
  if (usedTokens.size > 100) usedTokens.clear();
  usedTokens.add(t);
}

/**
 * Get a token valid for exactly one auth/siteverify call.
 * Ensures the widget is mounted, remounts once if it vanished, and waits for
 * Cloudflare’s managed verification to finish.
 * @param {string} [hostId]
 * @param {number} [timeoutMs]
 * @returns {Promise<string>} fresh token, or "" if none became available
 */
export async function takeTurnstileToken(hostId = "auth-turnstile", timeoutMs = 14000) {
  const action = HOST_ACTIONS[hostId] || "canasta-auth";
  await mountTurnstile(hostId, { action });

  let token = readTurnstileToken(hostId);
  if (token && !usedTokens.has(token)) return token;
  if (token) resetTurnstile(hostId);

  const start = Date.now();
  let remounted = false;
  while (Date.now() - start < timeoutMs) {
    await sleep(150);
    token = readTurnstileToken(hostId);
    if (token && !usedTokens.has(token)) return token;

    const elapsed = Date.now() - start;
    if (!remounted && elapsed > 2200 && !widgetDomOk(hostId)) {
      remounted = true;
      await mountTurnstile(hostId, { action, force: true });
    }
  }

  // Last chance: hard remount and a short wait.
  if (!readTurnstileToken(hostId) || usedTokens.has(readTurnstileToken(hostId))) {
    await mountTurnstile(hostId, { action, force: true });
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      await sleep(150);
      token = readTurnstileToken(hostId);
      if (token && !usedTokens.has(token)) return token;
    }
  }
  return "";
}

/**
 * @param {string} [hostId]
 */
export function resetTurnstile(hostId = "auth-turnstile") {
  const widgetId = widgetIds.get(hostId);
  if (widgetId != null && window.turnstile?.reset) {
    try {
      window.turnstile.reset(widgetId);
      return;
    } catch {
      /* fall through to remount */
    }
  }
  // Reset failed or widget gone — clear so the next take/mount recreates it.
  forgetWidget(hostId);
  void mountTurnstile(hostId, {
    action: HOST_ACTIONS[hostId] || "canasta-auth",
    force: true,
  });
}

/** @returns {string} */
export function readSupportTurnstileToken() {
  return readTurnstileToken("support-turnstile");
}

export function resetSupportTurnstile() {
  resetTurnstile("support-turnstile");
}
