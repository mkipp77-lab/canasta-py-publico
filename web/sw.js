/* CanastaPY — PWA installability + safe static caching.
 *
 * Never cache: HTML navigations, /api/*, Supabase (cross-origin ignored),
 * /sw.js, or the web manifest. Cache-first only for versioned (?v=) assets
 * and /img/* — query string is part of the Cache API request key.
 */
const CACHE = "canastapy-static-v9";

self.addEventListener("install", (event) => {
  // Activate immediately so stuck clients pick up this policy without a second visit.
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            // Drop every previous shell/static cache (incl. canastapy-shell-v1).
            .filter((k) => k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

/**
 * @param {URL} url
 */
function mustNeverCache(url) {
  const p = url.pathname;
  if (p === "/" || p.endsWith(".html")) return true;
  if (p.startsWith("/api/")) return true;
  if (p === "/sw.js") return true;
  if (p.endsWith(".webmanifest") || p === "/manifest.json") return true;
  return false;
}

/**
 * @param {URL} url
 */
function isCacheableStatic(url) {
  if (url.pathname.startsWith("/img/")) return true;
  return url.searchParams.has("v");
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Navigations + auth/API/HTML/manifest/SW: network only (do not intercept).
  if (req.mode === "navigate" || mustNeverCache(url)) return;

  if (!isCacheableStatic(url)) return;

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      // match(req) keys on full URL including ?v=
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) {
        void cache.put(req, res.clone()).catch(() => {});
      }
      return res;
    }),
  );
});

self.addEventListener("push", (event) => {
  // iOS treats missing waitUntil(showNotification) as a silent push and may
  // drop the subscription. Always show something, even if payload parse fails.
  event.waitUntil(
    (async () => {
      /** @type {{ title?: string, body?: string, url?: string, tag?: string }} */
      let data = {};
      try {
        data = event.data ? event.data.json() : {};
      } catch {
        try {
          const text = event.data ? event.data.text() : "";
          data = text ? { body: text } : {};
        } catch {
          data = {};
        }
      }
      const title = String(data.title || "CanastaPY").slice(0, 80);
      const body = String(
        data.body || "Hay un cambio de precio en tu lista.",
      ).slice(0, 180);
      const url = String(data.url || "/").slice(0, 300);
      // Unique tag so iOS doesn't silently replace without alerting.
      const tag = String(data.tag || `price-alert-${Date.now()}`).slice(0, 80);
      const origin = self.location.origin;
      try {
        await self.registration.showNotification(title, {
          body,
          icon: `${origin}/img/favicon-192.png`,
          badge: `${origin}/img/favicon-192.png`,
          tag,
          data: { url },
        });
      } catch {
        // Last resort: minimal notification without icons (iOS can reject bad options).
        await self.registration.showNotification(title, { body, tag, data: { url } });
      }
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = event.notification?.data?.url || "/";
  let target = "/";
  try {
    target = new URL(raw, self.location.origin).href;
  } catch {
    target = self.location.origin + "/";
  }
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of all) {
        if (!("focus" in client)) continue;
        try {
          await client.focus();
          // iOS ignores client.navigate() in standalone PWAs, so hand the
          // target to the page and let the app route it client-side.
          client.postMessage({ type: "notification-click", url: target });
          if ("navigate" in client) {
            await client.navigate(target).catch(() => {});
          }
          return;
        } catch {
          /* try next client */
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(target);
      }
    })(),
  );
});
