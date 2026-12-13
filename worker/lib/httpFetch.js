export const UA =
  "CanastaPY/0.1 (+https://canastapy.com; price-compare; respectful-bot)";

// Fallback used on retry: some stores are slow/flaky or throttle the bot UA when
// hit from a datacenter IP, so a second attempt poses as a normal browser.
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * Fetch HTML with a single retry on transient failures (timeout, network error,
 * 429, or 5xx). Casa Rica and other stores are occasionally slower than the
 * timeout or throttle the bot UA, which surfaced to users as "Error al consultar".
 * @param {string} url
 * @param {number} [timeoutMs=20000]
 * @param {number} [retries=1]
 */
export async function fetchHtml(url, timeoutMs = 20000, retries = 1) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "GET",
        redirect: "follow",
        signal: ctrl.signal,
        headers: {
          "User-Agent": attempt === 0 ? UA : BROWSER_UA,
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "es-PY,es;q=0.9,en;q=0.5",
          "Cache-Control": "no-cache",
        },
      });
      if (!res.ok) {
        const err = new Error(`http_${res.status}`);
        err.status = res.status;
        // Only retry on throttling / server-side errors; 4xx (except 429) is
        // a hard failure that won't change on a retry.
        if (res.status !== 429 && res.status < 500) throw err;
        lastErr = err;
      } else {
        return await res.text();
      }
    } catch (e) {
      lastErr = e;
      // AbortError (timeout) and network TypeErrors are transient → retry.
      if (e && e.status && e.status !== 429 && e.status < 500) throw e;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) await sleep(600 * (attempt + 1));
  }
  throw lastErr || new Error("fetch_failed");
}

/** @param {number} ms */
export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
