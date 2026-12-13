/**
 * Account-backed Mi lista: promote compare offers → tracked product + list row.
 *
 * Rule: attach to the canonical / cheapest existing tracked product when offers
 * already match (or the name resolves to canasta). Do not invent a parallel
 * list_backed product that would duplicate Estadística.
 */

import { rpc } from "./supabase.js";
import { sanitizeQuery } from "./sanitize.js";
import { resolveCanastaSlug } from "./resolve.js";

const MAX_OFFERS = 20;

/** Free / trial / logged-in without paid active period. */
export const LIST_LIMIT_DEFAULT = 30;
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
  if (String(sub.status || "") !== "active") return false;
  if (sub.current_period_end == null || sub.current_period_end === "") return true;
  const end = Date.parse(String(sub.current_period_end));
  return Number.isFinite(end) && end > nowMs;
}

/**
 * List size perk is for paid `active` only — not trialing.
 * @param {{ status?: string, current_period_end?: string|null, has_access?: boolean }|null|undefined} sub
 * @returns {number}
 */
export function listItemLimitForSubscription(sub) {
  if (isPaidListEligible(sub)) return LIST_LIMIT_PAID;
  return LIST_LIMIT_DEFAULT;
}

/**
 * Spanish copy when add hits the cap (conversion hook for non-paid).
 * @param {{ status?: string, current_period_end?: string|null, has_access?: boolean }|null|undefined} sub
 * @returns {string}
 */
export function listFullMessage(sub) {
  const limit = listItemLimitForSubscription(sub);
  if (limit >= LIST_LIMIT_PAID) {
    return `Llegaste al tope de tu suscripción (${limit} productos).`;
  }
  return `Llegaste al tope de tu cuenta (${limit} productos). Con suscripción podés llegar a ${LIST_LIMIT_PAID}.`;
}

/**
 * @param {string} name
 */
export function slugFromProductName(name) {
  const base = String(name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base.length >= 2 ? `u-${base}` : `u-${Date.now().toString(36)}`;
}

/**
 * Prefer an existing canasta slug over a generated u-* orphan when adding.
 * @param {string|null|undefined} slug
 * @param {string} name
 * @returns {string}
 */
export function resolveListProductSlug(slug, name) {
  let s = String(slug || "").trim().slice(0, 120);
  if (s.startsWith("live:")) s = "";
  if (s && !s.startsWith("u-")) return s;

  const hit = resolveCanastaSlug(name);
  if (hit?.slug) return hit.slug;

  if (s) return s;
  return slugFromProductName(name);
}

/**
 * @param {unknown} raw
 * @returns {Array<Record<string, unknown>>}
 */
export function sanitizeOffersPayload(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {Array<Record<string, unknown>>} */
  const out = [];
  for (const o of raw.slice(0, MAX_OFFERS)) {
    if (!o || typeof o !== "object") continue;
    const store_id = String(o.store_id || "").trim().slice(0, 40);
    const external_id = String(o.external_id || "").trim().slice(0, 120);
    const price_gs = Math.round(Number(o.price_gs));
    const name = String(o.name || "").trim().slice(0, 240);
    const url = String(o.url || o.product_url || "").trim().slice(0, 500);
    if (!store_id || !external_id || !Number.isFinite(price_gs) || price_gs <= 0) continue;
    out.push({
      store_id,
      external_id,
      name: name || store_id,
      price_gs,
      url: url || null,
      in_stock: o.in_stock !== false,
    });
  }
  return out;
}

/**
 * @param {Record<string, string>} env
 * @param {string} userId
 * @param {{
 *   slug?: string|null,
 *   name: string,
 *   offers?: unknown,
 *   brand?: string|null,
 *   size_label?: string|null,
 * }} body
 */
export async function addProductToUserList(env, userId, body) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");

  const name = sanitizeQuery(body?.name || "") || String(body?.name || "").trim().slice(0, 160);
  if (name.length < 2) {
    return { ok: false, error: "Nombre de producto inválido." };
  }

  const slug = resolveListProductSlug(body?.slug, name);
  const offers = sanitizeOffersPayload(body?.offers);

  const productId = await rpc(env, "ensure_tracked_product", {
    p_secret: secret,
    p_slug: slug,
    p_name: name,
    p_offers: offers,
    p_brand: body?.brand ? String(body.brand).slice(0, 80) : null,
    p_size_label: body?.size_label ? String(body.size_label).slice(0, 40) : null,
    p_category: "lista",
  });

  const pid = typeof productId === "string" ? productId : productId?.id || productId;
  if (!pid) {
    return { ok: false, error: "No se pudo registrar el producto." };
  }

  const added = await rpc(env, "add_list_item_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_product_id: pid,
  });

  const finalSlug = String(added?.slug || slug || "").slice(0, 120);

  return {
    ok: true,
    product_id: pid,
    slug: finalSlug,
    already: Boolean(added?.already),
    remapped: Boolean(finalSlug && finalSlug !== slug),
  };
}

/**
 * @param {Record<string, string>} env
 * @param {string} userId
 * @param {number} [days]
 */
export async function getUserListTrends(env, userId, days = 30) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const rows =
    (await rpc(env, "get_list_trends_for_user", {
      p_secret: secret,
      p_user_id: userId,
      p_days: Math.min(Math.max(Number(days) || 30, 7), 365),
    })) || [];
  return rows;
}

/**
 * @param {Record<string, string>} env
 * @param {string} userId
 * @param {string} productId
 */
export async function removeFromUserList(env, userId, productId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  return rpc(env, "remove_list_item_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_product_id: productId,
  });
}

