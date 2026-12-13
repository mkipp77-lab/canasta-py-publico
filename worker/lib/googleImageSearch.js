// Image → Google (Gemini + Search grounding) → query + supermarket links.
// Mirrors what a user does in Google with a photo + "Paraguay": discover
// local store product pages, then CanastaPY scrapes/maps those offers.

import { STORE_URL_HOSTS, safeStoreOfferUrl, sanitizeQuery } from "./sanitize.js";

/** Local copy — avoid circular import with imageSearch.js */
function looseCaptionQuery(raw) {
  let text = String(raw || "")
    .replace(/["'`*_#\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(/[.;:!?]/)[0] || "";
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .join(" ")
    .trim();
}

const DEFAULT_GEMINI_MODEL = "gemini-flash-lite-latest";
const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";

const STORE_NAMES = {
  superseis: "Superseis",
  stock: "Stock",
  casarica: "Casa Rica",
  fortis: "Fortis",
  arete: "Areté",
  sancayetano: "San Cayetano",
  supermas: "Supermas",
  losjardines: "Los Jardines",
  biggie: "Biggie",
  salemma: "Salemma",
};

const GOOGLE_PRODUCT_PROMPT =
  "Esta es la foto de un producto de supermercado. Identificá marca, producto y " +
  "tamaño, y buscá en Google ese producto en Paraguay en supermercados online " +
  "(Superseis, Stock, Casa Rica, Fortis, Areté, San Cayetano, Supermas, " +
  "Los Jardines, Biggie, Salemma / salemmaonline).\n\n" +
  "Respondé SOLO un JSON válido (sin markdown) con esta forma:\n" +
  '{"query":"marca producto tamaño","offers":[{"store":"stock","name":"…","url":"https://…","price_gs":12345}]}\n' +
  "- query: 2 a 8 palabras para buscar el mismo producto.\n" +
  "- store: uno de superseis|stock|casarica|fortis|arete|sancayetano|supermas|losjardines|biggie|salemma.\n" +
  "- url: link real del producto en ese súper (.com.py). No inventes URLs.\n" +
  "- price_gs: entero en guaraníes si aparece; si no, null.\n" +
  "- Máximo 1 offer por store. Si no hay link fiable, omití ese store.";

/**
 * Map a URL hostname to a known store_id, or null.
 * @param {string} url
 * @returns {string|null}
 */
export function storeIdFromUrl(url) {
  let hostname;
  try {
    hostname = new URL(String(url || "")).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (const [storeId, hosts] of Object.entries(STORE_URL_HOSTS)) {
    if (hosts.some((h) => hostname === h || hostname.endsWith(`.${h}`))) {
      return storeId;
    }
  }
  return null;
}

/**
 * Pull a JSON object from model text (raw or ```json fences).
 * @param {string} raw
 * @returns {any|null}
 */
export function parseGeminiJsonObject(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] || text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * True when the URL looks like a real store product page (not a Gemini-invented path).
 * @param {string} storeId
 * @param {string} url
 */
export function looksLikeStoreProductUrl(storeId, url) {
  let path;
  try {
    path = new URL(String(url || "")).pathname.toLowerCase();
  } catch {
    return false;
  }
  if (!path || path === "/") return false;
  switch (String(storeId || "")) {
    case "stock":
      return /\/products\/\d+/i.test(path);
    case "superseis":
      return /\/products?\/\d+/i.test(path) || /\/producto\//i.test(path);
    case "salemma":
      return /\/producto\//i.test(path);
    case "biggie":
      return /\/(product|producto|p)\//i.test(path) || /\d{4,}/.test(path);
    default:
      // Casa Rica / Fortis / Areté / San Cayetano / Supermas / Los Jardines
      return (
        /\/producto\//i.test(path) ||
        /-p\d+/i.test(path) ||
        /\/products?\/\d+/i.test(path)
      );
  }
}

/**
 * Normalize model / grounding hits into allowlisted supermarket links.
 * @param {unknown} offers
 * @param {string[]} groundingUrls
 * @returns {Array<{ store_id: string, store_name: string, url: string, name: string|null, price_gs: number|null }>}
 */
export function normalizeGoogleStoreLinks(offers, groundingUrls = []) {
  /** @type {Map<string, { store_id: string, store_name: string, url: string, name: string|null, price_gs: number|null }>} */
  const byStore = new Map();

  const consider = (rawUrl, name, price, storeHint) => {
    const store_id = STORE_URL_HOSTS[String(storeHint || "")]
      ? String(storeHint)
      : storeIdFromUrl(rawUrl);
    if (!store_id) return;
    const url = safeStoreOfferUrl(store_id, rawUrl);
    if (!url) return;
    if (!looksLikeStoreProductUrl(store_id, url)) return;

    const price_gs = Number.isFinite(Number(price)) && Number(price) > 0
      ? Math.round(Number(price))
      : null;
    const cleanName = String(name || "").replace(/\s+/g, " ").trim().slice(0, 240) || null;
    const prev = byStore.get(store_id);
    if (!prev) {
      byStore.set(store_id, {
        store_id,
        store_name: STORE_NAMES[store_id] || store_id,
        url,
        name: cleanName,
        price_gs,
      });
      return;
    }
    // Keep the richer row (name/price) when the same store appears twice.
    byStore.set(store_id, {
      ...prev,
      url: prev.name || prev.price_gs != null ? prev.url : url,
      name: prev.name || cleanName,
      price_gs: prev.price_gs != null ? prev.price_gs : price_gs,
    });
  };

  for (const o of Array.isArray(offers) ? offers : []) {
    consider(o?.url, o?.name, o?.price_gs, o?.store || o?.store_id);
  }
  for (const u of groundingUrls || []) {
    consider(u, null, null, null);
  }

  return [...byStore.values()];
}

/**
 * Collect web URIs from Gemini grounding metadata.
 * @param {any} data
 * @returns {string[]}
 */
export function extractGroundingUrls(data) {
  const chunks =
    data?.candidates?.[0]?.groundingMetadata?.groundingChunks ||
    data?.candidates?.[0]?.grounding_metadata?.grounding_chunks ||
    [];
  const urls = [];
  for (const chunk of chunks) {
    const uri = chunk?.web?.uri || chunk?.web?.url;
    if (uri) urls.push(String(uri));
  }
  return urls;
}

/**
 * Optional Google Search suggestions HTML (ToS attribution chip).
 * @param {any} data
 * @returns {string|null}
 */
export function extractSearchEntryPoint(data) {
  const html =
    data?.candidates?.[0]?.groundingMetadata?.searchEntryPoint?.renderedContent ||
    data?.candidates?.[0]?.grounding_metadata?.search_entry_point?.rendered_content ||
    null;
  const s = String(html || "").trim();
  return s ? s.slice(0, 4000) : null;
}

/**
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Sniff a coarse image MIME from magic bytes (Gemini needs a type).
 * @param {ArrayBuffer} buffer
 * @returns {string}
 */
export function sniffImageMime(buffer) {
  const u = new Uint8Array(buffer || new ArrayBuffer(0));
  if (u.length >= 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return "image/jpeg";
  if (
    u.length >= 8 &&
    u[0] === 0x89 &&
    u[1] === 0x50 &&
    u[2] === 0x4e &&
    u[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    u.length >= 6 &&
    u[0] === 0x47 &&
    u[1] === 0x49 &&
    u[2] === 0x46
  ) {
    return "image/gif";
  }
  if (
    u.length >= 12 &&
    u[0] === 0x52 &&
    u[1] === 0x49 &&
    u[2] === 0x46 &&
    u[3] === 0x46 &&
    u[8] === 0x57 &&
    u[9] === 0x45 &&
    u[10] === 0x42 &&
    u[11] === 0x50
  ) {
    return "image/webp";
  }
  return "image/jpeg";
}

/**
 * Call Gemini with the product photo + Google Search grounding.
 * @param {{ GEMINI_API_KEY?: string, GOOGLE_GEMINI_API_KEY?: string, GEMINI_MODEL?: string }} env
 * @param {ArrayBuffer} buffer
 * @returns {Promise<{
 *   ok: boolean,
 *   query?: string,
 *   caption?: string,
 *   google_links?: Array<{ store_id: string, store_name: string, url: string, name: string|null, price_gs: number|null }>,
 *   search_entry_point?: string|null,
 *   source?: string,
 *   error?: string
 * }>}
 */
export async function identifyWithGoogleSearch(env, buffer) {
  const apiKey = String(env?.GEMINI_API_KEY || env?.GOOGLE_GEMINI_API_KEY || "").trim();
  if (!apiKey) return { ok: false, error: "no_key" };
  if (!buffer || buffer.byteLength === 0) return { ok: false, error: "Imagen vacía." };

  const model = String(env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
  const mime = sniffImageMime(buffer);
  const url = `${GEMINI_URL}/${encodeURIComponent(model)}:generateContent`;
  const contents = [
    {
      role: "user",
      parts: [
        { inline_data: { mime_type: mime, data: arrayBufferToBase64(buffer) } },
        { text: GOOGLE_PRODUCT_PROMPT },
      ],
    },
  ];
  const generationConfig = {
    temperature: 0.2,
    maxOutputTokens: 1024,
  };

  /**
   * @param {boolean} withSearch
   * @returns {Promise<{ ok: true, data: any } | { ok: false, error: string, status?: number }>}
   */
  async function callGemini(withSearch) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents,
          ...(withSearch ? { tools: [{ google_search: {} }] } : {}),
          generationConfig,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        return { ok: false, error: String(msg).slice(0, 160), status: res.status };
      }
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 100) };
    }
  }

  // Prefer Search grounding (real PY supermarket links). Free-tier keys often
  // have Search quota = 0 → fall back to image-only Gemini for a clean query.
  let withSearch = true;
  let result = await callGemini(true);
  if (!result.ok) {
    const quotaBlocked =
      result.status === 429 ||
      /quota|resource_exhausted|billing|rate.?limit/i.test(result.error || "");
    if (quotaBlocked) {
      withSearch = false;
      result = await callGemini(false);
    }
    if (!result.ok) return { ok: false, error: result.error };
  }

  const data = result.data;
  const text = String(
    data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || "").join("\n") || "",
  ).trim();
  const parsed = parseGeminiJsonObject(text);
  const groundingUrls = withSearch ? extractGroundingUrls(data) : [];
  const google_links = normalizeGoogleStoreLinks(parsed?.offers, groundingUrls);

  const fromModel = sanitizeQuery(String(parsed?.query || ""), 80);
  const query =
    (fromModel.length >= 2 ? fromModel : "") ||
    looseCaptionQuery(text) ||
    (google_links[0]?.name ? looseCaptionQuery(google_links[0].name) : "");

  if (query.length < 2 && !google_links.length) {
    return { ok: false, error: "weak_signal", caption: text.slice(0, 240) };
  }

  return {
    ok: true,
    query: query.length >= 2 ? query : looseCaptionQuery(google_links[0]?.name || "producto"),
    caption: text.slice(0, 240),
    google_links,
    search_entry_point: withSearch ? extractSearchEntryPoint(data) : null,
    source: google_links.length ? "google_search" : "gemini",
  };
}
