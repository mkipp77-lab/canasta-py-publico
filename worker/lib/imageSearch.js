// Image → search query (+ optional supermarket links).
// Prefer Gemini + Google Search grounding when GEMINI_API_KEY is set (finds
// local PY store product pages like a manual Google image search). Else
// Google Cloud Vision (logo + OCR), NVIDIA VLM, then Workers AI (LLaVA).

import { nvidiaConfigured, nvidiaVisionChat } from "./nvidiaAi.js";

const VISION_MODEL = "@cf/llava-hf/llava-1.5-7b-hf";
const GOOGLE_VISION_URL = "https://vision.googleapis.com/v1/images:annotate";

const VISION_PROMPT =
  "Identificá el producto de supermercado en la imagen. " +
  "Si hay envase: priorizá MARCA + nombre + tamaño (ml, L, g, kg). " +
  "Ejemplos: 'Coca Cola 2L', 'Pajarito yerba 1kg'. " +
  "Si es fruta o verdura sin etiqueta (granel): respondé solo el nombre en español, " +
  "ej: 'manzana roja', 'tomate', 'banana', 'cebolla'. " +
  "Respondé SOLO 2 a 6 palabras del producto (sin frase completa, sin 'el producto es'). " +
  "No inventes marcas. No copies estas instrucciones.";

// Filler words the caption model tends to add; stripped so the query stays tight.
const FILLER = new Set([
  "the", "a", "an", "this", "is", "of", "image", "shows", "picture", "photo",
  "product", "bottle", "package", "packet", "box", "can", "brand", "una", "un",
  "el", "la", "los", "las", "de", "del", "es", "este", "esta", "producto",
  "imagen", "foto", "muestra", "botella", "paquete", "envase", "lata", "marca",
  "con", "y", "que", "se", "ve", "parece", "there", "in", "logo",
  "supermercado", "identifica", "identificá", "prioridad", "prioriza", "responde",
  "solo", "palabras", "nombre", "tamaño",
]);

/** English Vision labels → short Spanish grocery queries (produce / staples). */
const LABEL_ES = [
  [/green\s*apple/, "manzana verde"],
  [/red\s*apple/, "manzana roja"],
  [/\bapple\b/, "manzana"],
  [/\bbanana\b/, "banana"],
  [/\btomato\b/, "tomate"],
  [/\bonion\b/, "cebolla"],
  [/\bpotato\b/, "papa"],
  [/\bgarlic\b/, "ajo"],
  [/orange|citrus/, "naranja"],
  [/\blemon\b/, "limon"],
  [/\blime\b/, "lima"],
  [/grape|uva/, "uva"],
  [/strawberry|frutilla/, "frutilla"],
  [/\begg\b/, "huevos"],
  [/carrot|zanahoria/, "zanahoria"],
  [/lettuce|lechuga/, "lechuga"],
  [/broccoli/, "brocoli"],
  [/cucumber|pepino/, "pepino"],
  [/avocado|palta/, "palta"],
  [/milk|leche/, "leche"],
  [/bread|pan/, "pan"],
  [/rice|arroz/, "arroz"],
  [/yerba|mate/, "yerba"],
];

/**
 * Normalize a raw model caption / OCR snippet into a short search query.
 * @param {string} raw
 * @returns {string}
 */
export function captionToQuery(raw) {
  const original = String(raw || "").trim();
  // VLMs often wrap the answer: `... es **Golosinas** de **frutilla**.`
  const bolds = [...original.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1].trim()).filter(Boolean);
  let text = bolds.length ? bolds.join(" ") : original;
  text = text
    .replace(/["'`*_#\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // Strip common VLM lead-ins: "El producto … es caramelos de goma"
    .replace(
      /^(el\s+)?producto(\s+de\s+supermercado)?(\s+en\s+la\s+imagen)?(\s+es)?\s+/i,
      "",
    )
    .replace(/^en\s+la\s+imagen(\s+es)?\s+/i, "");
  const afterEs = text.match(/\bes\s*:\s*(.+)$/i);
  const afterColon = !afterEs && text.includes(":")
    ? text.split(/:\s*/).slice(1).join(" ").trim()
    : "";
  if (afterEs?.[1] && afterEs[1].split(/\s+/).length <= 10) {
    text = afterEs[1];
  } else if (afterColon && afterColon.split(/\s+/).length <= 10) {
    text = afterColon;
  } else {
    // Keep only the first sentence — captions often trail into descriptions.
    text = text.split(/[.;!?]/)[0] || text;
  }
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  // Drop leading filler but keep meaningful tokens (brand/product/size).
  const kept = [];
  for (const w of words) {
    if (kept.length === 0 && FILLER.has(w)) continue;
    kept.push(w);
    if (kept.length >= 8) break;
  }
  // Trim trailing filler.
  while (kept.length && FILLER.has(kept[kept.length - 1])) kept.pop();
  return kept.join(" ").trim();
}

/**
 * True when the model echoed the instruction prompt instead of describing the image.
 * @param {string} caption
 */
export function isPromptEcho(caption) {
  const c = normalizeKey(caption)
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  if (!c) return false;
  return (
    c.includes("mira el envase") ||
    c.includes("identifica el producto") ||
    c.includes("prioriza el logo") ||
    c.includes("prioriza marca") ||
    c.includes("responde solo") ||
    c.includes("no inventes marcas") ||
    c.includes("no copies estas instrucciones") ||
    c.includes("sin frase completa") ||
    // Full instruction dump (not a normal "el producto … es X" answer).
    (c.includes("supermercado") && c.includes("envase") && c.includes("prioriz") && c.length > 60)
  );
}

/**
 * Map Google Vision labels to a short Spanish grocery query (produce, etc.).
 * @param {Array<{ description?: string, score?: number }|string>} labels
 * @returns {string}
 */
export function labelsToQuery(labels) {
  const list = (Array.isArray(labels) ? labels : [])
    .map((l) => {
      if (typeof l === "string") return { description: l, score: 1 };
      return {
        description: String(l?.description || "").trim(),
        score: Number(l?.score) || 0,
      };
    })
    .filter((l) => l.description.length >= 3 && l.score >= 0.55)
    .sort((a, b) => b.score - a.score);

  const joined = list.map((l) => normalizeKey(l.description)).join(" | ");
  // Color often arrives as a separate label ("Apple" + "Red") for produce.
  const hasRed = /\bred\b/.test(joined);
  const hasGreen = /\bgreen\b/.test(joined);

  for (const item of list) {
    const d = normalizeKey(item.description);
    for (const [re, es] of LABEL_ES) {
      if (!re.test(d)) continue;
      if (es === "manzana" && hasGreen) return "manzana verde";
      if (es === "manzana" && hasRed) return "manzana roja";
      return es;
    }
  }
  // Last resort: first concrete food-ish label, lowercased (often English).
  const skip = /food|fruit|produce|plant|natural foods|local food|still life|red|green|yellow|fresh/;
  for (const item of list) {
    const d = normalizeKey(item.description);
    if (!d || skip.test(d)) continue;
    if (d.split(" ").length <= 3) return d;
  }
  return "";
}

/**
 * Loose compare key: lowercase, collapse punctuation/spaces.
 * @param {string} s
 * @returns {string}
 */
function normalizeKey(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cap / legal / packaging OCR noise that crowds out the product name. */
const OCR_NOISE =
  /\b(adjustable|grinder|doble molienda|peso neto|net wt|net weight|cont\.?\s*neto|ingredients?|ingredientes?|nutrition|hecho en|made in|www|http|com py|recycl|mantener|conservar|lote|vencim|expir|solo\s*\d+\s*ingredientes?|apto\s*para|origen\s*vegetal|veganos?|vegan|sin\s*gluten|gluten\s*free|casa\s*rica|casarica|superseis|\bstock\b|aret[eé]|salemma|biggie|fortis|los\s*jardines|san\s*cayetano|supermas)\b/i;

/** Grocery words that signal a useful product line. */
const OCR_PRODUCT =
  /\b(sal|yerba|leche|aceite|arroz|azucar|azúcar|fideo|jabon|jabón|detergente|molinillo|rosa|himalaya|yogur|yogurt|queso|agua|gaseosa|mayonesa|ketchup|cafe|café|harina|pan|huevo|tomate|papa|cebolla|ajo|barra|berries|berry|protein|proteina|proteína|proteica|proteico|cacao|cranberr|mani|maní|chocolate|coco|caramelo|goma|gominola|gominolas|golosina|golosinas|chuche|fresas?|frutilla)\b/i;

/**
 * Rank an OCR line: product/size high, packaging boilerplate low.
 * @param {string} line
 * @returns {number}
 */
export function scoreOcrLine(line) {
  const n = normalizeKey(line);
  if (!n || n.length < 2) return -2;
  if (OCR_NOISE.test(n)) {
    // Still salvage package size from legal/cap lines ("PESO NETO … 110g").
    if (/\b\d+([.,]\d+)?\s*(g|gr|gramos|kg|ml|l|lt|litro|litros)\b/.test(n)) {
      return 2;
    }
    return -5;
  }
  let score = 0;
  if (OCR_PRODUCT.test(n)) score += 4;
  // Nutrition badges like "15g PROTEÍNAS" are weaker than product+flavor lines.
  if (/^\d+([.,]\d+)?\s*g\s*proteinas?\b/.test(n) || /^\d+\s*proteinas?\b/.test(n)) {
    score -= 2;
  } else if (
    /\b(cont|peso|neto|net)\b/.test(n) &&
    /\b\d+([.,]\d+)?\s*(g|gr|gramos|kg|ml|l|lt)\b/.test(n)
  ) {
    score += 4;
  } else if (/\b\d+([.,]\d+)?\s*(g|gr|gramos|kg|ml|l|lt|litro|litros|oz|un|und)\b/.test(n)) {
    score += 3;
  }
  // Flavor / product-line cues
  if (/\b(sabor|berries|berry|frutilla|chocolate|coco|mani|maní|vainilla)\b/.test(n)) {
    score += 3;
  }
  // Short brand-like tokens (Carmencita, Natura, Vivo) beat empty noise.
  if (/^[a-záéíóúñ]{3,12}$/i.test(n)) score += 5;
  // Prefer medium label lines over tiny fragments / giant paragraphs.
  if (n.length >= 6 && n.length <= 48) score += 1;
  if (n.length > 80) score -= 2;
  return score;
}

/**
 * Pick the most product-relevant OCR lines (skip cap boilerplate).
 * @param {string} ocrText
 * @param {number} [limit=5]
 * @returns {string[]}
 */
export function selectOcrProductLines(ocrText, limit = 5) {
  const lines = String(ocrText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];

  const ranked = lines
    .map((line, idx) => ({ line, idx, score: scoreOcrLine(line) }))
    .filter((r) => r.score >= 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx);

  const cleanLine = (line) => {
    const n = normalizeKey(line);
    // From noisy legal / watermark lines, keep only the package size.
    if (OCR_NOISE.test(n)) {
      const m = n.match(/\b(\d+([.,]\d+)?\s*(g|gr|gramos|kg|ml|l|lt|litros?))\b/);
      return m ? m[1].replace(/\s+/g, "") : "";
    }
    // Strip leading "sabor" so "SABOR BERRIES" → "berries"
    return line.replace(/^\s*sabor\s+/i, "").trim();
  };

  if (ranked.length) {
    return ranked
      .slice(0, limit)
      .map((r) => cleanLine(r.line))
      .filter(Boolean);
  }
  // Fallback: skip the first line (often cap text) and take the next few.
  return lines.slice(1, 1 + limit);
}

/**
 * Merge Google Vision logo names + OCR text into a short search query.
 * Logos are high-signal for brand; OCR usually carries product + size.
 * @param {{ logos?: string[], ocrText?: string }} signals
 * @returns {string}
 */
/**
 * Ensure detected logo brands appear in the search query (prefix).
 * @param {string} query
 * @param {string[]} logos
 */
export function ensureBrandInQuery(query, logos = []) {
  let q = String(query || "").trim();
  // Drop trailing junk like "40g 1" from "40g | 1.4oz"
  q = q.replace(/\s+\d{1,2}$/u, "").trim();
  for (const logo of logos || []) {
    const brand = String(logo || "").trim();
    if (brand.length < 2) continue;
    const bk = normalizeKey(brand);
    if (bk.length < 2) continue;
    if (!normalizeKey(q).includes(bk)) {
      q = captionToQuery(`${brand} ${q}`);
    }
  }
  return q;
}

export function mergeVisionSignals({ logos = [], ocrText = "" } = {}) {
  const logoNames = [...new Set(
    (logos || [])
      .map((l) => String(l || "").trim())
      .filter((l) => l.length >= 2),
  )].slice(0, 2);

  // If logo detection missed, recover a short brand from the first OCR line.
  const firstOcr = String(ocrText || "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) || "";
  if (
    !logoNames.length &&
    /^[a-záéíóúñ]{3,16}$/i.test(firstOcr) &&
    !OCR_NOISE.test(firstOcr)
  ) {
    logoNames.push(firstOcr);
  }

  const usefulLines = selectOcrProductLines(ocrText, 5);
  const fromOcr = captionToQuery(usefulLines.join(" "));

  if (logoNames.length) {
    const brand = logoNames[0];
    const brandKey = normalizeKey(brand);
    let q = fromOcr;
    if (q) {
      // Prefer brand-first even when OCR already mentions the brand mid-string.
      if (brandKey && normalizeKey(q).includes(brandKey)) {
        q = q.replace(new RegExp(`\\b${brandKey}\\b`, "ig"), " ").replace(/\s+/g, " ").trim();
      }
      q = captionToQuery(`${brand} ${q}`);
    } else {
      q = captionToQuery(logoNames.join(" "));
    }
    return ensureBrandInQuery(q, logoNames);
  }
  return ensureBrandInQuery(fromOcr, logoNames);
}

/**
 * Parse a Vision annotate response into logos + full OCR text + labels.
 * @param {any} data
 * @returns {{ logos: string[], ocrText: string, labels: Array<{ description: string, score: number }>, error?: string }}
 */
export function parseGoogleVisionResponse(data) {
  const resp = data?.responses?.[0];
  if (!resp) return { logos: [], ocrText: "", labels: [], error: "empty" };
  if (resp.error?.message) {
    return {
      logos: [],
      ocrText: "",
      labels: [],
      error: String(resp.error.message).slice(0, 120),
    };
  }

  // Keep weaker logo hits — short brands like Vivo often score ~0.3–0.4.
  const logos = (resp.logoAnnotations || [])
    .filter((a) => !a.score || a.score >= 0.25)
    .map((a) => String(a.description || "").trim())
    .filter(Boolean);

  // textAnnotations[0] is the full block; fall back to joining words.
  const texts = resp.textAnnotations || [];
  const ocrText = texts.length
    ? String(texts[0].description || "")
    : String(resp.fullTextAnnotation?.text || "");

  const labels = (resp.labelAnnotations || [])
    .map((a) => ({
      description: String(a.description || "").trim(),
      score: Number(a.score) || 0,
    }))
    .filter((a) => a.description);

  return { logos, ocrText, labels };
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
 * Call Google Cloud Vision (logo + OCR + labels) when a key is set.
 * Labels cover unlabeled produce (apples, tomatoes, …) when OCR is empty.
 * @param {string} apiKey
 * @param {ArrayBuffer} buffer
 * @returns {Promise<{ ok: boolean, query?: string, caption?: string, logos?: string[], error?: string }>}
 */
export async function identifyWithGoogleVision(apiKey, buffer) {
  const key = String(apiKey || "").trim();
  if (!key) return { ok: false, error: "no_key" };
  if (!buffer || buffer.byteLength === 0) return { ok: false, error: "Imagen vacía." };

  let data;
  try {
    const res = await fetch(`${GOOGLE_VISION_URL}?key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requests: [
          {
            image: { content: arrayBufferToBase64(buffer) },
            features: [
              { type: "LOGO_DETECTION", maxResults: 5 },
              { type: "TEXT_DETECTION", maxResults: 1 },
              { type: "LABEL_DETECTION", maxResults: 12 },
            ],
          },
        ],
      }),
    });
    data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data?.error?.message || `HTTP ${res.status}`;
      return { ok: false, error: String(msg).slice(0, 120) };
    }
  } catch (e) {
    return { ok: false, error: String(e?.message || e).slice(0, 100) };
  }

  const parsed = parseGoogleVisionResponse(data);
  if (parsed.error && parsed.error !== "empty") {
    return { ok: false, error: parsed.error };
  }

  const textQuery = ensureBrandInQuery(
    mergeVisionSignals({
      logos: parsed.logos,
      ocrText: parsed.ocrText,
    }),
    parsed.logos,
  );
  const labelQuery = labelsToQuery(parsed.labels);
  const query = textQuery.length >= 2 ? textQuery : labelQuery;
  if (query.length < 2) {
    return {
      ok: false,
      logos: parsed.logos,
      ocrText: parsed.ocrText,
      labels: parsed.labels,
      textQuery,
      labelQuery,
      caption: parsed.ocrText.slice(0, 200),
      error: "weak_signal",
    };
  }

  const caption = [
    parsed.logos.join(", "),
    parsed.ocrText.split(/\r?\n/)[0] || "",
    parsed.labels[0]?.description || "",
  ]
    .filter(Boolean)
    .join(" | ")
    .slice(0, 240);

  return {
    ok: true,
    query,
    caption,
    logos: parsed.logos,
    ocrText: parsed.ocrText,
    labels: parsed.labels,
    textQuery,
    labelQuery,
    /** Packaging text beats scene labels for brand/size accuracy. */
    signal: textQuery.length >= 2 ? "text" : "labels",
  };
}

/**
 * True when a Google logo+OCR query looks too noisy to trust over a VLM.
 * @param {string} query
 */
/**
 * True when a detected logo brand is missing from the assembled query.
 * @param {string} query
 * @param {string[]} [logos]
 */
export function queryMissingLogoBrand(query, logos = []) {
  const q = normalizeKey(query);
  if (!q) return Boolean(logos?.length);
  for (const logo of logos || []) {
    const bk = normalizeKey(logo);
    if (bk.length >= 3 && !q.includes(bk)) return true;
  }
  return false;
}

export function isWeakPackagingQuery(query) {
  const q = normalizeKey(query)
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
  if (!q || q.length < 3) return true;
  // Classic OCR mangling / junk
  if (/\b(jingle|resivas|find|justable|grinder)\b/.test(q)) return true;
  // Diet/legal stamp leading or mixed into the query (OCR often jumbles order).
  if (/^(sin gluten|gluten|peso neto|net wt|cont neto)\b/.test(q)) return true;
  if (/\bgluten\b/.test(q)) return true;
  const hasDiet = /\b(sin gluten|gluten free|sin azucar)\b/.test(q);
  const hasProduct =
    /\b(goma|gominola|gominolas|caramelo|golosina|golosinas|chuche|leche|yerba|aceite|arroz|sal|barra|yogur|yogurt|jugo|agua|gallet|chocolate|queso|fideo|detergente|jabon|manzana|tomate|papa|cebolla|protein|molinillo|fresas?|frutilla|cafe|harina)\b/.test(
      q,
    );
  if (hasDiet && !hasProduct) return true;
  // Spanish function words are short but not OCR garbage.
  const stop = new Set(["de", "la", "el", "los", "las", "del", "en", "un", "una", "y", "o", "a", "al", "es", "con", "por"]);
  const toks = q.split(/\s+/).filter(Boolean);
  const content = toks.filter((t) => !stop.has(t) && t.length > 2);
  if (toks.length >= 4 && content.length < 2) return true;
  return false;
}

/**
 * Build an optional hint block for the VLM from Google Vision scraps.
 * @param {{ logos?: string[], ocrText?: string, labelQuery?: string }} [hints]
 */
export function buildNvidiaVisionPrompt(hints = {}) {
  const parts = [VISION_PROMPT];
  const logos = (hints.logos || []).map((l) => String(l || "").trim()).filter(Boolean);
  if (logos.length) parts.push(`Logos detectados: ${logos.slice(0, 3).join(", ")}.`);
  const ocr = String(hints.ocrText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8)
    .join(" | ");
  if (ocr) parts.push(`Texto OCR (puede tener ruido de tapa/legal): ${ocr.slice(0, 280)}.`);
  const labelQ = String(hints.labelQuery || "").trim();
  if (labelQ) parts.push(`Pista de labels: ${labelQ}.`);
  return parts.join(" ");
}

/**
 * NVIDIA VLM (Llama 3.2 Vision) — caption → short query.
 * @param {{ NVIDIA_API_KEY?: string, NVIDIA_VISION_MODEL?: string }} env
 * @param {ArrayBuffer} buffer
 * @param {{ logos?: string[], ocrText?: string, labelQuery?: string }} [hints]
 */
export async function identifyWithNvidiaVision(env, buffer, hints = {}) {
  if (!nvidiaConfigured(env)) return { ok: false, error: "NVIDIA_API_KEY unset" };

  const prompt = buildNvidiaVisionPrompt(hints);
  const result = await nvidiaVisionChat(env, buffer, prompt, { max_tokens: 48, temperature: 0 });
  if (!result.ok) {
    return { ok: false, error: result.error || "nvidia_vision_failed" };
  }

  const caption = String(result.text || "").trim();
  if (isPromptEcho(caption)) {
    return {
      ok: false,
      caption,
      error: `nvidia_prompt_echo:${caption.slice(0, 100)}`,
    };
  }
  let query = captionToQuery(caption)
    .replace(/\bde la marca\b/gi, " ")
    .replace(/\bcorle\b/gi, "corte ingles")
    .replace(/\s+/g, " ")
    .trim();
  if (query.length < 2 || isPromptEcho(query)) {
    return {
      ok: false,
      caption,
      error: `nvidia_weak_caption:${caption.slice(0, 100)}`,
    };
  }
  return { ok: true, query, caption, model: result.model };
}

/**
 * Workers AI (LLaVA) fallback — caption → short query.
 * @param {{ AI?: any }} env
 * @param {ArrayBuffer} buffer
 * @returns {Promise<{ ok: boolean, query?: string, caption?: string, error?: string }>}
 */
async function identifyWithWorkersAi(env, buffer) {
  if (!env?.AI?.run) return { ok: false, error: "Reconocimiento de imagen no disponible." };

  let result;
  try {
    result = await env.AI.run(VISION_MODEL, {
      image: [...new Uint8Array(buffer)],
      prompt: VISION_PROMPT,
      max_tokens: 64,
    });
  } catch (e) {
    return { ok: false, error: `No se pudo analizar la imagen: ${String(e?.message || e).slice(0, 100)}` };
  }

  const caption = String(result?.description || result?.response || "").trim();
  if (isPromptEcho(caption)) {
    return {
      ok: false,
      caption,
      error: "No pudimos identificar el producto. Probá con una foto más clara del envase.",
    };
  }
  const query = captionToQuery(caption);
  if (query.length < 2 || isPromptEcho(query)) {
    return {
      ok: false,
      caption,
      error: "No pudimos identificar el producto. Probá con una foto más clara del envase.",
    };
  }
  return { ok: true, query, caption };
}

/**
 * Classify a Google Vision failure for API clients (no secrets).
 * @param {string} raw
 * @returns {{ vision_status: string, vision_error: string }}
 */
export function classifyVisionError(raw) {
  const msg = String(raw || "unknown").replace(/key=[^&\s]+/gi, "key=REDACTED").slice(0, 160);
  const lower = msg.toLowerCase();
  let vision_status = "google_error";
  if (!raw || raw === "no_key") vision_status = "no_key";
  else if (raw === "weak_signal" || raw === "empty") vision_status = "weak_signal";
  else if (lower.includes("billing")) vision_status = "billing_required";
  else if (lower.includes("has not been used") || lower.includes("is disabled") || lower.includes("not enabled")) {
    vision_status = "api_disabled";
  } else if (lower.includes("api key not valid") || lower.includes("api_key_invalid") || lower.includes("invalid api key")) {
    vision_status = "invalid_key";
  } else if (
    lower.includes("referer") ||
    lower.includes("referrer") ||
    lower.includes("blocked") ||
    lower.includes("requests from this") ||
    lower.includes("permission")
  ) {
    vision_status = "key_restricted";
  } else if (lower.includes("quota") || lower.includes("rate")) {
    vision_status = "quota_exceeded";
  }
  return { vision_status, vision_error: msg };
}

/**
 * Fetch a remote product image (https only) for vision matching.
 * @param {string} imageUrl
 * @returns {Promise<ArrayBuffer|null>}
 */
export async function fetchImageBuffer(imageUrl) {
  try {
    const u = new URL(String(imageUrl || ""));
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    try {
      const res = await fetch(u.toString(), {
        method: "GET",
        redirect: "follow",
        signal: ctrl.signal,
        headers: {
          Accept: "image/*,*/*;q=0.8",
          "User-Agent": "CanastaPY/0.1 (+https://canastapy.com; price-compare)",
        },
      });
      if (!res.ok) return null;
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength < 200 || buf.byteLength > 6 * 1024 * 1024) return null;
      return buf;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

/**
 * Identify product from a store thumbnail URL (Google Vision / Workers AI).
 * @param {{ AI?: any, GOOGLE_VISION_API_KEY?: string }} env
 * @param {string} imageUrl
 */
export async function identifyProductFromImageUrl(env, imageUrl) {
  const buf = await fetchImageBuffer(imageUrl);
  if (!buf) return { ok: false, error: "image_fetch_failed" };
  return identifyProductFromImage(env, buf);
}

/**
 * Significant tokens from a vision query / OCR caption for image↔image overlap.
 * @param {string} text
 * @returns {string[]}
 */
export function visionTokens(text) {
  const stop = new Set([
    ...FILLER,
    "ml", "cc", "gr", "g", "kg", "lt", "l", "un", "und", "pack", "x",
  ]);
  return captionToQuery(text)
    .split(/\s+/)
    .map((t) => t.toLowerCase().replace(/[^a-z0-9áéíóúñ]/gi, ""))
    .filter(
      (t) =>
        t.length >= 3 &&
        !stop.has(t) &&
        !/^\d+$/.test(t) &&
        // glued sizes ("2kg", "190ml", "1lt") are not product words
        !/^\d+[a-z]+$/i.test(t),
    );
}

/**
 * Reject garbage Vision/OCR names like "hc 13 190 ml" or "tomate 2kg" that
 * would replace a good store title the user already picked.
 * @param {string} resolved
 * @param {string} originalTitle
 */
export function resolvedNameTrusted(resolved, originalTitle) {
  const r = String(resolved || "").trim();
  const o = String(originalTitle || "").trim();
  if (!r) return false;
  if (!o) return visionTokens(r).length >= 2;

  const rToks = visionTokens(r);
  if (rToks.length < 2) return false;

  // Picked explore titles are ground truth — don't let a short/generic Vision
  // rewrite (e.g. "tomate 2kg") replace "TOMATE SANTA CRUZ KG".
  const oToks = visionTokens(o);
  if (oToks.length >= 3 && rToks.length < oToks.length) {
    // resolved must keep most distinctive title tokens, not just the category
  }

  if (o.length < 18 && oToks.length < 3) return rToks.length >= 2;

  if (!oToks.length) return rToks.length >= 2;
  const oSet = new Set(oToks);
  let hits = 0;
  for (const t of rToks) {
    if (oSet.has(t)) hits += 1;
    else {
      for (const u of oSet) {
        if (u.length >= 4 && t.length >= 4 && (u.startsWith(t.slice(0, 4)) || t.startsWith(u.slice(0, 4)))) {
          hits += 0.7;
          break;
        }
      }
    }
  }
  // Require solid coverage of the *resolved* tokens AND at least 2 title hits
  // so "tomate" alone cannot bless "tomate 2kg" over "santa cruz".
  const coverage = hits / rToks.length;
  return (coverage >= 0.6 && hits >= 2) || hits >= Math.min(3, oToks.length);
}

/**
 * True when the user-picked title is already a usable search key.
 * @param {string} title
 */
export function titleSufficientForMatch(title) {
  const toks = visionTokens(title);
  return toks.length >= 3 || String(title || "").trim().length >= 22;
}

/**
 * Overlap 0..1 between two token lists.
 * @param {string[]} a
 * @param {string[]} b
 */
export function tokenOverlapScore(a, b) {
  if (!a?.length || !b?.length) return 0;
  const setB = new Set(b);
  let hits = 0;
  for (const t of a) {
    if (setB.has(t)) hits += 1;
    else {
      // fuzzy: prefix/typo light
      for (const u of setB) {
        if (u.startsWith(t.slice(0, 4)) || t.startsWith(u.slice(0, 4))) {
          hits += 0.6;
          break;
        }
      }
    }
  }
  return Math.min(1, hits / a.length);
}

/**
 * Image → search query (+ optional supermarket links) via Gemini only.
 * Cloud Vision / NVIDIA / Workers AI fallbacks are disabled.
 * @param {{ GEMINI_API_KEY?: string, GOOGLE_GEMINI_API_KEY?: string, GEMINI_MODEL?: string }} env
 * @param {ArrayBuffer} buffer
 * @returns {Promise<{
 *   ok: boolean,
 *   query?: string,
 *   caption?: string,
 *   source?: string,
 *   logos?: string[],
 *   google_links?: Array<Record<string, unknown>>,
 *   search_entry_point?: string|null,
 *   error?: string,
 *   vision_status?: string,
 *   vision_error?: string
 * }>}
 */
export async function identifyProductFromImage(env, buffer) {
  if (!buffer || buffer.byteLength === 0) return { ok: false, error: "Imagen vacía." };

  const geminiKey = String(env?.GEMINI_API_KEY || env?.GOOGLE_GEMINI_API_KEY || "").trim();
  if (!geminiKey) {
    return {
      ok: false,
      error: "GEMINI_API_KEY no configurada.",
      vision_status: "no_key",
      vision_error: "GEMINI_API_KEY unset",
    };
  }

  try {
    const { identifyWithGoogleSearch } = await import("./googleImageSearch.js");
    const googleSearch = await identifyWithGoogleSearch(env, buffer);
    if (googleSearch.ok) {
      return {
        ...googleSearch,
        source: googleSearch.source || "google_search",
        vision_status: "ok",
      };
    }
    const diag = classifyVisionError(googleSearch.error || "unknown");
    console.warn("google_search_failed", diag.vision_status, diag.vision_error);
    return {
      ok: false,
      error: googleSearch.error || "No pudimos identificar el producto con Google.",
      caption: googleSearch.caption,
      ...diag,
    };
  } catch (e) {
    const diag = classifyVisionError(String(e?.message || e));
    console.warn("google_search_failed", diag.vision_status, diag.vision_error);
    return {
      ok: false,
      error: "No pudimos identificar el producto con Google.",
      ...diag,
    };
  }
}
