/**
 * Supabase Auth client for CanastaPY (CDN supabase-js).
 * Session JWT is attached to /api/me/* calls via authAccessToken().
 *
 * The CDN script is loaded on demand (Mi lista / auth flows) — not on every page.
 *
 * IMPORTANT: keep a single client via window.__canastaSupabase so mismatched
 * `?v=` import specifiers (duplicate ES module instances) cannot create two
 * sessions / broken signOut / "header logged in, Mi lista logged out".
 */

const CLIENT_GLOBAL = "__canastaSupabase";
const SUPABASE_SDK_SRC =
  "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.1/dist/umd/supabase.min.js";
const SUPABASE_SDK_INTEGRITY =
  "sha384-YieCqqg9gQufX7+5HcFvCEg/n3KUEdl8/Jb+A6J0npf1mB740VayvwKjTrtCeUoy";

/** @type {import("@supabase/supabase-js").SupabaseClient | null} */
let client = null;
/** @type {{ supabase_url: string, supabase_anon_key: string } | null} */
let publicConfig = null;
/** @type {Promise<void> | null} */
let readyPromise = null;
/** @type {Promise<void> | null} */
let sdkLoadPromise = null;

/**
 * Inject the Supabase UMD script once (cold Inicio/Mercado skip this cost).
 * @returns {Promise<void>}
 */
function ensureSupabaseSdk() {
  if (window.supabase?.createClient) return Promise.resolve();
  if (sdkLoadPromise) return sdkLoadPromise;
  sdkLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${SUPABASE_SDK_SRC}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("supabase_sdk_load_failed")),
        { once: true }
      );
      if (window.supabase?.createClient) resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = SUPABASE_SDK_SRC;
    s.async = true;
    s.integrity = SUPABASE_SDK_INTEGRITY;
    s.crossOrigin = "anonymous";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("supabase_sdk_load_failed"));
    document.head.appendChild(s);
  }).catch((err) => {
    sdkLoadPromise = null;
    throw err;
  });
  return sdkLoadPromise;
}

/**
 * @returns {Promise<{ supabase_url: string, supabase_anon_key: string } | null>}
 */
async function loadPublicConfig() {
  if (publicConfig) return publicConfig;
  try {
    const res = await fetch("/api/public-config", { headers: { Accept: "application/json" } });
    const data = await res.json().catch(() => ({}));
    if (!data?.auth || !data.supabase_url || !data.supabase_anon_key) return null;
    publicConfig = {
      supabase_url: String(data.supabase_url),
      supabase_anon_key: String(data.supabase_anon_key),
    };
    return publicConfig;
  } catch {
    return null;
  }
}

/**
 * Wait until window.supabase is available (CDN script).
 * @param {number} [ms]
 */
function waitForSupabaseSdk(ms = 8000) {
  return new Promise((resolve, reject) => {
    if (window.supabase?.createClient) {
      resolve();
      return;
    }
    const start = Date.now();
    const t = setInterval(() => {
      if (window.supabase?.createClient) {
        clearInterval(t);
        resolve();
      } else if (Date.now() - start > ms) {
        clearInterval(t);
        reject(new Error("supabase_sdk_missing"));
      }
    }, 40);
  });
}

/**
 * @returns {Promise<import("@supabase/supabase-js").SupabaseClient | null>}
 */
export async function getSupabase() {
  if (client) return client;
  try {
    const shared = window[CLIENT_GLOBAL];
    if (shared) {
      client = shared;
      return client;
    }
  } catch {
    /* ignore */
  }
  if (!readyPromise) {
    readyPromise = (async () => {
      const cfg = await loadPublicConfig();
      if (!cfg) return;
      await ensureSupabaseSdk();
      await waitForSupabaseSdk();
      try {
        const existing = window[CLIENT_GLOBAL];
        if (existing) {
          client = existing;
          return;
        }
      } catch {
        /* ignore */
      }
      // TODO(security): JWT in localStorage is XSS-sensitive; migrate to httpOnly
      // cookies (e.g. @supabase/ssr) when the Worker can mediate auth sessions.
      client = window.supabase.createClient(cfg.supabase_url, cfg.supabase_anon_key, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
          storage: window.localStorage,
        },
      });
      try {
        window[CLIENT_GLOBAL] = client;
      } catch {
        /* ignore */
      }
    })().catch(() => {});
  }
  await readyPromise;
  // A flaky config fetch / slow CDN must not poison auth for the whole page
  // session — clear the memo so the next call (e.g. a Google retry) re-inits.
  if (!client) readyPromise = null;
  return client;
}

/** @returns {Promise<import("@supabase/supabase-js").Session | null>} */
export async function getSession() {
  const sb = await getSupabase();
  if (!sb) return null;
  const { data } = await sb.auth.getSession();
  return data?.session || null;
}

/** @returns {Promise<string|null>} */
export async function authAccessToken() {
  const session = await getSession();
  return session?.access_token || null;
}

/** @returns {Promise<import("@supabase/supabase-js").User | null>} */
export async function getUser() {
  const session = await getSession();
  return session?.user || null;
}

/**
 * @param {string} email
 * @param {string} password
 * @param {string} [captchaToken]
 */
export async function signIn(email, password, captchaToken) {
  const sb = await getSupabase();
  if (!sb) throw new Error("Auth no configurado.");
  /** @type {{ email: string, password: string, options?: { captchaToken: string } }} */
  const payload = {
    email: String(email || "").trim(),
    password: String(password || ""),
  };
  const token = String(captchaToken || "").trim();
  if (token) payload.options = { captchaToken: token };
  const { data, error } = await sb.auth.signInWithPassword(payload);
  if (error) throw new Error(error.message || "No se pudo iniciar sesión.");
  return data;
}

/**
 * @param {string} email
 * @param {string} password
 * @param {string} [captchaToken]
 */
export async function signUp(email, password, captchaToken) {
  const sb = await getSupabase();
  if (!sb) throw new Error("Auth no configurado.");
  /** @type {{ email: string, password: string, options?: { captchaToken?: string } }} */
  const payload = {
    email: String(email || "").trim(),
    password: String(password || ""),
  };
  const token = String(captchaToken || "").trim();
  if (token) {
    payload.options = { captchaToken: token };
  }
  const { data, error } = await sb.auth.signUp(payload);
  if (error) throw new Error(error.message || "No se pudo registrar.");
  return data;
}

/**
 * Supabase returns a user and no session when email confirmation is required
 * (or when it obfuscates an existing signup). A live session means the account
 * is already usable — confirmation is not pending.
 * @param {{ user?: import("@supabase/supabase-js").User | null, session?: import("@supabase/supabase-js").Session | null } | null | undefined} data
 */
export function isEmailConfirmationPending(data) {
  return Boolean(data?.user) && !data?.session;
}

/**
 * Best-effort wipe of Supabase auth keys if the client is unavailable.
 * Keeps logout usable when config/SDK init failed on a flaky mobile network.
 */
function clearSupabaseAuthStorage() {
  try {
    const keys = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && (k.startsWith("sb-") || k.includes("supabase"))) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}

export async function signOut() {
  const sb = await getSupabase();
  if (!sb) {
    clearSupabaseAuthStorage();
    return;
  }
  // Prefer local clear so logout always works offline / when revoke fails.
  // Then attempt global revoke best-effort.
  try {
    await sb.auth.signOut({ scope: "local" });
  } catch {
    clearSupabaseAuthStorage();
  }
  try {
    await sb.auth.signOut({ scope: "global" });
  } catch {
    /* local already cleared */
  }
}

/**
 * Google OAuth (Supabase Auth). Redirects the browser to Google; on return,
 * `detectSessionInUrl` picks up the session.
 * Requires Google provider enabled in Supabase Dashboard + Google Cloud Console.
 */
export async function signInWithGoogle() {
  const sb = await getSupabase();
  if (!sb) throw new Error("Auth no configurado.");
  // Exact Site URL / Redirect URLs in Supabase must allow this origin
  // (www + apex + localhost). Trailing slash matches common allow-list entries.
  const redirectTo = new URL("/", window.location.origin).href;
  // No `prompt: "select_account"`: returning users with an active Google
  // session bounce straight back signed in, with zero clicks on Google.
  // Google still shows its account chooser when the account is ambiguous.
  const { data, error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo },
  });
  if (error) throw new Error(error.message || "No se pudo iniciar con Google.");
  return data;
}

/**
 * @param {import("@supabase/supabase-js").User | null | undefined} user
 * @param {string} provider
 */
function userHasProvider(user, provider) {
  if (!user) return false;
  const identities = Array.isArray(user.identities) ? user.identities : [];
  if (identities.length > 0) {
    return identities.some((id) => id?.provider === provider);
  }
  const providers = Array.isArray(user.app_metadata?.providers)
    ? user.app_metadata.providers
    : [];
  if (providers.length > 0) {
    return providers.includes(provider);
  }
  return user.app_metadata?.provider === provider;
}

/**
 * True when the user can manage email/password (has an email identity).
 * Google-only OAuth accounts have provider "google" and no "email" identity.
 * Linked accounts (google + email) return true so password controls stay available.
 *
 * @param {import("@supabase/supabase-js").User | null | undefined} user
 */
export function userHasEmailIdentity(user) {
  return userHasProvider(user, "email");
}

/**
 * True when Google is linked (OAuth-only or Google + email).
 *
 * @param {import("@supabase/supabase-js").User | null | undefined} user
 */
export function hasGoogleIdentity(user) {
  return userHasProvider(user, "google");
}

/**
 * Linked account: Google identity plus email/password identity.
 *
 * @param {import("@supabase/supabase-js").User | null | undefined} user
 */
export function isLinkedGoogleUser(user) {
  return Boolean(user && hasGoogleIdentity(user) && userHasEmailIdentity(user));
}

/**
 * Hide email/password account controls for Google OAuth-only users
 * (google identity present, no email identity).
 *
 * @param {import("@supabase/supabase-js").User | null | undefined} user
 */
export function isGoogleOAuthOnlyUser(user) {
  if (!user || userHasEmailIdentity(user)) return false;
  return hasGoogleIdentity(user);
}

export async function updateEmail() {
  throw new Error("El correo de la cuenta no se puede cambiar.");
}

/**
 * Send password recovery email (Supabase default: recovery **link**, not OTP).
 * Redirects back to site origin `/` (must be in Auth Redirect URLs allow-list).
 *
 * @param {string} email
 * @param {string} [captchaToken]
 */
export async function resetPasswordForEmail(email, captchaToken) {
  const sb = await getSupabase();
  if (!sb) throw new Error("Auth no configurado.");
  const nextEmail = String(email || "").trim();
  if (!nextEmail) throw new Error("Ingresá tu correo.");
  // Same origin allow-list pattern as Google OAuth (apex / www / localhost).
  const redirectTo = new URL("/", window.location.origin).href;
  /** @type {{ redirectTo: string, captchaToken?: string }} */
  const options = { redirectTo };
  const token = String(captchaToken || "").trim();
  if (token) options.captchaToken = token;
  const { data, error } = await sb.auth.resetPasswordForEmail(nextEmail, options);
  if (error) throw new Error(error.message || "No se pudo enviar el correo de recuperación.");
  return data;
}

/**
 * @param {string} password
 */
export async function updatePassword(password) {
  const sb = await getSupabase();
  if (!sb) throw new Error("Auth no configurado.");
  const { data: userData } = await sb.auth.getUser();
  if (isGoogleOAuthOnlyUser(userData?.user)) {
    throw new Error("Tu cuenta usa Google. Iniciá sesión con Continuar con Google.");
  }
  const next = String(password || "");
  if (next.length < 6) throw new Error("La contraseña debe tener al menos 6 caracteres.");
  const { data, error } = await sb.auth.updateUser({ password: next });
  if (error) throw new Error(error.message || "No se pudo cambiar la contraseña.");
  return data;
}

/**
 * @param {(
 *   session: import("@supabase/supabase-js").Session | null,
 *   event?: string,
 * ) => void} cb
 */
export async function onAuthChange(cb) {
  const sb = await getSupabase();
  if (!sb) {
    cb(null, "SIGNED_OUT");
    return { data: { subscription: { unsubscribe() {} } } };
  }
  // supabase-js ≥2.39 emits INITIAL_SESSION from onAuthStateChange. Do NOT
  // also call getSession()+cb — that double-fires and races onSession(null)
  // against SIGNED_IN, which can dismiss the welcome/plans overlay.
  const { data } = sb.auth.onAuthStateChange((event, session) => {
    cb(session || null, event);
  });
  return data;
}
