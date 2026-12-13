/**
 * Support inbox via Resend.
 * Secrets: RESEND_API_KEY, SUPPORT_TO_EMAIL
 * Optional: SUPPORT_FROM_EMAIL (default CanastaPY <onboarding@resend.dev>)
 */

const MAX = { name: 80, reply: 120, subject: 160, message: 8000 };
const PROJECT_TAG = "CanastaPY";
const DEFAULT_FROM = "CanastaPY <onboarding@resend.dev>";

/** Basic email shape check (not full RFC). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * @param {unknown} value
 * @returns {string} normalized email or ""
 */
export function normalizeSupportEmail(value) {
  return String(value == null ? "" : value)
    .trim()
    .toLowerCase()
    .slice(0, MAX.reply);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidSupportEmail(value) {
  const email = normalizeSupportEmail(value);
  if (!email || email.length < 5 || email.length > MAX.reply) return false;
  if (email.includes("..") || email.startsWith(".") || email.endsWith(".")) return false;
  return EMAIL_RE.test(email);
}

function clip(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * @param {Record<string, string>} env
 * @param {{ name?: string, reply?: string, email?: string, subject?: string, message?: string }} body
 * @param {{
 *   requireEmail?: boolean,
 *   meta?: { ip?: string|null, userAgent?: string|null, country?: string|null, cfRay?: string|null },
 * }} [options]
 */
export async function sendSupportEmail(env, body, options = {}) {
  const apiKey = String(env.RESEND_API_KEY || "").trim();
  const toEmail = String(env.SUPPORT_TO_EMAIL || "").trim();
  const fromEmail =
    String(env.SUPPORT_FROM_EMAIL || DEFAULT_FROM).trim() || DEFAULT_FROM;

  if (!apiKey || !toEmail) {
    return { ok: false, status: 503, error: "Soporte no configurado en el servidor." };
  }

  const requireEmail = options.requireEmail !== false;
  const name = clip(body.name, MAX.name);
  const reply = normalizeSupportEmail(body.reply || body.email);
  const subject = clip(body.subject, MAX.subject);
  const message = clip(body.message, MAX.message);

  if (!name) {
    return { ok: false, status: 400, error: "El nombre es obligatorio." };
  }

  if (requireEmail) {
    if (!reply) {
      return { ok: false, status: 400, error: "El correo es obligatorio." };
    }
    if (!isValidSupportEmail(reply)) {
      return { ok: false, status: 400, error: "Ingresá un correo válido." };
    }
  } else if (reply && !isValidSupportEmail(reply)) {
    return { ok: false, status: 400, error: "Ingresá un correo válido." };
  }

  if (!subject) {
    return { ok: false, status: 400, error: "El asunto es obligatorio." };
  }
  if (!message) {
    return { ok: false, status: 400, error: "El mensaje es obligatorio." };
  }

  const meta = options.meta || {};
  const metaLines = [];
  if (meta.ip) metaLines.push("IP: " + clip(meta.ip, 80));
  if (meta.country) metaLines.push("País (CF): " + clip(meta.country, 8));
  if (meta.cfRay) metaLines.push("CF-Ray: " + clip(meta.cfRay, 80));
  if (meta.userAgent) metaLines.push("User-Agent: " + clip(meta.userAgent, 240));
  const metaBlock = metaLines.length ? "\n\n— Contexto\n" + metaLines.join("\n") : "";
  const metaHtml =
    metaLines.length > 0
      ? "<p><b>Contexto</b></p><pre style=\"white-space:pre-wrap;font-family:inherit\">" +
        escapeHtml(metaLines.join("\n")) +
        "</pre>"
      : "";

  const textBody =
    "Proyecto: " +
    PROJECT_TAG +
    "\nUsuario: " +
    name +
    "\nResponder a: " +
    (reply || "(no indicó)") +
    "\n\n" +
    message +
    metaBlock +
    "\n\n— " +
    PROJECT_TAG;

  const htmlBody =
    "<p><b>Proyecto:</b> " +
    escapeHtml(PROJECT_TAG) +
    "</p>" +
    "<p><b>Usuario:</b> " +
    escapeHtml(name) +
    "</p>" +
    "<p><b>Responder a:</b> " +
    escapeHtml(reply || "(no indicó)") +
    "</p>" +
    "<pre style=\"white-space:pre-wrap;font-family:inherit\">" +
    escapeHtml(message) +
    "</pre>" +
    metaHtml +
    "<p>— " +
    escapeHtml(PROJECT_TAG) +
    "</p>";

  const payload = {
    from: fromEmail,
    to: [toEmail],
    subject: "[" + PROJECT_TAG + "] " + subject,
    text: textBody,
    html: htmlBody,
  };
  // Reply-To only when a real validated email is present (never a placeholder).
  if (reply && isValidSupportEmail(reply)) {
    payload.reply_to = reply;
  }

  let upstream;
  try {
    upstream = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch {
    return { ok: false, status: 502, error: "No se pudo contactar el servicio de correo." };
  }

  const data = await upstream.json().catch(() => ({}));
  if (!upstream.ok) {
    const msg =
      (data && (data.message || (data.error && data.error.message))) ||
      "No se pudo enviar.";
    return {
      ok: false,
      status: upstream.status >= 400 ? upstream.status : 502,
      error: String(msg),
    };
  }

  return { ok: true, id: data.id || null };
}
