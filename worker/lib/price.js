/** Parse Paraguayan supermarket price strings into integer guaraníes. */

import { expandBrandSpellings, fuzzyIncludes, tokenCoveredBy } from "./synonyms.js";

/**
 * @param {string} raw
 * @returns {number|null}
 */
export function parseGs(raw) {
  if (raw == null) return null;
  let s = String(raw)
    .replace(/\u20B2/g, "") // ₲
    .replace(/Gs\.?/gi, "")
    .replace(/PYG/gi, "")
    .replace(/\./g, "") // thousands separator
    .replace(/,/g, "")
    .replace(/[^\d]/g, "")
    .trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0 || n > 50_000_000) return null;
  return Math.round(n);
}

/** @param {string} s */
export function decodeEntities(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

/**
 * @param {string} text
 */
export function normalizeText(text) {
  return decodeEntities(text)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Convert amount+unit to a comparable base (grams or milliliters).
 * @param {number} amount
 * @param {string} unit
 * @returns {{ kind: 'mass'|'volume'|'count', base: number }|null}
 */
export function toBaseSize(amount, unit) {
  const u = normalizeText(unit);
  const a = Number(amount);
  if (!Number.isFinite(a) || a <= 0) return null;

  if (["kg", "kilo", "kilos", "kl"].includes(u)) return { kind: "mass", base: a * 1000 };
  if (["g", "gr", "gramo", "gramos", "gram"].includes(u)) return { kind: "mass", base: a };
  if (["l", "lt", "litro", "litros"].includes(u)) return { kind: "volume", base: a * 1000 };
  if (["ml", "cc"].includes(u)) return { kind: "volume", base: a };
  if (["rollos", "u", "un", "uni", "und", "unds", "unid", "unids", "unidades", "docena"].includes(u)) {
    const count = u === "docena" ? a * 12 : a;
    return { kind: "count", base: count };
  }
  return null;
}

/**
 * Extract explicit package sizes from a product title.
 * Avoids the bug where "5" matches inside "250".
 * @param {string} text
 * @returns {Array<{ kind: string, base: number, raw: string }>}
 */
export function extractSizes(text) {
  const raw = String(text || "");
  const n = normalizeText(text);
  /** @type {Array<{ kind: string, base: number, raw: string }>} */
  const out = [];

  // PY thousands: "2.000 ml" / "1.500 g" ⇒ 2000 ml / 1500 g (before normalize strips dots)
  const thousands = raw.matchAll(
    /(\d{1,3}(?:\.\d{3})+)\s*(kg|kilos?|kl|g|gr|gramos?|ml|cc|litros?|litro|lt|l)\b/gi,
  );
  for (const g of thousands) {
    const amount = Number(String(g[1]).replace(/\./g, ""));
    const size = toBaseSize(amount, g[2]);
    if (!size) continue;
    if (!out.some((x) => x.kind === size.kind && x.base === size.base)) {
      out.push({ ...size, raw: g[0] });
    }
  }

  const re =
    /(\d+(?:[.,]\d+)?)\s*(kg|kilos?|kl|g|gr|gramos?|ml|cc|litros?|litro|lt|l|rollos?|unidades?|unids?|unds?|uni|docena|u|un)\b/gi;
  let m;
  while ((m = re.exec(n)) !== null) {
    const amount = Number(String(m[1]).replace(",", "."));
    const size = toBaseSize(amount, m[2]);
    if (!size) continue;
    // Ignore "tipo 1" false positives: digit alone already excluded by requiring unit
    if (!out.some((x) => x.kind === size.kind && x.base === size.base)) {
      out.push({ ...size, raw: m[0] });
    }
  }
  // "1 kilo" / "5 kilos" already covered. Handle "x5kg" / "50unid" style without space:
  const glued = n.matchAll(/(\d+(?:[.,]\d+)?)(kg|kl|g|gr|ml|cc|lt|unids?|unidades?|unds?)\b/gi);
  for (const g of glued) {
    const amount = Number(String(g[1]).replace(",", "."));
    const size = toBaseSize(amount, g[2]);
    if (!size) continue;
    if (!out.some((x) => x.kind === size.kind && x.base === size.base)) {
      out.push({ ...size, raw: g[0] });
    }
  }
  // Pack counts common in PY produce: "x 3", "x3", "por 3 uni", "3 x 1"
  const massVolLookahead = String.raw`(?!\s*(?:kg|kl|g|gr|gramos?|ml|cc|l|lt|litros?)\b)`;
  const packRes = [
    new RegExp(String.raw`\bx\s*(\d{1,2})\s*(unids?|unidades?|unds?|und|uni|un)?\b${massVolLookahead}`, "gi"),
    new RegExp(String.raw`\bpor\s+(\d{1,2})\s*(unids?|unidades?|unds?|und|uni|un)\b`, "gi"),
    new RegExp(String.raw`\b(\d{1,2})\s*x\s*1\b`, "gi"),
  ];
  for (const packRe of packRes) {
    for (const g of n.matchAll(packRe)) {
      const amount = Number(g[1]);
      if (!Number.isFinite(amount) || amount <= 0) continue;
      if (!out.some((x) => x.kind === "count" && x.base === amount)) {
        out.push({ kind: "count", base: amount, raw: g[0] });
      }
    }
  }
  // Fresh produce sold "por kilo" / "x kg" / "x kl" ⇒ treat as 1 kg
  if (
    !out.some((x) => x.kind === "mass" && x.base === 1000) &&
    /\b(por\s+(kilo|kg|kl)|x\s*(kilo|kg|kl))\b/.test(n)
  ) {
    out.push({ kind: "mass", base: 1000, raw: "por kilo" });
  }
  // Trailing bare unit on produce titles: "TOMATE SANTA CRUZ KG"
  if (
    !out.some((x) => x.kind === "mass" && x.base === 1000) &&
    /\b(tomate|papa|cebolla|zanahoria|locote|pimiento|banana|naranja|limon|manzana|lechuga|ajo|mandioca|zapallo)\b/.test(
      n,
    ) &&
    /\b(kilo|kg|kl)\b/.test(n)
  ) {
    out.push({ kind: "mass", base: 1000, raw: "kg" });
  }
  return out;
}

/**
 * Query size must match a candidate size of the same kind/base.
 * If the query has an explicit size, candidates without size are rejected.
 * @param {string} query
 * @param {string} candidate
 */
export function sizesCompatible(query, candidate) {
  const qSizes = extractSizes(query);
  if (!qSizes.length) return true;
  const cSizes = extractSizes(candidate);
  if (!cSizes.length) return false;
  const exact = qSizes.some((qs) =>
    cSizes.some((cs) => cs.kind === qs.kind && Math.abs(cs.base - qs.base) < 0.5),
  );
  if (exact) return true;
  // Yogurt pots: stores often list the same pot as 190g or 190ml
  const q = normalizeText(query);
  const c = normalizeText(candidate);
  if (!/\b(yogur|yogurt|yoghurt)\b/.test(q) || !/\b(yogur|yogurt|yoghurt)\b/.test(c)) return false;
  return qSizes.some((qs) =>
    cSizes.some(
      (cs) => qs.base <= 500 && cs.base <= 500 && Math.abs(cs.base - qs.base) < 0.5,
    ),
  );
}

/**
 * Hard rejects for type mismatches (arroz parbolizado vs tipo 1, etc.).
 * @param {string} query
 * @param {string} candidate
 */
export function typeCompatible(query, candidate) {
  const q = normalizeText(query);
  const c = normalizeText(candidate);

  const bannedUnlessAsked = [
    "parbolizado",
    "parabolizado",
    "precozido",
    "precocido",
    "integral",
    "basmati",
    "sushi",
    "arborio",
    "risotto",
    "galletita",
    "tostada",
    "snack",
  ];
  for (const word of bannedUnlessAsked) {
    if (c.includes(word) && !q.includes(word)) return false;
  }

  // Prefer packaged tipo 1 when asked; reject other tipos.
  const qTipo1 = /\btipo\s*(1|i)\b/.test(q);
  const qTipo2 = /\btipo\s*(2|ii)\b/.test(q);
  const qTipo3 = /\btipo\s*(3|iii)\b/.test(q);
  if (qTipo1 && (/\btipo\s*(2|ii|3|iii)\b/.test(c) || /\btipo\s*iii\b/.test(c))) return false;
  if (qTipo1 && !/\btipo\s*(1|i)\b/.test(c)) return false;
  if (qTipo2 && /\btipo\s*(1|i|3|iii)\b/.test(c) && !/\btipo\s*(2|ii)\b/.test(c)) return false;
  if (qTipo3 && /\btipo\s*(1|i|2|ii)\b/.test(c) && !/\btipo\s*(3|iii)\b/.test(c)) return false;

  // pan lactal: reject wraps/tortillas Bimbo
  if (q.includes("pan") && q.includes("lactal")) {
    if (!c.includes("lactal") && !/\bpan\b/.test(c)) return false;
    if (/\b(rapiditas?|tortilla|wrap|hot\s*dog|hamburguesa|sandwich)\b/.test(c)) return false;
  }

  // té en saquitos ≠ yerba mate
  if (/\bte\b/.test(q) && q.includes("taragui") && !q.includes("yerba")) {
    if (c.includes("yerba") || c.includes("mate")) return false;
    if (!/\bte\b/.test(c) && !c.includes("saquito") && !c.includes("filtro")) return false;
  }

  // alcohol etílico / rectificado ≠ alcohol de quemar / combustible
  // Reject quemar unless the query explicitly asks for it (even for bare "alcohol").
  if (q.includes("alcohol") && !/\b(quemar|combustible|alcofuego|fuel)\b/.test(q)) {
    if (/\b(quemar|combustible|alcofuego|fuel)\b/.test(c)) return false;
  }

  // leche: entera vs descremada / en polvo
  if (q.includes("entera") && (c.includes("descremada") || c.includes("descrem"))) return false;
  if (q.includes("leche") && !q.includes("polvo") && c.includes("polvo")) return false;

  // deslactosada (lactose-free) ≠ descremada (skim) — hard line conflict.
  // Salemma "DESLACTOSADA 0%" is lactose-free, not skim-only (bare 0% ≠ skim).
  {
    const qLf = hasLactoseFreeAttr(q);
    const cLf = hasLactoseFreeAttr(c);
    const qSkim = hasSkimAttr(q);
    const cSkim = hasSkimAttr(c);
    if (qLf && !cLf) return false;
    if (qSkim && !qLf && cLf && !cSkim) return false;
  }
  if (q.includes("aceite") && q.includes("girasol") && c.includes("oliva")) return false;
  // aceite girasol ≠ soja / maíz / mezcla; keep Cocinero 900 ml off wrong oil types
  if (q.includes("aceite") && q.includes("girasol")) {
    if (/\b(soja|soy|maiz|maíz|mezcla|mixto)\b/.test(c) && !c.includes("girasol")) return false;
    if (/\b(mayonesa|mayo|atun|atún)\b/.test(c)) return false;
  }
  if (q.includes("aceite") && q.includes("soja")) {
    if (c.includes("girasol") && !/\bsoja\b/.test(c)) return false;
  }

  // huevos (docena): never match pasta "al huevo"; skip camperos/premium tiers
  if (/\bhuevos?\b/.test(q) && !/\bfideo/.test(q)) {
    if (/\b(fideo|fideos|spaghetti|spaghettini|pasta|mostachol|tallarin)\b/.test(c)) return false;
    if (!/\bhuevos?\b/.test(c)) return false;
    if (/\b(camperos?|codorniz|codornices|pascua|chocolate|cofler|arcor)\b/.test(c)) return false;
  }

  // extracto de tomate ≠ atún / salsa generica
  if (q.includes("extracto") && q.includes("tomate")) {
    if (!c.includes("extracto") || !c.includes("tomate")) return false;
    if (/\b(atun|atún|lomito|paté|pate)\b/.test(c)) return false;
  }

  // tomate fresco ≠ enlatados / salsas
  if (q.includes("tomate") && q.includes("fresco")) {
    if (/\b(extracto|triturado|pure|salsa|concentrado|enlatad|lata)\b/.test(c)) return false;
  }

  // Tomate fresco / a granel / por kilo / variedad: never match enlatados / salsas
  // (incl. "pelado" — TOMATE PERITA X KG ≠ TOMATE PELADO PERITA ARCOR 400GR)
  if (
    q.includes("tomate") &&
    (/\b(kilo|kg|kl|granel|bandeja|fresco)\b/.test(q) ||
      q.includes("santa cruz") ||
      q.includes("sta cruz") ||
      q.includes("santacruz") ||
      (q.includes("perita") && !/\b(pelado|lata|enlatad)\b/.test(q)))
  ) {
    if (
      /\b(extracto|triturado|pure|salsa|concentrado|enlatad|lata|molido|pulpa|pelado)\b/.test(
        c,
      )
    ) {
      return false;
    }
  }

  // Variedad Santa Cruz must appear on the candidate (incl. STA CRUZ / santacruz)
  if (
    q.includes("tomate") &&
    (q.includes("santa cruz") || q.includes("sta cruz") || q.includes("santacruz"))
  ) {
    if (!(c.includes("santa cruz") || c.includes("sta cruz") || c.includes("santacruz"))) {
      return false;
    }
  }

  // carbón / carbón vegetal (combustible) ≠ bicarbonato / soda
  if (/\bcarbon\b/.test(q) && !/\bbicarbonat/.test(q)) {
    if (/\bbicarbonat|\bsoda\b|bicarbonato/.test(c)) return false;
    // Prefer real charcoal titles when query is clearly fuel/produce charcoal
    if (/\b(vegetal|parrill|asado|brasas?)\b/.test(q) && !/\bcarbon\b/.test(c)) return false;
  }

  // sal (table salt) ≠ salsa / salame (whole-word already helps; belt-and-suspenders)
  if (/\bsal\b/.test(q) && !/\b(salsa|salame|salami|salmon|salchicha)\b/.test(q)) {
    if (/\b(salsa|salame|salami)\b/.test(c) && !/\bsal\b/.test(c)) return false;
  }

  // verduras/frutas frescas: rechazar procesados
  if (/\b(cebolla|papa|zanahoria|banana|naranja|limon|lechuga|ajo|mandioca|zapallo|locote|manzana|pimiento)\b/.test(q)) {
    const veg = q.match(/\b(cebolla|papa|zanahoria|banana|naranja|limon|lechuga|ajo|mandioca|zapallo|locote|manzana|pimiento)\b/)?.[1];
    if (veg && !tokenCoveredBy(veg, c) && !(veg === "locote" && (c.includes("pimiento") || tokenCoveredBy("pimiento", c)))) {
      return false;
    }
    // papa ≠ papaya
    if (veg === "papa" && /\bpapaya\b/.test(c)) return false;
    // cebolla fresca ≠ pan / sintetica
    if (veg === "cebolla" && /\b(pan|sintetic\w*)\b/.test(c)) return false;
    // limón fresco ≠ pie / torta / postre
    if (veg === "limon" && /\b(pie|torta|postre|mousse|cheesecake)\b/.test(c)) return false;
    // mandioca fresca ≠ pelada / congelada / precocida / hervida / marca empacada
    if (veg === "mandioca") {
      if (
        /\b(pelada|conge|congel\w*|lider|senor\s*mandioca|patron)\b/.test(c) ||
        /\b(pre\s*)?cocin\w*/.test(c) ||
        /\bhervid\w*/.test(c)
      ) {
        return false;
      }
    }
    // ajo fresco / malla: whole garlic only — reject processed / flavored / baked goods
    if (veg === "ajo") {
      if (
        /\b(pan|tempero|condimento|salsa|aceite|queso|cremo|chorizo|picana|picanha|carne|al ajo|con ajo|de ajo|escama|en polvo|deshidrat|asado|desgranad|triturado|pasta|fermentad|aderezo|cookie|galleta|alfajor|fideo|tostada|negro)\b/.test(
          c,
        )
      ) {
        return false;
      }
      if (/\b(frit[oa]s?|pre\s*frit|prefrit)\b/.test(c)) return false;
      // Canasta "ajo en malla" must be mesh packs, not single cabeza / loose
      if (/\bmalla\b/.test(q) && !/\bmalla\b/.test(c)) return false;
    }
    if (
      /\b(pure|enlatad\w*|lata|chips|frit[oa]s?|pre\s*frit|prefrit|noquis|ñoquis|deshidrat\w*|congelad\w*|conge|jugo|polvo|salsa|queso|cremo|pie|torta|postre)\b/.test(
        c,
      )
    ) {
      return false;
    }
  }

  // sardina humana ≠ alimento para gato/perro
  if (/\bsardina/.test(q)) {
    if (/\b(whiskas|gato|perro|mascota|alimento\s*p|pet\s*food|racao|racion)\b/.test(c)) return false;
  }

  // gaseosas: zero/light solo si se pidió (S/AZUCAR normaliza a "s azucar")
  if (/\b(sprite|coca cola|cocacola|fanta|pepsi)\b/.test(q) || (q.includes("gaseosa") && /\b(sprite|coca|fanta|pepsi)\b/.test(q))) {
    const zeroRe = /\b(zero|sin\s*azucar|s\s*azucar|light|diet)\b/;
    const wantsZero = zeroRe.test(q);
    if (!wantsZero && zeroRe.test(c)) return false;
    // If we ask descartable, reject retornable (precio con envase)
    if (/\bdescartable\b/.test(q) && /\bretornable\b/.test(c)) return false;
  }

  // cacao/nesquik en polvo ≠ yogurt / cereal
  if (/\bnesquik\b/.test(q) || (q.includes("cacao") && q.includes("nesquik"))) {
    if (/\b(yogur|yogurt|yoghurt|cereal|matinal)\b/.test(c)) return false;
  }

  // toallas higiénicas ≠ toallitas húmedas de bebé; nocturnas solo si se pidió
  if (q.includes("higienic")) {
    if (/\b(humeda|bebe|baby|agubaby|wet)\b/.test(c)) return false;
    if (!/\bnocturn/.test(q) && /\bnocturn/.test(c)) return false;
  }

  // carnes: no confundir cortes / especies
  if (q.includes("carnaza") && !c.includes("carnaza")) return false;
  if (q.includes("paleta")) {
    if (!c.includes("paleta")) return false;
    if (q.includes("res") && (c.includes("cerdo") || c.includes("pollo"))) return false;
  }
  if (q.includes("pechuga") && (!c.includes("pechuga") || !c.includes("pollo"))) return false;
  if (q.includes("cerdo") && !c.includes("cerdo") && !c.includes("pork")) return false;
  // costilla fresca ≠ grasa / preparada en salsa BBQ
  if (q.includes("costilla")) {
    if (!c.includes("costilla")) return false;
    if (/\b(grasa|barbacoa|bbq|adobad)\b/.test(c)) return false;
  }

  // pan felipe ≠ lactal/rapiditas
  if (q.includes("felipe")) {
    if (!c.includes("felipe") && !c.includes("felipito")) return false;
  }

  // oreo: reject golden/thins variants when asking classic chocolate
  if (q.includes("oreo") && !q.includes("golden")) {
    if (/\bgolden\b/.test(c)) return false;
  }

  // servilletas ≠ pañuelos faciales; prefer matching sheet size when query includes cm
  if (q.includes("servilleta")) {
    if (!c.includes("servilleta")) return false;
    if (/\b(panuelo|facial|tissue|hisopo)\b/.test(c)) return false;
    if (/\b25\s*x\s*22\b/.test(q)) {
      if (/\b34\s*x\s*34\b/.test(c) || /\b30\s*x\s*30\b/.test(c)) return false;
    }
  }

  // pasta dental: reject kids lines
  if ((q.includes("pasta") && q.includes("dental")) || q.includes("colgate")) {
    if (/\b(smiles|kids|infantil|junior|bebes?|ninos|nino)\b/.test(c)) return false;
  }

  // jabón tocador: reject baby / multipack when asking single bar
  if (q.includes("jabon") && q.includes("tocador")) {
    if (/\b(baby|bebe|bebé)\b/.test(c)) return false;
  }

  // yogur natural: reject fruit flavors
  if (q.includes("yogur") && q.includes("natural")) {
    if (
      /\b(durazno|frutilla|fresa|vainilla|chocolate|frutos|banana|mango|light|batido)\b/.test(c)
    ) {
      return false;
    }
  }

  // Dairy form / flavor / line — yogur ≠ flan ≠ bebida; frutos rojos ≠ vainilla
  if (!dairyProductCompatible(q, c)) return false;

  // gaseosa: reject private-label / other colas when asking Coca-Cola (also covered by brandAliases)
  if (/\bcoca\s*cola\b/.test(q) || q.includes("cocacola")) {
    if (/\b(niko|nico|de la costa|pepsi|big cola|cunnington)\b/.test(c)) return false;
  }

  // reject multipacks when the query asks for a single package size
  // e.g. "coca cola 2 litros" should not match "pack 2 unidades" / "2 un pack" / "x 20"
  if (extractSizes(query).length) {
    const qCount = extractSizes(query).some((s) => s.kind === "count");
    if (!qCount) {
      if (/\bpack\b/.test(c)) return false;
      if (/\b\d+\s*un(idades?)?\b/.test(c)) return false;
      // "MELITA x 20" box — not "x500gr"
      if (/\bx\s*([2-9]|\d{2,})\b(?!\s*(g|gr|gramos?|kg|ml|cc|l|lt|litros?)\b)/.test(c)) {
        return false;
      }
    }
    // reject mixed flavor packs (coca + fanta, etc.)
    if (/\by\s+fanta\b/.test(c) || (/\bfanta\b/.test(c) && /\bcoca\b/.test(c))) return false;
  }

  // reject bulk "a granel" (weighed unpackaged). "por kilo" on produce is OK — sized as 1 kg.
  if (extractSizes(query).length && c.includes("granel")) {
    return false;
  }

  return true;
}

/** @param {string} n already normalized */
function dairyFormId(n) {
  if (/\b(yogur|yogurt|yoghurt)\b/.test(n)) return "yogur";
  if (/\bflan\b/.test(n)) return "flan";
  if (/\bbebida\s+lactea\b/.test(n)) return "bebida_lactea";
  if (/\bdulce\s+de\s+leche\b/.test(n)) return "dulce_leche";
  if (/\bqueso\b/.test(n)) return "queso";
  return null;
}

/** Lactose-free / deslactosada markers (normalized text). */
function hasLactoseFreeAttr(n) {
  return /deslactosad|sin\s*lactosa|s\s*lactosa|\bs\s*lact\b|lactose\s*free|zero\s*lactosa|0\s*lactosa|cero\s*lactosa/.test(
    n,
  );
}

/**
 * Skim / reduced-fat markers. Bare "0%" is NOT skim (e.g. DESLACTOSADA 0%).
 * @param {string} n already normalized
 */
function hasSkimAttr(n) {
  return /descremad|semidescremad|\bskim(med)?\b|0\s*%?\s*materia\s*grasa|sin\s*materia\s*grasa|parcialmente\s+desc|\bdescre\b/.test(
    n,
  );
}

/** @type {Array<{ id: string, re: RegExp }>} */
const DAIRY_FLAVORS = [
  { id: "frutos_rojos", re: /frutos\s*rojos|frutos\s*del\s*bosque|\bberries\b/ },
  { id: "vainilla", re: /\bvainilla\b|\bvanilla\b/ },
  { id: "arandano", re: /\barandano\b|\bblueberry\b/ },
  { id: "frutilla", re: /\bfrutilla\b|\bfresa\b|\bstrawberry\b/ },
  { id: "durazno", re: /\bdurazno\b|\bpeach\b/ },
  { id: "banana", re: /\bbanana\b|\bbanano\b/ },
  { id: "chocolate", re: /\bchocolate\b|\bchoc\b/ },
  { id: "mango", re: /\bmango\b/ },
];

/** Exclusive product lines (cross-line = reject). */
const DAIRY_LINES = [
  { id: "hiperproteico", re: /hiper\s*proteic|alto\s*en\s*proteina|\bprotein\b/ },
  { id: "sin_lactosa", re: /sin\s*lactosa|s\s*lactosa|\bs\s*lact\b|deslactosad|zero\s*lactosa|0\s*lactosa/ },
  { id: "diet", re: /\bdietetico\b|\bdiet\b|\blight\b/ },
  { id: "griego", re: /\bgriego\b|\bgreek\b/ },
  { id: "natural", re: /\bnatural\b/ },
];

/** @param {string} n @param {Array<{ id: string, re: RegExp }>} groups */
function firstGroupId(n, groups) {
  for (const g of groups) {
    if (g.re.test(n)) return g.id;
  }
  return null;
}

/**
 * Same dairy SKU family: form + flavor + line must align when the query states them.
 * @param {string} qRaw
 * @param {string} cRaw
 */
export function dairyProductCompatible(qRaw, cRaw) {
  const q = normalizeText(qRaw);
  const c = normalizeText(cRaw);
  const qForm = dairyFormId(q);
  const cForm = dairyFormId(c);
  if (qForm && cForm && qForm !== cForm) return false;
  // Query is yogur: reject other dairy desserts even if candidate form regex missed
  if (qForm === "yogur" && (/\bflan\b/.test(c) || /\bbebida\s+lactea\b/.test(c))) return false;

  const qFlavor = firstGroupId(q, DAIRY_FLAVORS);
  const cFlavor = firstGroupId(c, DAIRY_FLAVORS);
  if (qFlavor && cFlavor && qFlavor !== cFlavor) return false;
  if (qFlavor && !cFlavor && qForm === "yogur") return false;

  // Dairy lines (hiperproteico / sin lactosa / …) only apply inside dairy forms.
  // Bare "protein" on a barra proteica must not be treated as yogur hiperproteico.
  if (!qForm && !cForm) return true;

  const qLine = firstGroupId(q, DAIRY_LINES);
  const cLine = firstGroupId(c, DAIRY_LINES);
  if (qLine && cLine && qLine !== cLine) return false;
  // Strong lines must appear on the candidate when asked
  if (qLine === "hiperproteico" && cLine !== "hiperproteico") return false;
  if (qLine === "sin_lactosa" && cLine !== "sin_lactosa") return false;
  if (qLine === "griego" && cLine !== "griego") return false;

  return true;
}

/**
 * When a canasta item has a reference brand, the offer title must include it.
 * @param {string} candidate
 * @param {string[]|null|undefined} brandAliases
 */
export function brandCompatible(candidate, brandAliases) {
  if (!brandAliases?.length) return true;
  const c = normalizeText(candidate);
  if (!c) return false;
  return brandAliases.some((alias) => {
    const a = normalizeText(alias);
    if (a.length <= 1) return false;
    if (c.includes(a)) return true;
    // Typos: "poliengi" ↔ "polyengui" — only for longer brands.
    // Short ones collide ("fanta" ≈ "santa" in Santa Cruz tomatoes).
    if (a.length < 6) return false;
    return fuzzyIncludes(c, a);
  });
}

/** Extra marcas comunes en PY (además de las de canasta). */
const EXTRA_BRAND_ALIASES = [
  "coca cola", "cocacola", "pepsi", "niko", "sprite", "fanta",
  "colgate", "oral b", "oralb", "sedal", "pantene", "dove",
  "hellmann", "hellmans", "campagnola", "aranciu", "natura",
  "cocinero", "cañuelas", "canuelas", "molinos", "lucchetti",
  "maturatta", "frigor", "neully", "trebol", "trebol",
  "la fortuna", "fortuna", "serenisima", "la serenisima", "milkaut", "sancor",
  "los colonos", "colonos",
  "pajarito", "kurupi", "selecta", "campesino", "melita", "caboclo",
  "bimbo", "lactal", "fargo", "ideal", "oreos", "oreo",
  "magistral", "cif", "ayudin", "skip", "drive", "ala",
  "salus", "villa del sur", "glaciar", "dasani",
  "gomes da costa", "van camps", "robinson", "la anónima",
  "dos anclas", "celusal", "arcor", "bagley", "terrabusi",
  "nestle", "nido", "nescafé", "nescafe", "quaker",
  "polyengui", "poliengui", "poliengi",
];

let _brandCatalog = null;

function brandCatalog() {
  if (_brandCatalog) return _brandCatalog;
  const set = new Map(); // normalized -> display alias
  const add = (alias) => {
    const a = normalizeText(alias);
    if (a.length < 3) return;
    if (!set.has(a)) set.set(a, alias);
  };
  for (const a of EXTRA_BRAND_ALIASES) add(a);
  // Sort longer first so "coca cola" matches before "coca"
  _brandCatalog = [...set.entries()].sort((a, b) => b[0].length - a[0].length);
  return _brandCatalog;
}

/**
 * Infer brand aliases present in a product title (for same-product cross-store match).
 * @param {string} title
 * @param {Array<{ brand?: string, brandAliases?: string[] }>|null} [catalogProducts]
 * @returns {string[]}
 */
export function guessBrandAliasesFromTitle(title, catalogProducts = null) {
  const n = normalizeText(title);
  if (!n) return [];
  const found = [];
  const seen = new Set();

  const add = (alias) => {
    const a = normalizeText(alias);
    if (a.length < 3 || seen.has(a)) return;
    // Exact substring, or fuzzy only for longer aliases (avoid fanta≈santa)
    if (!n.includes(a) && !(a.length >= 6 && fuzzyIncludes(n, a))) return;
    seen.add(a);
    found.push(alias);
    for (const spell of expandBrandSpellings(alias)) {
      if (!seen.has(spell)) {
        seen.add(spell);
        found.push(spell);
      }
    }
  };

  if (Array.isArray(catalogProducts)) {
    for (const p of catalogProducts) {
      if (p.brand) add(p.brand);
      for (const a of p.brandAliases || []) add(a);
    }
  }

  for (const [norm, alias] of brandCatalog()) {
    if (n.includes(norm) || fuzzyIncludes(n, norm)) add(alias);
  }

  // Prefer longer / more specific aliases
  found.sort((a, b) => normalizeText(b).length - normalizeText(a).length);
  return found.slice(0, 8);
}

/**
 * All required product tokens must appear in the candidate title.
 * Uses whole-word hits (not raw substring) so carbon ≠ bicarbonato, sal ≠ salsa.
 * @param {string} candidate
 * @param {string[]|null|undefined} requiredTokens
 */
export function tokensCompatible(candidate, requiredTokens) {
  if (!requiredTokens?.length) return true;
  return requiredTokens.every((t) => tokenCoveredBy(t, candidate));
}

/**
 * Token overlap score 0..1 (ignores pure size tokens; those are hard filters).
 * @param {string} query
 * @param {string} candidate
 */
export function matchScore(query, candidate) {
  const sizeWords = new Set([
    "kg",
    "kilo",
    "kilos",
    "g",
    "gr",
    "gramos",
    "ml",
    "cc",
    "l",
    "lt",
    "litro",
    "litros",
    "rollos",
    "docena",
  ]);
  const q = normalizeText(query)
    .split(" ")
    .filter((t) => t.length > 1 && !/^\d+([.,]\d+)?$/.test(t) && !sizeWords.has(t));
  const c = normalizeText(candidate);
  if (!q.length || !c) return 0;
  let hits = 0;
  for (const t of q) {
    if (tokenCoveredBy(t, c)) hits += 1;
  }
  return hits / q.length;
}

/**
 * Hard filters only (size + type + brand + required tokens).
 * @param {string} query
 * @param {{ name: string, price_gs: number }[]} offers
 * @param {string[]|null|undefined} [brandAliases]
 * @param {string[]|null|undefined} [requiredTokens]
 */
export function filterOffers(query, offers, brandAliases, requiredTokens) {
  if (!Array.isArray(offers)) return [];
  return offers.filter(
    (o) =>
      o &&
      o.name &&
      sizesCompatible(query, o.name) &&
      typeCompatible(query, o.name) &&
      brandCompatible(o.name, brandAliases) &&
      tokensCompatible(o.name, requiredTokens),
  );
}

/**
 * Pick best offer with hard size+type+brand filters. Never prefer cheaper wrong size/brand.
 * @param {string} query
 * @param {{ name: string, price_gs: number }[]} offers
 * @param {number} [minScore=0.5]
 * @param {string[]|null|undefined} [brandAliases]
 * @param {string[]|null|undefined} [requiredTokens]
 */
export function pickBestOffer(query, offers, minScore = 0.5, brandAliases, requiredTokens) {
  const filtered = filterOffers(query, offers, brandAliases, requiredTokens);
  let best = null;
  let bestScore = 0;
  for (const o of filtered) {
    const s = matchScore(query, o.name);
    if (s < minScore) continue;
    if (s > bestScore || (s === bestScore && best && o.price_gs < best.price_gs)) {
      best = o;
      bestScore = s;
    }
  }
  if (!best) return null;
  return { ...best, match_score: bestScore, match_via: "rules" };
}

/**
 * Strong same-product name: hard size/type gates + high token overlap.
 * Used by Mi lista "Actualizar precios" to avoid wrong variants.
 * @param {string} query
 * @param {string} candidate
 * @param {number} [minScore=0.65]
 */
export function isStrongNameMatch(query, candidate, minScore = 0.65) {
  if (!query || !candidate) return false;
  if (!sizesCompatible(query, candidate)) return false;
  if (!typeCompatible(query, candidate)) return false;
  return matchScore(query, candidate) >= minScore;
}

/**
 * Among same-name / strong-name matches, pick the cheapest offer.
 * Tie-break: higher match score, then lower external_id for stability.
 * @param {string} query
 * @param {{ name: string, price_gs: number, external_id?: string }[]} offers
 * @param {number} [minScore=0.65]
 * @param {string[]|null|undefined} [brandAliases]
 * @param {string[]|null|undefined} [requiredTokens]
 */
export function pickCheapestSameNameOffer(
  query,
  offers,
  minScore = 0.65,
  brandAliases,
  requiredTokens,
) {
  const filtered = filterOffers(query, offers, brandAliases, requiredTokens).filter((o) =>
    isStrongNameMatch(query, o.name, minScore),
  );
  if (!filtered.length) return null;
  filtered.sort((a, b) => {
    const pa = Number(a.price_gs) || 0;
    const pb = Number(b.price_gs) || 0;
    if (pa !== pb) return pa - pb;
    const sa = matchScore(query, a.name);
    const sb = matchScore(query, b.name);
    if (sa !== sb) return sb - sa;
    return String(a.external_id || "").localeCompare(String(b.external_id || ""));
  });
  const best = filtered[0];
  return {
    ...best,
    match_score: matchScore(query, best.name),
    match_via: "cheapest_same_name",
  };
}
