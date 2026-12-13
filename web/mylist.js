/**
 * Mi lista — account gate, trends board, add/remove via /api/me/list.
 */

import {
  authAccessToken,
  getSession,
  getUser,
  isEmailConfirmationPending,
  isGoogleOAuthOnlyUser,
  onAuthChange,
  resetPasswordForEmail,
  signIn,
  signInWithGoogle,
  signOut,
  signUp,
  updatePassword,
  userHasEmailIdentity,
} from "./auth.js?v=9";
import {
  loadTurnstileSitekey,
  markTurnstileTokenUsed,
  resetTurnstile,
  takeTurnstileToken,
} from "./turnstile.js?v=12";

/** @typedef {{ name: string, slug?: string|null, offers?: Array<Record<string, unknown>>, brand?: string|null }} PendingAdd */

/** Free / trial / logged-in without paid active. */
export const LIST_LIMIT_DEFAULT = 30;

/** Remember login email (never the password) when the user opts in. */
const REMEMBER_EMAIL_KEY = "canastapy_remember_email";
const REMEMBER_OPT_KEY = "canastapy_remember_opt";
/** Paying subscribers (`status=active`, period not ended). */
export const LIST_LIMIT_PAID = 60;

/**
 * Paid list perk: `status=active` + unexpired period.
 * Independent of `has_access` / `alerts_enabled` (pausing alerts ≠ unpaid).
 * @param {{ status?: string, current_period_end?: string|null }|null|undefined} sub
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isPaidListEligible(sub, nowMs = Date.now()) {
  if (!sub || typeof sub !== "object") return false;
  const status = String(sub.status || "");
  if (status !== "active" && status !== "canceled") return false;
  if (sub.current_period_end == null || sub.current_period_end === "") {
    return status === "active";
  }
  const end = Date.parse(String(sub.current_period_end));
  return Number.isFinite(end) && end > nowMs;
}

export const mylistState = {
  /** @type {import("@supabase/supabase-js").Session | null} */
  session: null,
  /** False until first session restore from localStorage finishes. */
  authReady: false,
  /** True while handling post-recovery "set new password" (PASSWORD_RECOVERY). */
  passwordRecovery: false,
  /** @type {Set<string>} */
  productIds: new Set(),
  /** @type {Set<string>} */
  slugs: new Set(),
  /** Cap from last GET /api/me/list (server knows paid vs free). */
  listLimit: LIST_LIMIT_DEFAULT,
  days: 30,
  loading: false,
  /** True while live scrape (Actualizar) is in flight. */
  refreshing: false,
  loadedAt: 0,
  /** @type {Array<any>} */
  scored: [],
  authTab: /** @type {"login"|"signup"|"recovery"} */ ("login"),
  /** @type {PendingAdd | null} */
  pendingAdd: null,
  legacyPrompted: false,
  /**
   * Legacy localStorage basket waiting for an in-app prompt (never window.confirm —
   * on mobile the dismiss tap falls through to Inicio).
   * @type {Array<Record<string, unknown>>|null}
   */
  legacyPending: null,
};

/**
 * @param {string} path
 * @param {RequestInit & { body?: string }} [options]
 */
export async function apiAuth(path, options = {}) {
  const token = await authAccessToken();
  if (!token) {
    const err = new Error("Iniciá sesión para usar Mi lista.");
    err.code = "auth_required";
    throw err;
  }
  const res = await fetch(path, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "Error de red");
    err.status = res.status;
    throw err;
  }
  return data;
}

/**
 * Same JWT gate as apiAuth, but hands back the raw Response so the caller can
 * read a streaming body (NDJSON progress) instead of one buffered JSON blob.
 * @param {string} path
 * @param {RequestInit & { body?: string }} [options]
 * @returns {Promise<Response>}
 */
export async function apiAuthStream(path, options = {}) {
  const token = await authAccessToken();
  if (!token) {
    const err = new Error("Iniciá sesión.");
    err.code = "auth_required";
    throw err;
  }
  return await fetch(path, {
    ...options,
    headers: {
      Accept: "application/x-ndjson",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
}

export function isLoggedIn() {
  return Boolean(mylistState.session?.access_token);
}

export function isAuthReady() {
  return mylistState.authReady;
}

/** @param {string} idOrSlug */
export function mylistHas(idOrSlug) {
  const key = String(idOrSlug || "");
  if (!key) return false;
  return mylistState.productIds.has(key) || mylistState.slugs.has(key);
}

export function updateMylistBadge() {
  const el = document.getElementById("mylist-count");
  if (!el) return;
  const n = mylistState.productIds.size;
  el.hidden = n === 0 || !isLoggedIn();
  el.textContent = String(n);
}

/**
 * Effective list cap. Prefer live subscription when known; else server `listLimit`.
 * Paid perk: `status=active` + unexpired period → 60 (not tied to alerts pause).
 * @param {{ status?: string, current_period_end?: string|null, has_access?: boolean }|null|undefined} [subscription]
 */
export function myListLimit(subscription = null) {
  if (subscription && typeof subscription === "object" && subscription.status != null) {
    return isPaidListEligible(subscription) ? LIST_LIMIT_PAID : LIST_LIMIT_DEFAULT;
  }
  if (Number.isFinite(mylistState.listLimit) && mylistState.listLimit > 0) {
    return mylistState.listLimit;
  }
  return LIST_LIMIT_DEFAULT;
}

/**
 * @param {{ status?: string, current_period_end?: string|null, has_access?: boolean }|null|undefined} [subscription]
 */
export function myListAtCap(subscription = null) {
  return mylistState.productIds.size >= myListLimit(subscription);
}

/**
 * @param {{ status?: string, current_period_end?: string|null, has_access?: boolean }|null|undefined} [subscription]
 */
export function myListFullMessage(subscription = null) {
  const limit = myListLimit(subscription);
  if (limit >= LIST_LIMIT_PAID) {
    return `Llegaste al tope de tu suscripción (${limit} productos).`;
  }
  return `Llegaste al tope de tu cuenta (${limit} productos). Con suscripción podés llegar a ${LIST_LIMIT_PAID}.`;
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {(rows: any[]) => any[]} groupTrends
 * @param {(series: any[]) => any} trendDelta
 * @param {(series: any[]) => any} periodDelta
 */
export function scoreMylistRows(rows, groupTrends, trendDelta, periodDelta) {
  const groups = groupTrends(rows || []);
  return groups.map((g) => ({
    g,
    d: trendDelta(g.series),
    p: periodDelta(g.series),
  }));
}

/**
 * Rebuild id/slug sets from trend rows (one row per day; product_id on each).
 * @param {Array<Record<string, unknown>>} rows
 */
export function syncMylistKeysFromRows(rows) {
  mylistState.productIds = new Set();
  mylistState.slugs = new Set();
  for (const r of rows || []) {
    if (r?.product_id) mylistState.productIds.add(String(r.product_id));
    if (r?.slug) mylistState.slugs.add(String(r.slug));
  }
  updateMylistBadge();
}

/**
 * @param {PendingAdd} item
 */
export async function addToMyListApi(item) {
  const body = {
    name: String(item.name || "").slice(0, 160),
    slug: item.slug || null,
    offers: Array.isArray(item.offers) ? item.offers : [],
    brand: item.brand || null,
  };
  const data = await apiAuth("/api/me/list", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (data?.product_id) mylistState.productIds.add(String(data.product_id));
  if (data?.slug) mylistState.slugs.add(String(data.slug));
  if (body.slug) mylistState.slugs.add(String(body.slug));
  updateMylistBadge();
  return data;
}

/**
 * Drop local Mi lista keys after a successful server remove.
 * @param {Array<{ productId: string, slug?: string|null }>} items
 */
function forgetMyListItemsLocally(items) {
  const drop = new Set(items.map((it) => String(it.productId || "")).filter(Boolean));
  for (const it of items) {
    const pid = String(it.productId || "");
    if (pid) mylistState.productIds.delete(pid);
    if (it.slug) mylistState.slugs.delete(String(it.slug));
  }
  if (drop.size) {
    mylistState.scored = (mylistState.scored || []).filter((s) => {
      const pid = String(s?.g?.product_id || s?.g?.id || "");
      return !drop.has(pid);
    });
  }
  updateMylistBadge();
}

/**
 * @param {string} productId
 * @param {string|null} [slug]
 */
export async function removeFromMyListApi(productId, slug = null) {
  await apiAuth("/api/me/list", {
    method: "DELETE",
    body: JSON.stringify({ product_id: productId }),
  });
  forgetMyListItemsLocally([{ productId: String(productId), slug }]);
}

/**
 * One request for multi-select remove (avoids per-item rate limits).
 * @param {Array<{ productId: string, slug?: string|null }>} items
 */
export async function removeManyFromMyListApi(items) {
  const cleaned = (Array.isArray(items) ? items : [])
    .map((it) => ({
      productId: String(it?.productId || "").trim(),
      slug: it?.slug ? String(it.slug) : null,
    }))
    .filter((it) => it.productId);
  if (!cleaned.length) return { ok: true, removed: 0, failed: 0, count: 0 };
  const product_ids = [...new Set(cleaned.map((it) => it.productId))];
  const data = await apiAuth("/api/me/list", {
    method: "DELETE",
    body: JSON.stringify({ product_ids }),
  });
  forgetMyListItemsLocally(cleaned.filter((it) => product_ids.includes(it.productId)));
  return data;
}

export async function fetchMyListTrends(days = mylistState.days) {
  const data = await apiAuth(`/api/me/list?days=${days}`);
  const rows = data.rows || [];
  syncMylistKeysFromRows(rows);
  const lim = Number(data.list_limit);
  if (Number.isFinite(lim) && lim > 0) mylistState.listLimit = lim;
  return { days: data.days || days, rows, list_limit: mylistState.listLimit };
}

/**
 * Live scrape for products on Mi lista (batched JSON). Kept for compatibility;
 * the UI prefers refreshMyListLiveStreamApi.
 * @param {{ limit?: number, force?: boolean, offset?: number }} [opts]
 */
export async function refreshMyListLiveApi(opts = {}) {
  return apiAuth("/api/me/list/refresh", {
    method: "POST",
    body: JSON.stringify({
      limit: opts.limit || 4,
      force: Boolean(opts.force),
      offset: Math.max(0, Math.floor(Number(opts.offset) || 0)),
    }),
  });
}

/**
 * Streamed per-product Mi lista refresh (NDJSON). Same JWT gate as apiAuth.
 * @param {{ limit?: number, force?: boolean, skip?: string[], signal?: AbortSignal }} [opts]
 * @returns {Promise<Response>}
 */
export async function refreshMyListLiveStreamApi(opts = {}) {
  return apiAuthStream("/api/me/list/refresh-stream", {
    method: "POST",
    signal: opts.signal,
    body: JSON.stringify({
      limit: opts.limit || 4,
      force: Boolean(opts.force),
      skip: Array.isArray(opts.skip) ? opts.skip.slice(0, 80) : [],
    }),
  });
}

/**
 * Stage a legacy localStorage basket for an in-app banner (non-blocking).
 * Never uses window.confirm — on mobile Safari/Chrome the dismiss tap is
 * delivered to the nav underneath and sends the user to Inicio once.
 * @returns {number} pending row count (0 if none)
 */
export function stageLegacyBasketIfAny() {
  if (mylistState.legacyPrompted) {
    return Array.isArray(mylistState.legacyPending) ? mylistState.legacyPending.length : 0;
  }
  mylistState.legacyPrompted = true;
  let parsed = [];
  try {
    const raw = localStorage.getItem("canasta_basket");
    parsed = raw ? JSON.parse(raw) : [];
  } catch {
    mylistState.legacyPending = null;
    return 0;
  }
  if (!Array.isArray(parsed) || !parsed.length) {
    mylistState.legacyPending = null;
    return 0;
  }
  mylistState.legacyPending = parsed;
  return parsed.length;
}

/** @deprecated Use stageLegacyBasketIfAny + runLegacyBasketImport. */
export async function importLegacyBasketIfAny() {
  return stageLegacyBasketIfAny();
}

/** Dismiss the staged legacy basket without importing. */
export function dismissLegacyBasket() {
  mylistState.legacyPending = null;
  try {
    localStorage.removeItem("canasta_basket");
  } catch {
    /* ignore */
  }
}

/**
 * Import the staged legacy basket into Mi lista.
 * @param {(item: PendingAdd) => Promise<unknown>} addFn
 * @returns {Promise<number>} imported count
 */
export async function runLegacyBasketImport(addFn) {
  const parsed = Array.isArray(mylistState.legacyPending) ? mylistState.legacyPending : [];
  mylistState.legacyPending = null;
  if (!parsed.length) return 0;
  let n = 0;
  const cap = Math.max(1, Math.floor(Number(mylistState.listLimit) || LIST_LIMIT_DEFAULT));
  for (const raw of parsed.slice(0, cap)) {
    const name = String(raw?.name || raw?.slug || "").trim();
    if (name.length < 2) continue;
    const slug =
      raw?.slug && !String(raw.slug).startsWith("live:") ? String(raw.slug) : null;
    const offers = Array.isArray(raw?.offers) ? raw.offers : [];
    if (raw?.store_id && raw?.price_gs && !offers.length) {
      offers.push({
        store_id: raw.store_id,
        store_name: raw.store_name,
        price_gs: raw.price_gs,
        name: raw.offer_name || name,
        external_id: raw.external_id || `${raw.store_id}-${raw.price_gs}`,
        url: raw.url || null,
      });
    }
    try {
      await addFn({ name, slug, offers });
      n += 1;
    } catch {
      /* skip bad rows */
    }
  }
  try {
    localStorage.removeItem("canasta_basket");
  } catch {
    /* ignore */
  }
  return n;
}

/**
 * Activate/dormant Cuenta change-password inputs.
 * When dormant they are type=text + disabled so they cannot poison login autofill.
 * @param {boolean} active
 */
export function syncAccountPasswordFieldsActive(active) {
  const inputs = [
    document.getElementById("account-password"),
    document.getElementById("account-password-confirm"),
  ];
  for (const el of inputs) {
    if (!el) continue;
    if (active) {
      el.type = "password";
      el.autocomplete = "new-password";
      el.disabled = false;
      el.removeAttribute("tabindex");
      el.minLength = 6;
    } else {
      el.type = "text";
      el.autocomplete = "off";
      el.disabled = true;
      el.tabIndex = -1;
      el.value = "";
      el.removeAttribute("minlength");
    }
  }
}

/**
 * Neutralize an auth password input so managers ignore it.
 * @param {HTMLInputElement | null} el
 */
function dormantAuthPassword(el) {
  if (!el) return;
  el.type = "text";
  el.autocomplete = "off";
  el.required = false;
  el.disabled = true;
  el.tabIndex = -1;
  el.value = "";
  el.removeAttribute("minlength");
}

/**
 * Activate login current-password input.
 * @param {HTMLInputElement | null} el
 */
function activateLoginPassword(el) {
  if (!el) return;
  el.type = "password";
  el.autocomplete = "current-password";
  el.required = true;
  el.disabled = false;
  el.removeAttribute("tabindex");
  el.removeAttribute("minlength");
  el.placeholder = "Tu contraseña";
}

/**
 * Activate signup new-password input (primary or confirm).
 * @param {HTMLInputElement | null} el
 * @param {{ placeholder?: string }} [opts]
 */
function activateSignupPassword(el, opts = {}) {
  if (!el) return;
  el.type = "password";
  el.autocomplete = "new-password";
  el.required = true;
  el.disabled = false;
  el.removeAttribute("tabindex");
  el.minLength = 6;
  el.placeholder = opts.placeholder || "Mínimo 6 caracteres";
}

/**
 * Wire auth UI + session listener.
 * @param {{
 *   onSession: (
 *     session: import("@supabase/supabase-js").Session | null,
 *     event?: string,
 *   ) => void | Promise<void>,
 *   onPasswordRecovery?: (session: import("@supabase/supabase-js").Session | null) => void | Promise<void>,
 * }} hooks
 */
export function initMylistAuth(hooks) {
  const form = document.getElementById("mylist-auth-form");
  const status = document.getElementById("auth-status");
  const submit = document.getElementById("auth-submit");
  const googleBtn = document.getElementById("auth-google");
  const emailEl = document.getElementById("auth-email");
  const passLogin = /** @type {HTMLInputElement | null} */ (
    document.getElementById("auth-password-login")
  );
  const passSignup = /** @type {HTMLInputElement | null} */ (
    document.getElementById("auth-password-signup")
  );
  const passSignupConfirm = /** @type {HTMLInputElement | null} */ (
    document.getElementById("auth-password-signup-confirm")
  );
  const passLoginField = document.getElementById("auth-password-login-field");
  const passSignupField = document.getElementById("auth-password-signup-field");
  const passSignupConfirmField = document.getElementById(
    "auth-password-signup-confirm-field"
  );
  const forgotWrap = document.getElementById("auth-forgot-wrap");
  const forgotBtn = document.getElementById("auth-forgot-btn");
  const switchBtn = document.getElementById("auth-switch-btn");
  const switchLabel = document.getElementById("auth-switch-label");
  const switchRow = document.getElementById("auth-switch");
  const registerBtn = document.getElementById("auth-register-btn");
  const gateSub = document.getElementById("mylist-gate-sub");
  const gateTitle = document.querySelector(".mylist-gate-title");
  const authControls = document.getElementById("mylist-auth-controls");
  const confirmPanel = document.getElementById("auth-confirm-email");
  const confirmAccept = document.getElementById("auth-confirm-accept");
  const rememberWrap = document.getElementById("auth-remember-wrap");
  const rememberEl = /** @type {HTMLInputElement | null} */ (
    document.getElementById("auth-remember")
  );
  /** @type {string} */
  let pendingConfirmEmail = "";

  function readRememberOpt() {
    try {
      return localStorage.getItem(REMEMBER_OPT_KEY) === "1";
    } catch {
      return false;
    }
  }

  function readRememberedEmail() {
    try {
      return String(localStorage.getItem(REMEMBER_EMAIL_KEY) || "").trim();
    } catch {
      return "";
    }
  }

  /**
   * Prefill email from a previous “Guardar mis datos” choice.
   * Password is never stored in localStorage — only via the browser credential API.
   */
  function applyRememberedEmail() {
    const opt = readRememberOpt();
    if (rememberEl) rememberEl.checked = opt;
    if (!opt || !emailEl) return;
    const saved = readRememberedEmail();
    if (saved && !emailEl.value) emailEl.value = saved;
  }

  /**
   * Chrome/Edge/Android: offer stored PasswordCredential when the user opted in.
   * iOS Safari has no PasswordCredential API; Keychain still uses autocomplete.
   */
  async function tryFillFromCredentialsApi() {
    // @ts-ignore — PasswordCredential is Chromium
    if (typeof window.PasswordCredential !== "function" || !navigator.credentials?.get) {
      return;
    }
    if (!readRememberOpt()) return;
    try {
      const cred = await navigator.credentials.get({
        password: true,
        mediation: "optional",
      });
      // @ts-ignore
      if (!cred || cred.type !== "password") return;
      // @ts-ignore
      if (emailEl && cred.id) emailEl.value = String(cred.id);
      // @ts-ignore
      if (passLogin && cred.password && mylistState.authTab === "login") {
        // @ts-ignore
        passLogin.value = String(cred.password);
      }
      if (rememberEl) rememberEl.checked = true;
    } catch {
      /* user dismissed or unsupported */
    }
  }

  /**
   * Persist email locally + ask the browser password manager to store credentials.
   * @param {string} email
   * @param {string} password
   * @param {boolean} remember
   */
  async function persistRememberedLogin(email, password, remember) {
    const em = String(email || "").trim().toLowerCase();
    try {
      if (remember && em) {
        localStorage.setItem(REMEMBER_OPT_KEY, "1");
        localStorage.setItem(REMEMBER_EMAIL_KEY, em);
        // @ts-ignore — PasswordCredential is Chromium
        if (typeof window.PasswordCredential === "function" && navigator.credentials?.store) {
          // @ts-ignore
          const cred = new window.PasswordCredential({
            id: em,
            name: em,
            password: String(password || ""),
          });
          await navigator.credentials.store(cred).catch(() => {});
        }
      } else {
        localStorage.removeItem(REMEMBER_OPT_KEY);
        localStorage.removeItem(REMEMBER_EMAIL_KEY);
      }
    } catch {
      /* private mode */
    }
  }

  const setTab = (tab) => {
    mylistState.authTab = tab;
    const isRecovery = tab === "recovery";
    const isSignup = tab === "signup";
    const isLogin = tab === "login";
    if (submit) {
      submit.textContent =
        tab === "login" ? "Ingresar" : tab === "signup" ? "Crear cuenta" : "Enviar enlace";
      submit.classList.toggle("login-btn-primary", isLogin || isRecovery);
      submit.classList.toggle("login-btn-accent", isSignup);
    }
    if (registerBtn) {
      registerBtn.hidden = isRecovery;
      registerBtn.textContent = isSignup ? "Iniciar sesión" : "Registrarse";
      registerBtn.classList.toggle("is-login-switch", isSignup);
    }
    // Login: one current-password field. Signup: primary + confirm (new-password).
    // Inactive wrappers use [hidden] + type=text+disabled (CSS must honor [hidden]).
    if (passLoginField) passLoginField.hidden = !isLogin;
    if (passSignupField) passSignupField.hidden = !isSignup;
    if (passSignupConfirmField) passSignupConfirmField.hidden = !isSignup;
    if (rememberWrap) rememberWrap.hidden = !isLogin;
    if (isLogin) {
      activateLoginPassword(passLogin);
      dormantAuthPassword(passSignup);
      dormantAuthPassword(passSignupConfirm);
    } else if (isSignup) {
      dormantAuthPassword(passLogin);
      activateSignupPassword(passSignup, { placeholder: "Mínimo 6 caracteres" });
      activateSignupPassword(passSignupConfirm, { placeholder: "Repetí la contraseña" });
    } else {
      // Recovery: email only — no password inputs as type=password.
      dormantAuthPassword(passLogin);
      dormantAuthPassword(passSignup);
      dormantAuthPassword(passSignupConfirm);
    }
    if (form) {
      form.setAttribute("name", isSignup ? "signup" : isRecovery ? "recovery" : "login");
    }
    if (forgotWrap) forgotWrap.hidden = tab !== "login";
    if (googleBtn) googleBtn.hidden = isRecovery;
    const divider = document.querySelector(".mylist-auth-divider");
    if (divider) divider.hidden = isRecovery;
    if (gateTitle) {
      gateTitle.textContent =
        tab === "login"
          ? "Iniciar sesión"
          : tab === "signup"
            ? "Crear cuenta"
            : "Restablecer contraseña";
    }
    if (gateSub) {
      gateSub.textContent =
        tab === "login"
          ? "Entrá para guardar productos en Mi lista y seguir el mejor precio."
          : tab === "signup"
            ? "Creá tu cuenta gratis. Guardás productos y ves precios al día."
            : "Te enviamos un enlace de recuperación a tu correo. Si entrás con Google, usá Continuar con Google — no tenés contraseña.";
    }
    if (switchLabel) {
      switchLabel.textContent =
        tab === "login"
          ? "¿No tenés cuenta?"
          : tab === "signup"
            ? "¿Ya tenés cuenta?"
            : "¿Recordaste la contraseña?";
    }
    if (switchBtn) {
      switchBtn.textContent =
        tab === "login" ? "Registrate" : tab === "signup" ? "Iniciá sesión" : "Volver a iniciar sesión";
    }
    if (switchRow) switchRow.hidden = false;
    if (status) status.textContent = "";
  };

  /**
   * Show the post-signup “confirmá tu correo” step (email/password only).
   * @param {string} email
   */
  const showEmailConfirmPending = (email) => {
    pendingConfirmEmail = String(email || "").trim();
    dormantAuthPassword(passLogin);
    dormantAuthPassword(passSignup);
    dormantAuthPassword(passSignupConfirm);
    if (passLoginField) passLoginField.hidden = true;
    if (passSignupField) passSignupField.hidden = true;
    if (passSignupConfirmField) passSignupConfirmField.hidden = true;
    if (status) status.textContent = "";
    if (gateTitle) gateTitle.textContent = "Confirmá tu correo";
    if (gateSub) {
      gateSub.textContent =
        "Te enviamos un enlace a tu bandeja de entrada. Confirmá el correo para poder iniciar sesión.";
    }
    if (authControls) authControls.hidden = true;
    if (confirmPanel) confirmPanel.hidden = false;
    confirmAccept?.focus();
  };

  /** Leave confirm step → login form, email prefilled when available. */
  const dismissEmailConfirmPending = () => {
    const email = pendingConfirmEmail;
    pendingConfirmEmail = "";
    if (confirmPanel) confirmPanel.hidden = true;
    if (authControls) authControls.hidden = false;
    setTab("login");
    if (emailEl && email) emailEl.value = email;
    if (passLogin) passLogin.value = "";
    if (status) status.textContent = "";
    emailEl?.focus();
  };

  switchBtn?.addEventListener("click", () => {
    if (mylistState.authTab === "recovery") {
      setTab("login");
      return;
    }
    setTab(mylistState.authTab === "login" ? "signup" : "login");
  });

  registerBtn?.addEventListener("click", () => {
    if (mylistState.authTab === "signup") setTab("login");
    else setTab("signup");
    emailEl?.focus();
  });

  forgotBtn?.addEventListener("click", () => {
    setTab("recovery");
    emailEl?.focus();
  });

  confirmAccept?.addEventListener("click", () => {
    dismissEmailConfirmPending();
  });

  googleBtn?.addEventListener("click", async (ev) => {
    ev.preventDefault();
    if (status) status.textContent = "Redirigiendo a Google…";
    googleBtn.disabled = true;
    try {
      await signInWithGoogle();
      // Browser navigates away on success; keep disabled until then.
    } catch (e) {
      googleBtn.disabled = false;
      if (status) {
        status.textContent = e?.message || "No se pudo iniciar con Google.";
      }
    }
  });

  /** Prevents double submits while a token wait / auth call is in flight. */
  let authSubmitting = false;

  form?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (authSubmitting) return;
    if (status) status.textContent = "…";
    const email = String(emailEl?.value || "").trim();
    const password = String(
      (mylistState.authTab === "signup" ? passSignup?.value : passLogin?.value) || ""
    );
    if (mylistState.authTab === "signup") {
      const confirmPw = String(passSignupConfirm?.value || "");
      if (password !== confirmPw) {
        if (status) status.textContent = "Las contraseñas no coinciden.";
        passSignupConfirm?.focus();
        return;
      }
    }
    authSubmitting = true;
    let captchaToken = "";
    try {
      // Supabase Auth captcha protection is global (dashboard), so login also
      // needs a token. Tokens are single-use and get consumed even when the
      // password is wrong, so we fetch a fresh one lazily here instead of
      // resetting the widget after every failed login.
      const sitekey = await loadTurnstileSitekey();
      if (sitekey) {
        if (status) status.textContent = "Verificando seguridad…";
        captchaToken = await takeTurnstileToken("auth-turnstile", 16000);
        if (!captchaToken) {
          if (status) {
            status.textContent =
              "La verificación de seguridad no cargó. Tocá Entrar de nuevo en un momento.";
          }
          return;
        }
      }
      if (mylistState.authTab === "recovery") {
        await resetPasswordForEmail(email, captchaToken);
        if (status) {
          status.textContent =
            "Te enviamos un enlace de recuperación a tu correo para restablecer la contraseña.";
        }
      } else if (mylistState.authTab === "signup") {
        const data = await signUp(email, password, captchaToken);
        if (isEmailConfirmationPending(data)) {
          showEmailConfirmPending(email || data?.user?.email || "");
        } else if (data?.session) {
          if (status) status.textContent = "Cuenta creada. ¡Listo!";
        } else {
          if (status) status.textContent = "Cuenta creada. Iniciá sesión.";
          setTab("login");
          if (emailEl && email) emailEl.value = email;
        }
      } else {
        await signIn(email, password, captchaToken);
        await persistRememberedLogin(email, password, Boolean(rememberEl?.checked));
        if (status) status.textContent = "Sesión iniciada.";
      }
      markTurnstileTokenUsed(captchaToken);
    } catch (e) {
      markTurnstileTokenUsed(captchaToken);
      if (status) status.textContent = e?.message || "No se pudo completar.";
      // Only re-run the widget right away when Supabase rejected the captcha
      // itself (expired/invalid token). Credential errors leave the widget
      // alone — takeTurnstileToken() refreshes it on the next submit.
      if (/captcha/i.test(String(e?.message || ""))) resetTurnstile();
    } finally {
      authSubmitting = false;
    }
  });

  const accountEmailCurrent = document.getElementById("account-email-current");
  const passwordForm = document.getElementById("account-password-form");
  const passwordInput = document.getElementById("account-password");
  const passwordConfirm = document.getElementById("account-password-confirm");
  const passwordStatus = document.getElementById("account-password-status");
  const passwordSubmit = document.getElementById("account-password-submit");
  const accountHeroSub = document.getElementById("account-hero-sub");
  const accountOauthNote = document.getElementById("account-oauth-note");

  /**
   * Email is always read-only; password controls require an email identity.
   * @param {import("@supabase/supabase-js").Session | null} session
   */
  function syncAccountCredentialForms(session) {
    const user = session?.user;
    const hasEmailIdentity = userHasEmailIdentity(user);
    const googleOnly = isGoogleOAuthOnlyUser(user);
    const recovering = mylistState.passwordRecovery;

    if (accountEmailCurrent) {
      accountEmailCurrent.textContent = user?.email || "No disponible";
    }
    if (passwordForm) passwordForm.hidden = !hasEmailIdentity && !recovering;

    if (accountOauthNote) {
      if (googleOnly) {
        accountOauthNote.hidden = false;
        accountOauthNote.textContent =
          "Tu cuenta usa Google para iniciar sesión — no tenés contraseña. Usá Continuar con Google.";
        if (passwordForm) passwordForm.hidden = true;
      } else if (user && !hasEmailIdentity) {
        accountOauthNote.hidden = false;
        accountOauthNote.textContent = "Tu cuenta usa Google para iniciar sesión.";
      } else {
        accountOauthNote.hidden = true;
      }
    }

    if (accountHeroSub) {
      if (googleOnly) {
        accountHeroSub.hidden = true;
      } else if (recovering && hasEmailIdentity) {
        accountHeroSub.hidden = false;
        accountHeroSub.textContent = "Elegí tu nueva contraseña.";
      } else if (!user || !hasEmailIdentity) {
        accountHeroSub.hidden = true;
      } else {
        accountHeroSub.hidden = false;
        accountHeroSub.textContent = "Cambiá tu contraseña.";
      }
    }

    if (passwordSubmit) {
      passwordSubmit.textContent = recovering ? "Guardar contraseña" : "Cambiar contraseña";
    }

    if (!hasEmailIdentity && !recovering) {
      if (passwordStatus) passwordStatus.textContent = "";
      if (passwordInput) passwordInput.value = "";
      if (passwordConfirm) passwordConfirm.value = "";
    }
  }

  passwordForm?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const user = mylistState.session?.user;
    if (isGoogleOAuthOnlyUser(user)) {
      if (passwordStatus) {
        passwordStatus.textContent =
          "Tu cuenta usa Google. Iniciá sesión con Continuar con Google.";
      }
      return;
    }
    if (!userHasEmailIdentity(user) && !mylistState.passwordRecovery) return;
    const a = String(passwordInput?.value || "");
    const b = String(passwordConfirm?.value || "");
    if (a !== b) {
      if (passwordStatus) passwordStatus.textContent = "Las contraseñas no coinciden.";
      return;
    }
    if (passwordStatus) passwordStatus.textContent = "Guardando…";
    try {
      await updatePassword(a);
      if (passwordInput) passwordInput.value = "";
      if (passwordConfirm) passwordConfirm.value = "";
      const wasRecovery = mylistState.passwordRecovery;
      mylistState.passwordRecovery = false;
      syncAccountCredentialForms(mylistState.session);
      if (passwordStatus) {
        passwordStatus.textContent = wasRecovery
          ? "Contraseña actualizada. Ya podés usar Mi lista."
          : "Contraseña actualizada.";
      }
    } catch (e) {
      if (passwordStatus) {
        passwordStatus.textContent = e?.message || "No se pudo cambiar la contraseña.";
      }
    }
  });

  setTab("login");
  applyRememberedEmail();
  void tryFillFromCredentialsApi();
  rememberEl?.addEventListener("change", () => {
    if (rememberEl.checked) return;
    try {
      localStorage.removeItem(REMEMBER_OPT_KEY);
      localStorage.removeItem(REMEMBER_EMAIL_KEY);
    } catch {
      /* private mode */
    }
  });

  /** Drop stale async onSession work when a newer auth event arrives. */
  let authGen = 0;
  /** Debounce spurious mobile SIGNED_OUT → SIGNED_IN blips. */
  let signedOutTimer = 0;
  let signedOutGen = 0;

  const applySession = async (session, event) => {
    const gen = ++authGen;
    mylistState.session = session;
    mylistState.authReady = true;
    if (event === "PASSWORD_RECOVERY") {
      mylistState.passwordRecovery = true;
    }
    if (!session) {
      mylistState.passwordRecovery = false;
      mylistState.productIds = new Set();
      mylistState.slugs = new Set();
      mylistState.scored = [];
      mylistState.loadedAt = 0;
      updateMylistBadge();
      if (passwordStatus) passwordStatus.textContent = "";
    }
    syncAccountCredentialForms(session);
    await hooks.onSession(session, event);
    if (gen !== authGen) return;
    if (event === "PASSWORD_RECOVERY") {
      await hooks.onPasswordRecovery?.(session);
      passwordInput?.focus();
    }
  };

  onAuthChange(async (session, event) => {
    // Mobile Safari sometimes emits a null session that is NOT a real logout
    // (before TOKEN_REFRESHED / SIGNED_IN). Ignore those — keep Mi lista painted.
    if (!session && event !== "SIGNED_OUT" && event !== "INITIAL_SESSION") {
      mylistState.authReady = true;
      return;
    }

    if (session) {
      if (signedOutTimer) {
        window.clearTimeout(signedOutTimer);
        signedOutTimer = 0;
      }
      await applySession(session, event);
      return;
    }

    // INITIAL_SESSION null = cold start logged out (apply immediately).
    if (event === "INITIAL_SESSION") {
      if (signedOutTimer) {
        window.clearTimeout(signedOutTimer);
        signedOutTimer = 0;
      }
      await applySession(null, event);
      return;
    }

    // SIGNED_OUT: wait briefly — a token blip often recovers with SIGNED_IN.
    const waitGen = ++signedOutGen;
    if (signedOutTimer) window.clearTimeout(signedOutTimer);
    signedOutTimer = window.setTimeout(() => {
      signedOutTimer = 0;
      if (waitGen !== signedOutGen) return;
      if (mylistState.session?.access_token) return;
      void applySession(null, "SIGNED_OUT");
    }, 500);
  });
}

export { getSession, getUser, signOut };
