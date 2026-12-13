/**
 * Server-side Cloudflare Turnstile siteverify.
 * Secret: TURNSTILE_SECRET_KEY (same widget secret as Supabase Auth captcha).
 * Never log or return the secret.
 */

export const TURNSTILE_ALLOWED_HOSTNAMES = Object.freeze([
  "canastapy.com",
  "www.canastapy.com",
  "localhost",
  "127.0.0.1",
]);

export const SUPPORT_TURNSTILE_ACTION = "canasta-support";

/**
 * @param {unknown} token
 * @returns {string}
 */
export function normalizeTurnstileToken(token) {
  return String(token == null ? "" : token).trim();
}

/**
 * Verify a Turnstile response token with Cloudflare siteverify.
 * @param {Record<string, string>} env
 * @param {unknown} token
 * @param {{
 *   expectedAction?: string,
 *   remoteip?: string|null,
 *   allowedHostnames?: readonly string[],
 * }} [options]
 * @returns {Promise<{
 *   ok: boolean,
 *   status?: number,
 *   error?: string,
 *   reason?: string,
 *   action?: string,
 *   hostname?: string,
 *   codes?: string[],
 * }>}
 */
export async function verifyTurnstileToken(env, token, options = {}) {
  const secret = String(env.TURNSTILE_SECRET_KEY || "").trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      error: "Verificación de seguridad no configurada en el servidor.",
      reason: "missing_secret",
    };
  }

  const response = normalizeTurnstileToken(token);
  if (!response) {
    return {
      ok: false,
      status: 400,
      error: "Completá la verificación de seguridad.",
      reason: "missing_token",
    };
  }

  const body = new URLSearchParams();
  body.set("secret", secret);
  body.set("response", response);
  const remoteip = String(options.remoteip || "").trim();
  if (remoteip && remoteip !== "unknown") {
    body.set("remoteip", remoteip);
  }

  let upstream;
  try {
    upstream = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  } catch {
    return {
      ok: false,
      status: 502,
      error: "No se pudo verificar la seguridad. Probá de nuevo.",
      reason: "upstream_error",
    };
  }

  /** @type {Record<string, unknown>} */
  const data = await upstream.json().catch(() => ({}));
  if (!data || data.success !== true) {
    const codes = Array.isArray(data?.["error-codes"])
      ? data["error-codes"].map((c) => String(c))
      : [];
    return {
      ok: false,
      status: 403,
      error: "Verificación de seguridad fallida. Probá de nuevo.",
      reason: "failed",
      codes,
    };
  }

  const action = data.action != null ? String(data.action) : "";
  const expectedAction = String(options.expectedAction || "").trim();
  if (expectedAction && action && action !== expectedAction) {
    return {
      ok: false,
      status: 403,
      error: "Verificación de seguridad inválida.",
      reason: "bad_action",
      action,
    };
  }

  const hostname = data.hostname != null ? String(data.hostname).toLowerCase() : "";
  const allowed = options.allowedHostnames || TURNSTILE_ALLOWED_HOSTNAMES;
  if (hostname && !allowed.includes(hostname)) {
    return {
      ok: false,
      status: 403,
      error: "Verificación de seguridad inválida.",
      reason: "bad_hostname",
      hostname,
    };
  }

  return { ok: true, action, hostname };
}
