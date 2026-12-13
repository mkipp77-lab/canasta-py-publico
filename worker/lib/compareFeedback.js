/**
 * Thumbs up/down on cross-store comparisons.
 * Down: persist bad_comparisons + share link, email support like Sugerencias.
 */

import { createShareLink, expireShareLink, isValidShareId, sharePublicUrl } from "./shareLinks.js";
import { saveMatchFeedback } from "./feedback.js";
import { sendSupportEmail } from "./support.js";
import { rpc } from "./supabase.js";

/**
 * @param {unknown} raw
 * @returns {Array<Record<string, unknown>>}
 */
function slimMatches(raw) {
  return (Array.isArray(raw) ? raw : [])
    .slice(0, 8)
    .map((m) => ({
      store_id: String(m?.store_id || "").slice(0, 40),
      store_name: String(m?.store_name || m?.store_id || "").slice(0, 80),
      name: String(m?.name || "").slice(0, 240),
      price_gs: Number(m?.price_gs) || null,
      external_id: String(m?.external_id || "").slice(0, 120),
      url: m?.url ? String(m.url).slice(0, 500) : null,
      is_source: Boolean(m?.is_source),
    }))
    .filter((m) => m.store_id && m.name);
}

/**
 * Ensure a short `/c/:id` exists for a bad-comparison report.
 * @param {{ SEARCH_CACHE?: KVNamespace } & Record<string, string>} env
 * @param {Record<string, unknown>} body
 * @param {string} [origin]
 */
async function ensureShareForDown(env, body, origin) {
  const existingId = String(body.share_id || "").trim().toLowerCase();
  if (isValidShareId(existingId)) {
    const url =
      String(body.share_url || "").trim() || sharePublicUrl(existingId, origin);
    return { share_id: existingId, share_url: url, created: false };
  }

  const compare = String(body.compare || "").trim().slice(0, 200);
  const q = String(body.search_query || body.query || "").trim().slice(0, 120);
  if (!compare) {
    return { share_id: null, share_url: String(body.share_url || "").trim() || null, created: false };
  }

  const created = await createShareLink(env, {
    compare,
    q: q || null,
    title: body.product_name || body.title || null,
    image: body.image || null,
    snapshot: body.snapshot || null,
  });
  if (!created?.id) {
    return { share_id: null, share_url: null, created: false };
  }
  return {
    share_id: created.id,
    share_url: sharePublicUrl(created.id, origin),
    created: true,
  };
}

/**
 * Build a richer support-email body for thumbs-down reports (includes origin IP for spam triage).
 * @param {{
 *   product_name: string,
 *   search_query?: string|null,
 *   compare?: string|null,
 *   share_id?: string|null,
 *   share_url?: string|null,
 *   bad_id?: string|null,
 *   matches?: Array<Record<string, unknown>>,
 *   missing?: Array<Record<string, unknown>>,
 *   seed?: Record<string, unknown>|null,
 *   ip?: string|null,
 *   user_agent?: string|null,
 *   country?: string|null,
 *   cf_ray?: string|null,
 *   created_at?: string|null,
 * }} data
 */
export function buildBadComparisonEmailMessage(data) {
  const product_name = String(data.product_name || "").trim() || "(sin nombre)";
  const search_query = String(data.search_query || "").trim() || "(sin query)";
  const compare = String(data.compare || "").trim() || "(n/a)";
  const share_url = String(data.share_url || "").trim();
  const share_id = String(data.share_id || "").trim() || "(n/a)";
  const bad_id = String(data.bad_id || "").trim() || "(n/a)";
  const ip = String(data.ip || "").trim() || "unknown";
  const country = String(data.country || "").trim() || "(n/a)";
  const cf_ray = String(data.cf_ray || "").trim() || "(n/a)";
  const user_agent = String(data.user_agent || "").trim().slice(0, 300) || "(n/a)";
  const created_at = String(data.created_at || new Date().toISOString());
  const matches = Array.isArray(data.matches) ? data.matches : [];
  const missing = Array.isArray(data.missing) ? data.missing : [];
  const seed = data.seed && typeof data.seed === "object" ? data.seed : null;

  const matchLines = matches.length
    ? matches
        .map((m, i) => {
          const store = m.store_name || m.store_id || "?";
          const price = m.price_gs != null ? `Gs ${m.price_gs}` : "sin precio";
          const src = m.is_source ? " [fuente]" : "";
          const id = m.external_id ? ` id=${m.external_id}` : "";
          const url = m.url ? `\n     ${m.url}` : "";
          return `${i + 1}. [${store}] ${m.name || "?"}${src}\n     ${price}${id}${url}`;
        })
        .join("\n")
    : "(sin matches)";

  const missingLines = missing.length
    ? missing
        .map((m) => `- ${m.store_name || m.store_id || "?"}: ${m.status || "?"}`)
        .join("\n")
    : "(ninguno)";

  const seedLine = seed
    ? `${seed.store_id || "?"} / ${seed.external_id || "?"} — ${seed.name || "?"} (${seed.price_gs ?? "?"})`
    : "(n/a)";

  return [
    "Reporte: mala comparación (thumbs down)",
    "",
    "— Origen (para triage / anti-spam) —",
    `IP: ${ip}`,
    `País (CF): ${country}`,
    `CF-Ray: ${cf_ray}`,
    `User-Agent: ${user_agent}`,
    `Fecha: ${created_at}`,
    "",
    "— Producto —",
    `Nombre: ${product_name}`,
    `Búsqueda: ${search_query}`,
    `Compare key: ${compare}`,
    `Seed: ${seedLine}`,
    "",
    "— Enlaces —",
    `Share URL: ${share_url || "(sin enlace corto)"}`,
    `Share id: ${share_id}`,
    `Bad id: ${bad_id}`,
    "",
    "— Matches —",
    matchLines,
    "",
    "— Missing —",
    missingLines,
  ].join("\n");
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace } & Record<string, string>} env
 * @param {Record<string, unknown>} body
 * @param {{ origin?: string, ip?: string, userAgent?: string, country?: string, cfRay?: string }} [opts]
 */
export async function saveCompareFeedback(env, body, opts = {}) {
  const voteRaw = String(body.vote || "").trim().toLowerCase();
  const vote = voteRaw === "up" || voteRaw === "down" ? voteRaw : null;
  if (!vote) {
    return { ok: false, error: "Voto inválido (up o down)." };
  }

  const product_name = String(body.product_name || "").trim().slice(0, 240);
  if (product_name.length < 2) {
    return { ok: false, error: "Falta el nombre del producto." };
  }

  const search_query = String(body.search_query || body.query || "").trim().slice(0, 160) || null;
  const matches = slimMatches(body.matches);
  const missing = Array.isArray(body.missing)
    ? body.missing.slice(0, 6).map((m) => ({
        store_id: String(m?.store_id || "").slice(0, 40),
        store_name: String(m?.store_name || "").slice(0, 80),
        status: String(m?.status || "").slice(0, 40),
      }))
    : [];
  const seed =
    matches.find((m) => m.is_source) ||
    (body.seed && typeof body.seed === "object"
      ? {
          store_id: String(body.seed.store_id || "").slice(0, 40),
          external_id: String(body.seed.external_id || "").slice(0, 120),
          name: String(body.seed.name || "").slice(0, 240),
          price_gs: Number(body.seed.price_gs) || null,
        }
      : null);

  // Keep star-rating pipeline (deny/learn) in sync without showing stars in UI.
  let ratingResult = null;
  try {
    ratingResult = await saveMatchFeedback(env, {
      rating: vote === "up" ? 5 : 1,
      product_name,
      search_query,
      matches,
      missing,
      comment: vote === "down" ? "thumbs_down" : "thumbs_up",
    });
  } catch {
    /* best-effort */
  }

  if (vote === "up") {
    return {
      ok: true,
      vote: "up",
      rating_id: ratingResult?.id || null,
    };
  }

  const origin = opts.origin || "https://canastapy.com";
  const share = await ensureShareForDown(env, body, origin);
  const clientMeta = {
    ip: String(opts.ip || "").trim().slice(0, 80) || null,
    user_agent: String(opts.userAgent || "").trim().slice(0, 300) || null,
    country: String(opts.country || "").trim().slice(0, 8) || null,
    cf_ray: String(opts.cfRay || "").trim().slice(0, 64) || null,
  };
  const payload = {
    vote: "down",
    product_name,
    search_query,
    seed,
    matches,
    missing,
    compare: String(body.compare || "").slice(0, 200) || null,
    created_at: new Date().toISOString(),
    client: clientMeta,
  };

  let badId = null;
  try {
    const inserted = await rpc(
      env,
      "insert_bad_comparison",
      {
        p_share_id: share.share_id,
        p_share_url: share.share_url,
        p_payload: payload,
      },
      { service: false },
    );
    if (inserted?.ok && inserted.id) badId = String(inserted.id);
  } catch (e) {
    console.error("insert_bad_comparison_failed", e?.message || e);
  }

  let email = { ok: false, skipped: true };
  try {
    email = await sendSupportEmail(
      env,
      {
        name: "Comparación",
        subject: "bad comparison",
        message: buildBadComparisonEmailMessage({
          product_name,
          search_query,
          compare: payload.compare,
          share_id: share.share_id,
          share_url: share.share_url,
          bad_id: badId,
          matches,
          missing,
          seed,
          ip: clientMeta.ip,
          user_agent: clientMeta.user_agent,
          country: clientMeta.country,
          cf_ray: clientMeta.cf_ray,
          created_at: payload.created_at,
        }),
      },
      { requireEmail: false },
    );
  } catch (e) {
    console.error("bad_comparison_email_failed", e?.message || e);
    email = { ok: false, error: e?.message || "email_failed" };
  }

  return {
    ok: true,
    vote: "down",
    id: badId,
    share_id: share.share_id,
    share_url: share.share_url,
    share_created: share.created,
    emailed: Boolean(email?.ok),
    rating_id: ratingResult?.id || null,
  };
}

/**
 * Mark bad comparison(s) resolved and expire the share snapshot/KV.
 * @param {{ SEARCH_CACHE?: KVNamespace } & Record<string, string>} env
 * @param {{ id?: string|null, share_id?: string|null }} opts
 */
export async function resolveBadComparison(env, opts = {}) {
  const id = opts.id ? String(opts.id).trim() : null;
  const share_id = opts.share_id
    ? String(opts.share_id).trim().toLowerCase()
    : null;
  if (!id && !share_id) {
    return { ok: false, error: "Falta id o share_id." };
  }
  if (share_id && !isValidShareId(share_id)) {
    return { ok: false, error: "share_id inválido." };
  }

  const secret = String(env.CRON_SECRET || "").trim();
  if (!secret) {
    return { ok: false, error: "CRON_SECRET no configurado." };
  }

  let result = null;
  try {
    result = await rpc(
      env,
      "resolve_bad_comparison",
      {
        p_secret: secret,
        p_id: id || null,
        p_share_id: share_id || null,
      },
      { service: false },
    );
  } catch (e) {
    console.error("resolve_bad_comparison_rpc_failed", e?.message || e);
    return { ok: false, error: "No se pudo resolver en la base." };
  }

  if (!result?.ok) {
    return {
      ok: false,
      error:
        result?.reason === "not_found"
          ? "No se encontró el reporte abierto."
          : result?.reason || "No se pudo resolver.",
    };
  }

  const expireId = share_id || null;
  if (expireId) {
    await expireShareLink(env, expireId);
  }

  return {
    ok: true,
    resolved: Number(result.resolved) || 0,
    ids: result.ids || [],
    share_id: result.share_id || expireId,
    share_expired: true,
  };
}
