import {
  filterOffers,
  pickBestOffer,
  matchScore,
  sizesCompatible,
  typeCompatible,
  brandCompatible,
  tokensCompatible,
} from "./price.js";
import {
  learnedCompatible,
  learnedPromptHints,
  readLearnedRules,
} from "./matchLearn.js";
import { nvidiaChat, nvidiaConfigured } from "./nvidiaAi.js";

const CF_MODEL = "@cf/meta/llama-3.1-8b-instruct-fp8";

/**
 * @param {unknown} raw
 * @returns {string}
 */
function aiText(raw) {
  if (raw == null) return "";
  if (typeof raw === "string") return raw;
  if (typeof raw === "object") {
    if (typeof raw.response === "string") return raw.response;
    if (typeof raw.result === "string") return raw.result;
    if (typeof raw.output_text === "string") return raw.output_text;
  }
  return String(raw);
}

/**
 * Chat completion: NVIDIA NIM first (if keyed), else Workers AI.
 * @param {{ AI?: { run: Function }, NVIDIA_API_KEY?: string, NVIDIA_MODEL?: string }} env
 * @param {Array<{ role: string, content: string }>} messages
 * @param {{ max_tokens?: number, temperature?: number }} [opts]
 * @returns {Promise<{ text: string, provider: "nvidia"|"workers_ai" }|null>}
 */
async function chatCompletion(env, messages, opts = {}) {
  if (nvidiaConfigured(env)) {
    const n = await nvidiaChat(env, messages, opts);
    if (n.ok) return { text: n.text, provider: "nvidia" };
    console.warn("nvidia_chat_failed", n.error);
  }
  if (!env?.AI?.run) return null;
  try {
    const result = await env.AI.run(CF_MODEL, {
      messages,
      max_tokens: opts.max_tokens ?? 64,
      temperature: opts.temperature ?? 0,
    });
    const text = aiText(result).trim();
    if (!text) return null;
    return { text, provider: "workers_ai" };
  } catch (e) {
    console.warn("workers_ai_failed", e?.message || e);
    return null;
  }
}

/**
 * @param {string} text
 * @returns {number|null}
 */
export function parseAiPickId(text) {
  const s = String(text || "");
  const jsonM = s.match(/\{[\s\S]*?\}/);
  if (jsonM) {
    try {
      const obj = JSON.parse(jsonM[0]);
      if (obj.id === null || obj.id === "null") return null;
      if (obj.ok === false) return null;
      const n = Number(obj.id);
      if (Number.isInteger(n) && n >= 0) return n;
    } catch {
      /* fall through */
    }
  }
  const idM = s.match(/"id"\s*:\s*(\d+|null)/i);
  if (idM) {
    if (idM[1].toLowerCase() === "null") return null;
    return Number(idM[1]);
  }
  return null;
}

/**
 * Soft prefilter for AI: size + brand + tokens + learned conflicts.
 * @param {string} query
 * @param {{ name: string, price_gs: number }[]} offers
 * @param {string[]|null|undefined} brandAliases
 * @param {string[]|null|undefined} requiredTokens
 * @param {Array<{ require: string, forbid: string }>|null|undefined} [learnedConflicts]
 */
export function softFilterOffers(query, offers, brandAliases, requiredTokens, learnedConflicts) {
  if (!Array.isArray(offers)) return [];
  return offers
    .filter(
      (o) =>
        o &&
        o.name &&
        sizesCompatible(query, o.name) &&
        typeCompatible(query, o.name) &&
        brandCompatible(o.name, brandAliases) &&
        tokensCompatible(o.name, requiredTokens) &&
        learnedCompatible(query, o.name, learnedConflicts || []),
    )
    .sort((a, b) => matchScore(query, b.name) - matchScore(query, a.name) || a.price_gs - b.price_gs)
    .slice(0, 18);
}

/**
 * Hard safety gate after AI pick (category confusions, etc.).
 * @param {string} query
 * @param {{ name: string }} offer
 * @param {{ brandAliases?: string[]|null, requiredTokens?: string[]|null, learnedConflicts?: Array<{ require: string, forbid: string }>|null }} opts
 */
export function passesHardGate(query, offer, opts = {}) {
  if (!offer?.name) return false;
  return (
    sizesCompatible(query, offer.name) &&
    typeCompatible(query, offer.name) &&
    brandCompatible(offer.name, opts.brandAliases) &&
    tokensCompatible(offer.name, opts.requiredTokens) &&
    learnedCompatible(query, offer.name, opts.learnedConflicts || [])
  );
}

/**
 * Ask AI to pick the best matching offer index (or null).
 * Prefers NVIDIA NIM when NVIDIA_API_KEY is set; else Workers AI.
 * @param {{ AI?: { run: Function }, NVIDIA_API_KEY?: string, NVIDIA_MODEL?: string }} env
 * @param {string} query
 * @param {Array<{ name: string, price_gs: number }>} candidates
 * @param {{ brandAliases?: string[]|null, requiredTokens?: string[]|null, anchorName?: string|null, strictSameProduct?: boolean, learnedHint?: string }} opts
 * @returns {Promise<{ id: number|null, provider: string }|"unavailable">}
 */
export async function askAiPickId(env, query, candidates, opts = {}) {
  if (!candidates.length) return "unavailable";
  if (!nvidiaConfigured(env) && !env?.AI?.run) return "unavailable";

  const list = candidates
    .map((c, i) => `${i}. ${c.name} — Gs. ${c.price_gs}`)
    .join("\n");
  const brandHint = opts.brandAliases?.length
    ? `\nMarca OBLIGATORIA: ${opts.brandAliases.join(" / ")}. Si el candidato es de OTRA marca → id null.`
    : "";
  const tokenHint = opts.requiredTokens?.length
    ? `\nDebe relacionarse con: ${opts.requiredTokens.join(", ")}.`
    : "";
  const anchorHint = opts.anchorName
    ? `\nPRODUCTO ELEGIDO POR EL USUARIO (referencia): "${opts.anchorName}". ` +
      "Solo aceptá el MISMO producto: misma marca, mismo tamaño/envase y misma línea/variante. " +
      "Otra marca = null. Otra variante (ej. Total vs Bicarbonato, Light vs común) = null. " +
      "Si no hay equivalente claro, id null."
    : "";
  const strictHint = opts.strictSameProduct
    ? "\nMODO ESTRICTO: preferí {" + '"id": null' + "} antes que arriesgar otra marca o producto parecido."
    : "";
  const learnedHint = opts.learnedHint || "";

  const messages = [
    {
      role: "system",
      content:
        "Sos el motor de matching de CanastaPY (Paraguay). " +
        "Tu trabajo es decidir si un candidato es EXACTAMENTE el mismo producto, no el más barato ni uno 'parecido'. " +
        'Respondé SOLO JSON: {"id": <numero>} o {"id": null}. ' +
        "id = índice de la lista (desde 0). " +
        "Criterios en orden: 1) MISMA MARCA (imprescindible) 2) mismo tamaño/envase 3) misma línea/variante " +
        "(ej. Colgate Total ≠ Bicarbonato; Oreo clásica ≠ Golden; Coca-Cola ≠ Niko/Pepsi; chocolatada ≠ crecimiento; " +
        "yogur frutos rojos ≠ vainilla; Los Colonos ≠ Lactolanda). " +
        "Rechazá siempre: otra marca, otra categoría, multipacks/cajas, genéricos vs premium. " +
        "Si ninguno es equivalente fiable, id null. Preferí null antes que un match dudoso." +
        learnedHint,
    },
    {
      role: "user",
      content: `Producto buscado: ${query}.${brandHint}${tokenHint}${anchorHint}${strictHint}\n\nCandidatos:\n${list}`,
    },
  ];

  const out = await chatCompletion(env, messages, { max_tokens: 64, temperature: 0 });
  if (!out) return "unavailable";
  return { id: parseAiPickId(out.text), provider: out.provider };
}

/**
 * AI-first matching. Rules only soft-prefilter and hard-gate.
 * When AI is available, a null/failed pick does NOT fall back to "cheapest wins".
 *
 * @param {{ AI?: { run: Function }, SEARCH_CACHE?: KVNamespace, NVIDIA_API_KEY?: string, NVIDIA_MODEL?: string }} env
 * @param {string} query
 * @param {Array<{ name: string, price_gs: number, external_id?: string }>} offers
 * @param {number} [minScore=0.5]
 * @param {{ brandAliases?: string[]|null, requiredTokens?: string[]|null, anchorName?: string|null, strictSameProduct?: boolean }} [opts]
 */
export async function pickBestOfferHybrid(env, query, offers, minScore = 0.5, opts = {}) {
  const brandAliases = opts.brandAliases;
  const requiredTokens = opts.requiredTokens;
  const strict = Boolean(opts.strictSameProduct || opts.anchorName);

  let learned = { conflicts: [], good_examples: [] };
  try {
    learned = await readLearnedRules(env);
  } catch {
    /* ignore */
  }
  const learnedConflicts = learned.conflicts || [];
  const learnedHint = learnedPromptHints(learned);
  const gateOpts = { ...opts, learnedConflicts };

  const candidates = softFilterOffers(
    query,
    offers,
    brandAliases,
    requiredTokens,
    learnedConflicts,
  );
  if (!candidates.length) return null;

  const aiAvailable = nvidiaConfigured(env) || Boolean(env?.AI?.run);
  if (aiAvailable) {
    try {
      const pick = await askAiPickId(env, query, candidates, {
        ...opts,
        learnedHint,
      });
      if (pick === "unavailable") {
        /* fall through to rules */
      } else if (pick.id == null) {
        // AI declined every candidate — fall through to rules. Returning null
        // here dropped valid produce (e.g. San Cayetano TOMATE PERITA for
        // canasta "tomate 1 kg") whenever the model was unsure.
      } else if (candidates[pick.id]) {
        const chosen = candidates[pick.id];
        if (!passesHardGate(query, chosen, gateOpts)) return null;
        if (brandAliases?.length && !brandCompatible(chosen.name, brandAliases)) return null;
        if (opts.anchorName) {
          const overlap = matchScore(opts.anchorName, chosen.name);
          const minOverlap = strict ? 0.55 : 0.4;
          if (overlap < minOverlap) return null;
        }
        return {
          ...chosen,
          match_score: 0.95,
          match_via: pick.provider === "nvidia" ? "ai_nvidia" : "ai",
        };
      }
    } catch {
      /* AI error → rules fallback below */
    }
  }

  // Strict same-product: without AI, prefer brand-gated rules. Produce /
  // variety titles (tomate Santa Cruz) often have no brand — still allow a
  // clear high-overlap winner so compare doesn't collapse to the source only.
  if (strict) {
    const filtered = filterOffers(query, candidates, brandAliases, requiredTokens).filter((o) =>
      learnedCompatible(query, o.name, learnedConflicts),
    );
    if (!filtered.length) return null;
    const minOverlap = brandAliases?.length ? 0.55 : 0.62;
    if (!brandAliases?.length) {
      if (filtered.length === 1) {
        const only = filtered[0];
        if (opts.anchorName && matchScore(opts.anchorName, only.name) < minOverlap) return null;
        return { ...only, match_score: 0.8, match_via: "rules_strict_single" };
      }
      const best = pickBestOffer(query, filtered, Math.max(minScore, 0.62), null, requiredTokens);
      if (!best) return null;
      if (opts.anchorName && matchScore(opts.anchorName, best.name) < minOverlap) return null;
      return { ...best, match_via: best.match_via || "rules_strict" };
    }
    if (filtered.length === 1) {
      const only = filtered[0];
      if (opts.anchorName && matchScore(opts.anchorName, only.name) < 0.55) return null;
      return { ...only, match_score: 0.85, match_via: "rules_strict_single" };
    }
    const best = pickBestOffer(query, filtered, Math.max(minScore, 0.55), brandAliases, requiredTokens);
    if (!best) return null;
    if (opts.anchorName && matchScore(opts.anchorName, best.name) < 0.55) return null;
    return { ...best, match_via: best.match_via || "rules_strict" };
  }

  const filtered = filterOffers(query, candidates, brandAliases, requiredTokens).filter((o) =>
    learnedCompatible(query, o.name, learnedConflicts),
  );
  if (!filtered.length) return null;
  if (filtered.length === 1) {
    return { ...filtered[0], match_score: 1, match_via: "rules_single" };
  }
  return pickBestOffer(query, filtered, minScore, brandAliases, requiredTokens);
}
