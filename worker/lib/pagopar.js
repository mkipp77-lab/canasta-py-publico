/**
 * PagoPar commerce checkout + order status (Workers-compatible HTTPS).
 *
 * Token rules (from Pagopar docs):
 *   iniciar-transaccion: sha1(privateKey + "VENTA-COMERCIO")
 *   consultar pedido:    sha1(privateKey + "CONSULTA")
 *
 * Note: docs also describe concatenations with public keys for some SDKs;
 * we follow the official PDF table for commerce tokens and verify payments
 * via GET pedido status rather than trusting browser redirects.
 */

import { rpc } from "./supabase.js";

const PAGOPAR_API = "https://api.pagopar.com/api";

/**
 * @param {Record<string, any>} env
 */
export function pagoparConfigured(env) {
  return Boolean(
    String(env.PAGOPAR_PUBLIC_KEY || "").trim() &&
      String(env.PAGOPAR_PRIVATE_KEY || "").trim(),
  );
}

/**
 * Monthly plan price in Gs (integer).
 * @param {Record<string, any>} env
 */
export function alertsMonthlyPriceGs(env) {
  const n = Math.round(Number(env.ALERTS_MONTHLY_PRICE_GS || 25000));
  if (!Number.isFinite(n) || n < 1000) return 25000;
  return Math.min(n, 5_000_000);
}

/**
 * @param {string} value
 */
export async function sha1Hex(value) {
  const data = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest("SHA-1", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {Record<string, any>} env
 * @param {string} kind  VENTA-COMERCIO | CONSULTA | ...
 */
export async function pagoparToken(env, kind) {
  const priv = String(env.PAGOPAR_PRIVATE_KEY || "").trim();
  return sha1Hex(priv + kind);
}

/**
 * Stable positive int pedido id from user + time bucket.
 * @param {string} userId
 */
export function nextPedidoComercioId(userId) {
  const hex = String(userId || "").replace(/-/g, "").slice(0, 8);
  const base = Number.parseInt(hex || "1", 16) || 1;
  // Keep within signed 32-ish range; mix seconds for uniqueness.
  const mix = Math.floor(Date.now() / 1000) % 1_000_000;
  return Math.abs((base % 900_000_000) * 1000 + mix) || Date.now() % 2_000_000_000;
}

/**
 * @param {Record<string, any>} env
 * @param {string} path
 * @param {Record<string, unknown>} body
 */
async function pagoparPost(env, path, body) {
  const res = await fetch(`${PAGOPAR_API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

/**
 * @param {Record<string, any>} env
 * @param {{
 *   userId: string,
 *   email?: string|null,
 *   name?: string|null,
 *   phone?: string|null,
 *   ruc?: string|null,
 *   returnUrl?: string|null,
 * }} opts
 */
export async function startPagoparCheckout(env, opts) {
  if (!pagoparConfigured(env)) {
    return { ok: false, error: "pagopar_not_configured" };
  }
  const secret = env.CRON_SECRET || "";
  if (!secret) return { ok: false, error: "cron_secret_missing" };

  const publicKey = String(env.PAGOPAR_PUBLIC_KEY).trim();
  const amount = alertsMonthlyPriceGs(env);
  const pedidoId = nextPedidoComercioId(opts.userId);
  const token = await pagoparToken(env, "VENTA-COMERCIO");
  const email = String(opts.email || "cliente@example.invalid").trim().slice(0, 120);
  const name = String(opts.name || "Suscriptor CanastaPY").trim().slice(0, 120);
  const phone = String(opts.phone || "0981000000").replace(/\D/g, "").slice(0, 20) || "0981000000";
  const ruc = String(opts.ruc || "0").replace(/\D/g, "").slice(0, 20) || "0";
  const city = String(env.PAGOPAR_CIUDAD || "1").trim() || "1";
  const category = String(env.PAGOPAR_CATEGORIA || "909").trim() || "909";

  const maxPay = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const fechaMaxima = formatPagoparDate(maxPay);

  const order = {
    token,
    public_key: publicKey,
    id_pedido_comercio: pedidoId,
    monto_total: amount,
    tipo_pedido: "VENTA-COMERCIO",
    fecha_maxima_pago: fechaMaxima,
    descripcion_resumen: "CanastaPY Alertas — plan mensual",
    comprador: {
      ruc,
      email,
      ciudad: city,
      nombre: name,
      telefono: phone,
      direccion: "Paraguay",
      documento: ruc,
      coordenadas: "",
      tipo_documento: "CI",
      direccion_referencia: "",
    },
    compras_items: [
      {
        ciudad: city,
        nombre: "Alertas de precios CanastaPY (mensual)",
        cantidad: 1,
        categoria: category,
        public_key: publicKey,
        url_imagen: "https://canastapy.com/img/icon-192.png",
        descripcion: "Notificaciones push cuando tus productos suben o bajan ≥3%",
        id_producto: 1,
        precio_total: amount,
        vendedor_telefono: "",
        vendedor_direccion: "",
        vendedor_direccion_referencia: "",
        vendedor_direccion_coordenadas: "",
      },
    ],
  };

  await rpc(env, "prepare_pagopar_checkout_for_user", {
    p_secret: secret,
    p_user_id: opts.userId,
    p_pedido_comercio: pedidoId,
    p_hash: null,
  });

  const started = await pagoparPost(env, "/comercios/1.1/iniciar-transaccion", order);
  if (!started.data?.respuesta) {
    return {
      ok: false,
      error: "pagopar_init_failed",
      detail: started.data?.resultado || started.data || null,
      status: started.status,
    };
  }

  const hash =
    typeof started.data.resultado === "string"
      ? started.data.resultado
      : started.data.resultado?.data ||
        started.data.resultado?.hash ||
        started.data.resultado?.hash_pedido ||
        null;

  if (hash) {
    await rpc(env, "prepare_pagopar_checkout_for_user", {
      p_secret: secret,
      p_user_id: opts.userId,
      p_pedido_comercio: pedidoId,
      p_hash: String(hash),
    }).catch(() => {});
  }

  const checkoutUrl = hash
    ? `https://www.pagopar.com/pagos/${hash}`
    : null;

  return {
    ok: true,
    pedido_comercio: pedidoId,
    hash,
    checkout_url: checkoutUrl,
    amount_gs: amount,
    return_url: opts.returnUrl || "https://canastapy.com/?alerts=paid",
  };
}

/**
 * @param {Date} d
 */
function formatPagoparDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

/**
 * @param {Record<string, any>} env
 * @param {string} hashPedido
 */
export async function fetchPagoparOrder(env, hashPedido) {
  if (!pagoparConfigured(env)) {
    return { ok: false, error: "pagopar_not_configured" };
  }
  const token = await pagoparToken(env, "CONSULTA");
  const publicKey = String(env.PAGOPAR_PUBLIC_KEY).trim();
  const res = await pagoparPost(env, "/pedidos/1.1/traer", {
    hash_pedido: String(hashPedido || "").trim(),
    token,
    token_publico: publicKey,
  });
  if (!res.data?.respuesta) {
    return { ok: false, error: "pagopar_lookup_failed", detail: res.data?.resultado };
  }
  const rows = Array.isArray(res.data.resultado) ? res.data.resultado : [res.data.resultado];
  const row = rows[0] || null;
  return { ok: true, order: row, raw: res.data };
}

/**
 * Apply a verified PagoPar payment (idempotent).
 * @param {Record<string, any>} env
 * @param {{
 *   userId?: string|null,
 *   pedidoComercio?: number|null,
 *   hash?: string|null,
 *   pagado: boolean,
 *   payload?: unknown,
 *   idempotencyKey: string,
 * }} input
 */
export async function applyPagoparPayment(env, input) {
  const secret = env.CRON_SECRET || "";
  if (!secret) return { ok: false, error: "cron_secret_missing" };

  let userId = input.userId || null;
  const pedido = input.pedidoComercio != null ? Number(input.pedidoComercio) : null;
  if (!userId && pedido != null && Number.isFinite(pedido)) {
    userId = await rpc(env, "find_user_by_pagopar_pedido", {
      p_secret: secret,
      p_pedido_comercio: pedido,
    });
  }

  return rpc(env, "apply_pagopar_payment_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_idempotency_key: String(input.idempotencyKey || "").slice(0, 200),
    p_pedido_comercio: pedido,
    p_hash: input.hash || null,
    p_pagado: Boolean(input.pagado),
    p_payload: input.payload || {},
    p_period_days: 30,
  });
}

/**
 * Reconcile pending hashes that never received a webhook.
 * @param {Record<string, any>} env
 * @param {{ limit?: number }} [opts]
 */
export async function reconcilePagoparPending(env, opts = {}) {
  if (!pagoparConfigured(env)) {
    return { ok: true, skipped: true, reason: "pagopar_not_configured" };
  }
  // Lightweight: rely on webhook + explicit verify endpoint.
  // Optional future: query subscriptions with hash and unpaid status.
  void opts;
  return { ok: true, checked: 0 };
}

/**
 * Verify a hash with PagoPar and activate entitlement if paid.
 * @param {Record<string, any>} env
 * @param {{ hash: string, userId?: string|null, pedidoComercio?: number|null }} input
 */
export async function verifyAndApplyPagoparHash(env, input) {
  const hash = String(input.hash || "").trim();
  if (!hash) return { ok: false, error: "missing_hash" };
  const looked = await fetchPagoparOrder(env, hash);
  if (!looked.ok) return looked;
  const order = looked.order || {};
  const pagado = Boolean(order.pagado);
  const pedido =
    input.pedidoComercio != null
      ? Number(input.pedidoComercio)
      : Number(order.id_pedido_comercio || order.numero_pedido || 0) || null;

  const applied = await applyPagoparPayment(env, {
    userId: input.userId || null,
    pedidoComercio: pedido,
    hash,
    pagado,
    payload: order,
    idempotencyKey: `hash:${hash}:${pagado ? "1" : "0"}`,
  });
  return { ok: true, pagado, applied, order };
}
