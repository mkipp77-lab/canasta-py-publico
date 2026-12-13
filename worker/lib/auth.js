/**
 * Supabase Auth helpers for Workers (GoTrue user lookup + JWT forwarding).
 */

/**
 * @param {Request} request
 * @returns {string|null}
 */
export function bearerToken(request) {
  const h = request.headers.get("Authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : null;
}

/**
 * Validate access token via GoTrue /auth/v1/user.
 * @param {Record<string, string>} env
 * @param {string|null} jwt
 * @returns {Promise<{ id: string, email?: string }|null>}
 */
export async function getAuthUser(env, jwt) {
  const token = String(jwt || "").trim();
  const url = String(env.SUPABASE_URL || "").replace(/\/$/, "");
  const anon = env.SUPABASE_ANON_KEY;
  if (!token || !url || !anon) return null;
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: anon,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const id = String(data?.id || "").trim();
    if (!id) return null;
    return { id, email: data.email ? String(data.email) : undefined };
  } catch {
    return null;
  }
}

/**
 * @param {Request} request
 * @param {Record<string, string>} env
 */
export async function requireAuthUser(request, env) {
  return getAuthUser(env, bearerToken(request));
}
