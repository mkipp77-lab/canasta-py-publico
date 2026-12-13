/**
 * Feedback → learned matching rules (runtime evolution, no redeploy).
 * ★≤2: extract token conflicts (e.g. chocolatada vs crecimiento).
 * ★≥4: keep short good-pair hints for the AI prompt.
 */
import { normalizeText } from "./price.js";

const LEARN_KEY = "feedback:learned-rules";
const LEARN_TTL_SEC = 60 * 60 * 24 * 180;
const LOW = 2;
const HIGH = 4;
const MAX_CONFLICTS = 120;
const MAX_GOOD = 40;

const STOP = new Set([
  "leche",
  "ml",
  "cc",
  "gr",
  "g",
  "kg",
  "lt",
  "litro",
  "litros",
  "un",
  "und",
  "unidad",
  "unidades",
  "pack",
  "tetra",
  "uat",
  "uht",
  "de",
  "la",
  "el",
  "los",
  "las",
  "del",
  "y",
  "en",
  "con",
  "para",
  "por",
  "caja",
  "botella",
  "sachet",
  "paquete",
  "producto",
  "oferta",
  "promo",
  "lv",
  "larga",
  "vida",
]);

/**
 * @param {string} name
 * @returns {string[]}
 */
export function significantTokens(name) {
  return normalizeText(name || "")
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !STOP.has(t) && !/\d/.test(t));
}

/**
 * @param {string} sourceName
 * @param {string} rejectedName
 * @returns {Array<{ require: string, forbid: string }>}
 */
export function extractTokenConflicts(sourceName, rejectedName) {
  const src = new Set(significantTokens(sourceName));
  const rej = new Set(significantTokens(rejectedName));
  const onlySrc = [...src].filter((t) => !rej.has(t)).slice(0, 4);
  const onlyRej = [...rej].filter((t) => !src.has(t)).slice(0, 4);
  /** @type {Array<{ require: string, forbid: string }>} */
  const pairs = [];
  for (const a of onlySrc) {
    for (const b of onlyRej) {
      if (a !== b) pairs.push({ require: a, forbid: b });
    }
  }
  return pairs;
}

/**
 * If query has `require` and candidate has `forbid` without `require` → incompatible.
 * @param {string} query
 * @param {string} candidate
 * @param {Array<{ require: string, forbid: string }>} conflicts
 */
export function learnedCompatible(query, candidate, conflicts) {
  if (!conflicts?.length) return true;
  const q = normalizeText(query);
  const c = normalizeText(candidate);
  if (!q || !c) return true;
  for (const rule of conflicts) {
    const req = rule.require;
    const forb = rule.forbid;
    if (!req || !forb) continue;
    if (q.includes(req) && c.includes(forb) && !c.includes(req)) return false;
  }
  return true;
}

/**
 * @returns {{ conflicts: Array<{ require: string, forbid: string, hits: number }>, good_examples: Array<{ source: string, match: string }> }}
 */
function emptyLearn() {
  return { conflicts: [], good_examples: [] };
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 */
export async function readLearnedRules(env) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.get) return emptyLearn();
  try {
    const raw = await kv.get(LEARN_KEY, "json");
    if (!raw || typeof raw !== "object") return emptyLearn();
    return {
      conflicts: Array.isArray(raw.conflicts) ? raw.conflicts : [],
      good_examples: Array.isArray(raw.good_examples) ? raw.good_examples : [],
    };
  } catch {
    return emptyLearn();
  }
}

/**
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{ conflicts: unknown[], good_examples: unknown[] }} data
 */
async function writeLearnedRules(env, data) {
  const kv = env?.SEARCH_CACHE;
  if (!kv?.put) return;
  await kv.put(
    LEARN_KEY,
    JSON.stringify({
      updated_at: new Date().toISOString(),
      conflicts: data.conflicts,
      good_examples: data.good_examples,
    }),
    { expirationTtl: LEARN_TTL_SEC },
  );
}

function conflictKey(c) {
  return `${c.require}→${c.forbid}`;
}

/**
 * Merge one feedback entry into learned rules.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {{
 *   rating: number,
 *   product_name: string,
 *   matches?: Array<Record<string, unknown>>,
 * }} entry
 */
export async function applyFeedbackToLearnedRules(env, entry) {
  const rating = Math.round(Number(entry.rating));
  if (!Number.isFinite(rating)) return { conflicts_added: 0, goods_added: 0 };

  const learned = await readLearnedRules(env);
  const conflictMap = new Map(
    (learned.conflicts || []).map((c) => [conflictKey(c), { ...c, hits: Number(c.hits) || 1 }]),
  );
  let goods = [...(learned.good_examples || [])];
  let conflictsAdded = 0;
  let goodsAdded = 0;

  const source =
    (entry.matches || []).find((m) => m?.is_source)?.name || entry.product_name || "";
  const others = (entry.matches || []).filter((m) => m && !m.is_source && m.name);

  if (rating <= LOW) {
    for (const m of others) {
      for (const pair of extractTokenConflicts(source, String(m.name))) {
        const k = conflictKey(pair);
        const prev = conflictMap.get(k);
        if (prev) prev.hits = (prev.hits || 1) + 1;
        else {
          conflictMap.set(k, { ...pair, hits: 1 });
          conflictsAdded += 1;
        }
      }
    }
  } else if (rating >= HIGH && others.length) {
    for (const m of others.slice(0, 2)) {
      const row = {
        source: String(source).slice(0, 160),
        match: String(m.name).slice(0, 160),
      };
      const dup = goods.some(
        (g) =>
          normalizeText(g.source) === normalizeText(row.source) &&
          normalizeText(g.match) === normalizeText(row.match),
      );
      if (!dup) {
        goods.unshift(row);
        goodsAdded += 1;
      }
    }
    goods = goods.slice(0, MAX_GOOD);
  }

  const conflicts = [...conflictMap.values()]
    .sort((a, b) => (b.hits || 0) - (a.hits || 0))
    .slice(0, MAX_CONFLICTS);

  await writeLearnedRules(env, { conflicts, good_examples: goods });
  return { conflicts_added: conflictsAdded, goods_added: goodsAdded };
}

/**
 * Rebuild learned rules from full feedback history.
 * @param {{ SEARCH_CACHE?: KVNamespace }} env
 * @param {Array<Record<string, unknown>>} entries
 */
export async function rebuildLearnedRulesFromEntries(env, entries) {
  await writeLearnedRules(env, emptyLearn());
  let conflicts = 0;
  let goods = 0;
  // oldest first so recent votes weigh last (hits accumulate)
  const ordered = [...(entries || [])].reverse();
  for (const e of ordered) {
    const r = await applyFeedbackToLearnedRules(env, e);
    conflicts += r.conflicts_added;
    goods += r.goods_added;
  }
  return { conflicts, goods };
}

/**
 * Short hint block for the AI system/user prompt.
 * @param {{ conflicts?: Array<{ require: string, forbid: string }>, good_examples?: Array<{ source: string, match: string }> }} learned
 */
export function learnedPromptHints(learned) {
  const parts = [];
  const conflicts = (learned?.conflicts || []).slice(0, 12);
  if (conflicts.length) {
    parts.push(
      "Conflictos aprendidos de usuarios (si el buscado tiene A, NO elijas candidato con B sin A): " +
        conflicts.map((c) => `${c.require}≠${c.forbid}`).join("; ") +
        ".",
    );
  }
  const goods = (learned?.good_examples || []).slice(0, 6);
  if (goods.length) {
    parts.push(
      "Pares buenos confirmados: " +
        goods.map((g) => `"${g.source}" ≈ "${g.match}"`).join(" | ") +
        ".",
    );
  }
  return parts.length ? "\n" + parts.join("\n") : "";
}
