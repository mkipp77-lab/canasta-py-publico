import { sanitizeQuery, sanitizeSlugs } from "./sanitize.js";

/**
 * In-memory rate limit (per isolate). Good enough for MVP on Workers.
 * @typedef {{ count: number, resetAt: number }} Bucket
 */

const buckets = new Map();

/**
 * @param {string} key
 * @param {number} limit
 * @param {number} windowMs
 */
export function rateLimit(key, limit = 60, windowMs = 60_000) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now >= b.resetAt) {
    b = { count: 0, resetAt: now + windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  const allowed = b.count <= limit;
  return {
    allowed,
    remaining: Math.max(0, limit - b.count),
    resetAt: b.resetAt,
  };
}

/** @param {Request} request */
export function clientIp(request) {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

/**
 * Constant-time string compare (via SHA-256) so secret checks do not leak length/prefix timing.
 * @param {string} a
 * @param {string} b
 */
export async function secretsEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let out = 0;
  for (let i = 0; i < va.length; i++) out |= va[i] ^ vb[i];
  return out === 0;
}

/**
 * Cron / admin secret from headers only (never query string — leaks via logs/Referer).
 * @param {Request} request
 * @param {Record<string, string>} env
 */
export async function authorizeCronSecret(request, env) {
  const expected = String(env.CRON_SECRET || "");
  if (!expected) return false;
  const provided =
    request.headers.get("X-Cron-Secret") ||
    request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ||
    "";
  return secretsEqual(provided, expected);
}

/**
 * @param {Request} request
 * @param {Record<string, string>} env
 */
export function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allow = String(env.CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    // Do not advertise X-Cron-Secret — cron/admin auth is same-origin/server-only.
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };

  // Secure default: never reflect arbitrary Origins. Same-origin browser calls
  // do not need ACAO. Local/dev must set CORS_ORIGINS explicitly (e.g. localhost).
  if (origin && allow.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

export const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' https://cdn.jsdelivr.net https://challenges.cloudflare.com https://static.cloudflareinsights.com",
    "frame-src https://challenges.cloudflare.com",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://challenges.cloudflare.com https://cloudflareinsights.com https://static.cloudflareinsights.com",
    "upgrade-insecure-requests",
  ].join("; "),
};

/**
 * Cache policy for static UI assets. HTML stays no-store; versioned URLs (?v=)
 * and images get long immutable cache; other static files get a week + SWR.
 * @param {string} pathname
 * @param {string} [requestUrl]
 */
export function assetCacheControl(pathname, requestUrl = "") {
  if (pathname === "/" || pathname.endsWith(".html")) return "no-store";
  // Service worker + manifest must revalidate so installability updates promptly.
  if (
    pathname === "/sw.js" ||
    pathname.endsWith(".webmanifest") ||
    pathname === "/manifest.json"
  ) {
    return "no-cache";
  }
  let versioned = false;
  try {
    versioned = Boolean(requestUrl) && new URL(requestUrl).searchParams.has("v");
  } catch {
    versioned = false;
  }
  if (versioned || pathname.startsWith("/img/") || pathname.startsWith("/fonts/")) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=604800, stale-while-revalidate=2592000";
}

/**
 * @param {unknown} body
 * @param {number} status
 * @param {Record<string, string>} [extra]
 */
export function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...SECURITY_HEADERS,
      ...extra,
    },
  });
}

export function publicError(status, message) {
  return json({ error: message }, status);
}

export { sanitizeQuery, sanitizeSlugs };
