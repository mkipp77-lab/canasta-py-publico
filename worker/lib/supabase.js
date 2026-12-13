/**
 * Minimal Supabase REST helper (no SDK — fewer deps, explicit control).
 */

/**
 * @param {Record<string, string>} env
 * @param {{ service?: boolean }} [opts]
 */
export function supabaseConfig(env, opts = {}) {
  const url = env.SUPABASE_URL;
  const key = opts.service ? env.SUPABASE_SERVICE_ROLE_KEY : env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return { url: url.replace(/\/$/, ""), key };
}

/**
 * @param {Record<string, string>} env
 * @param {string} path query path after /rest/v1
 * @param {{ service?: boolean, method?: string, body?: unknown, prefer?: string }} [opts]
 */
export async function supabaseFetch(env, path, opts = {}) {
  const cfg = supabaseConfig(env, { service: opts.service });
  if (!cfg) throw new Error("supabase_not_configured");

  const headers = {
    apikey: cfg.key,
    Authorization: `Bearer ${cfg.key}`,
    "Content-Type": "application/json",
  };
  if (opts.prefer) headers.Prefer = opts.prefer;

  const res = await fetch(`${cfg.url}/rest/v1/${path}`, {
    method: opts.method || "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!res.ok) {
    const err = new Error("supabase_error");
    err.status = res.status;
    err.detail = typeof data === "object" ? data : { message: String(data).slice(0, 200) };
    throw err;
  }
  return data;
}

/**
 * Call a PostgREST RPC.
 * @param {Record<string, string>} env
 * @param {string} fn
 * @param {Record<string, unknown>} args
 * @param {{ service?: boolean }} [opts]
 */
export async function rpc(env, fn, args, opts = {}) {
  return supabaseFetch(env, `rpc/${fn}`, {
    method: "POST",
    body: args,
    service: opts.service,
  });
}
