/**
 * Receipt scan orchestration: entitlement, OCR, persist, match helpers.
 */

import { rpc, supabaseFetch } from "./supabase.js";
import { getAlertSubscription } from "./alerts.js";
import { isPaidListEligible } from "./userList.js";
import {
  identifyWithGoogleVision,
  parseGoogleVisionResponse,
} from "./imageSearch.js";
import { nvidiaConfigured, nvidiaChat } from "./nvidiaAi.js";
import {
  countReceiptCodeHints,
  extractReceiptLinesFromCodeChunks,
  mergeReceiptLineLists,
  parseReceiptOcrText,
  structureReceiptWithNvidia,
} from "./receiptParse.js";
import { createReceiptDebug } from "./receiptDebug.js";
import {
  matchReceiptLinesBatch,
  RECEIPT_MATCH_BATCH,
} from "./receiptMatch.js";

/** Trial / free-with-access monthly quota. */
export const RECEIPT_QUOTA_TRIAL = 2;
/** Paid active monthly quota. */
export const RECEIPT_QUOTA_PAID = 15;
/** Max lines per scan (trial / free-with-access). */
export const RECEIPT_MAX_LINES_TRIAL = 40;
/** Max lines per scan (paid). */
export const RECEIPT_MAX_LINES_PAID = 80;
export const RECEIPT_TURNSTILE_ACTION = "canasta-receipt";
export const RECEIPT_MAX_IMAGE_BYTES = 6 * 1024 * 1024;
/** Vision OCR wall-clock budget (Workers + mobile UX). */
const RECEIPT_VISION_TIMEOUT_MS = 28_000;

/**
 * @param {{ status?: string, current_period_end?: string|null, has_access?: boolean }|null|undefined} sub
 */
export function receiptQuotaForSubscription(sub) {
  if (isPaidListEligible(sub)) {
    return { monthly: RECEIPT_QUOTA_PAID, max_lines: RECEIPT_MAX_LINES_PAID, tier: "paid" };
  }
  return { monthly: RECEIPT_QUOTA_TRIAL, max_lines: RECEIPT_MAX_LINES_TRIAL, tier: "trial" };
}

/**
 * Feature requires alert entitlement (trialing or paid period).
 * @param {{ has_access?: boolean }|null|undefined} sub
 */
export function receiptAccessOk(sub) {
  return Boolean(sub?.has_access);
}

/**
 * @param {ArrayBuffer} buffer
 * @returns {Promise<string>}
 */
export async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * OCR receipt image via Google Vision.
 * Soft-fails with Spanish errors when key missing.
 * @param {Record<string, any>} env
 * @param {ArrayBuffer} buffer
 * @param {{ mode?: "text"|"document"|"auto" }} [opts]
 */
export async function ocrReceiptImage(env, buffer, opts = {}) {
  const key = String(env.GOOGLE_VISION_API_KEY || "").trim();
  if (!key) {
    return {
      ok: false,
      error: "ocr_unavailable",
      message:
        "El análisis de facturas no está disponible ahora (OCR no configurado). Probá más tarde.",
    };
  }
  if (!buffer || buffer.byteLength === 0) {
    return { ok: false, error: "empty", message: "No recibimos ninguna imagen." };
  }
  if (buffer.byteLength > RECEIPT_MAX_IMAGE_BYTES) {
    return { ok: false, error: "too_large", message: "La imagen es muy grande (máx. 6 MB)." };
  }

  const mode = opts.mode || "auto";
  const preferDocument = mode === "document";

  // Fast path: TEXT_DETECTION. Dense tables often need DOCUMENT_TEXT_DETECTION.
  const primaryFeature = preferDocument ? "DOCUMENT_TEXT_DETECTION" : "TEXT_DETECTION";
  const primary = await ocrReceiptTextOnly(key, buffer, primaryFeature);
  let ocrText = primary.ok ? String(primary.ocrText || "").trim() : "";
  /** @type {{ ok?: boolean, error?: string|null }|null} */
  let visionMeta = primary.ok ? { ok: true, error: null } : { ok: false, error: primary.error || null };

  // If text OCR was weak, try document OCR (or the other way around).
  if (
    mode === "auto" &&
    primary.error !== "vision_timeout" &&
    (!ocrText || ocrText.length < 80 || !/\d{4,14}\b/.test(ocrText))
  ) {
    const secondary = await ocrReceiptTextOnly(key, buffer, "DOCUMENT_TEXT_DETECTION");
    const alt = secondary.ok ? String(secondary.ocrText || "").trim() : "";
    if (alt.length > ocrText.length) {
      ocrText = alt;
      visionMeta = { ok: true, error: null };
    }
  }

  // Last resort: full Vision identify path if still weak (not on hard timeout).
  if ((!ocrText || ocrText.length < 40) && primary.error !== "vision_timeout") {
    const vision = await Promise.race([
      identifyWithGoogleVision(key, buffer),
      new Promise((resolve) =>
        setTimeout(
          () => resolve({ ok: false, error: "vision_timeout", ocrText: "" }),
          RECEIPT_VISION_TIMEOUT_MS,
        ),
      ),
    ]);
    visionMeta = { ok: Boolean(vision?.ok), error: vision?.error || null };
    const fromFull = String(vision?.ocrText || "").trim();
    if (fromFull.length > ocrText.length) ocrText = fromFull;
    else if (!ocrText) {
      const detail = primary.error || vision?.error || "vision_failed";
      return {
        ok: false,
        error: detail === "vision_timeout" ? "vision_timeout" : "vision_failed",
        message:
          detail === "vision_timeout"
            ? "La lectura tardó demasiado. Probá de nuevo con una captura más liviana."
            : "No pudimos leer la factura. Probá con una foto más nítida o una captura de pantalla.",
        detail,
      };
    }
  } else if (!ocrText && primary.error === "vision_timeout") {
    return {
      ok: false,
      error: "vision_timeout",
      message: "La lectura tardó demasiado. Probá de nuevo con una captura más liviana.",
      detail: "vision_timeout",
    };
  }

  if (!ocrText || ocrText.length < 20) {
    return {
      ok: false,
      error: "weak_ocr",
      message:
        "No encontramos texto suficiente en la imagen. Usá una captura clara de la factura digital o una foto bien enfocada.",
    };
  }

  return {
    ok: true,
    ocrText,
    vision_ok: Boolean(visionMeta?.ok),
    vision_error: visionMeta?.ok ? null : visionMeta?.error || null,
  };
}

/**
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} [timeoutMs]
 */
async function fetchWithTimeout(url, init, timeoutMs = RECEIPT_VISION_TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {string} apiKey
 * @param {ArrayBuffer} buffer
 * @param {"TEXT_DETECTION"|"DOCUMENT_TEXT_DETECTION"} [feature]
 */
async function ocrReceiptTextOnly(apiKey, buffer, feature = "TEXT_DETECTION") {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const b64 = btoa(binary);
  const featureType =
    feature === "DOCUMENT_TEXT_DETECTION" ? "DOCUMENT_TEXT_DETECTION" : "TEXT_DETECTION";

  try {
    const res = await fetchWithTimeout(
      `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requests: [
            {
              image: { content: b64 },
              features: [{ type: featureType, maxResults: 1 }],
            },
          ],
        }),
      },
    );
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return { ok: false, error: String(data?.error?.message || `HTTP ${res.status}`).slice(0, 120) };
    }
    const parsed = parseGoogleVisionResponse(data);
    if (parsed.error && parsed.error !== "empty") {
      return { ok: false, error: parsed.error };
    }
    const ocrText = String(parsed.ocrText || "").trim();
    if (!ocrText) return { ok: false, error: "empty" };
    return { ok: true, ocrText };
  } catch (e) {
    const aborted = e?.name === "AbortError";
    return {
      ok: false,
      error: aborted ? "vision_timeout" : String(e?.message || e).slice(0, 100),
    };
  }
}

function receiptExtractLooksIncomplete(regexCount, codeHints) {
  return (
    regexCount < 2 ||
    (codeHints >= 6 && regexCount < Math.ceil(codeHints * 0.55)) ||
    (codeHints >= 12 && regexCount < 10)
  );
}

/**
 * Parse OCR → full product list first (save later), then market match runs
 * separately item-by-item. Prefer code-chunk dump over slow AI when sparse.
 * @param {Record<string, any>} env
 * @param {string} ocrText
 * @param {number} maxLines
 * @param {{
 *   onStatus?: (message: string) => void|Promise<void>,
 *   allowAi?: boolean,
 *   debug?: { log: (step: string, detail?: Record<string, unknown>) => Promise<void>|void },
 *   pass?: string,
 * }} [opts]
 */
export async function extractReceiptLines(env, ocrText, maxLines, opts = {}) {
  const onStatus = typeof opts.onStatus === "function" ? opts.onStatus : null;
  const allowAi = opts.allowAi !== false;
  const debug = opts.debug || null;
  const pass = String(opts.pass || "extract");
  await onStatus?.("Armando la lista de productos…");
  const parsed = parseReceiptOcrText(ocrText, { maxLines });
  const codeHints = countReceiptCodeHints(ocrText);
  const regexCount = parsed.lines.length;
  let looksIncomplete = receiptExtractLooksIncomplete(regexCount, codeHints);

  await debug?.log(`${pass}.regex`, {
    ocr_chars: String(ocrText || "").length,
    regex_lines: regexCount,
    code_hints: codeHints,
    incomplete: looksIncomplete,
    paid_total_gs: parsed.paid_total_gs ?? null,
    sample: (parsed.lines || []).slice(0, 3).map((l) => ({
      code: l.code,
      name: String(l.name_raw || "").slice(0, 40),
    })),
  });

  /** @type {{ lines: any[], paid_total_gs: number|null, warnings?: string[], source: string, code_hints: number, incomplete: boolean }} */
  let best = {
    ...parsed,
    source: "regex",
    code_hints: codeHints,
    incomplete: looksIncomplete,
  };

  // If OCR saw many codes but regex kept few rows, dump every code chunk now
  // so we persist the full list before comparing prices.
  if (looksIncomplete || regexCount < codeHints) {
    await onStatus?.(
      codeHints > regexCount
        ? `Vimos ~${codeHints} códigos; guardando la lista completa…`
        : "Guardando la lista de productos…",
    );
    const dumped = extractReceiptLinesFromCodeChunks(ocrText, { maxLines });
    const mergedLines = mergeReceiptLineLists(best.lines, dumped.lines);
    let paid = 0;
    for (const l of mergedLines) {
      const s = Number(l.subtotal_gs);
      if (Number.isFinite(s) && s > 0) paid += s;
    }
    const mergedHints = Math.max(codeHints, Number(dumped.code_hints) || 0);
    await debug?.log(`${pass}.code_chunks`, {
      dumped_lines: dumped.lines.length,
      dumped_code_hints: Number(dumped.code_hints) || 0,
      kept_previous: best.lines.length,
      merged_lines: mergedLines.length,
      weak_rows: dumped.lines.filter((l) => l?.meta?.weak || l?.weak).length,
      sample: mergedLines.slice(0, 3).map((l) => ({
        code: l.code,
        name: String(l.name_raw || "").slice(0, 40),
        paid: l.subtotal_gs ?? null,
      })),
    });
    if (mergedLines.length >= best.lines.length) {
      best = {
        lines: mergedLines,
        paid_total_gs: paid > 0 ? paid : best.paid_total_gs,
        warnings: [...(best.warnings || []), ...(dumped.warnings || [])],
        source: dumped.lines.length > regexCount ? "code_chunks" : best.source,
        code_hints: mergedHints,
        incomplete: receiptExtractLooksIncomplete(mergedLines.length, mergedHints),
      };
      looksIncomplete = best.incomplete;
    }
  } else {
    await debug?.log(`${pass}.code_chunks_skipped`, {
      reason: "regex_looks_complete",
      regex_lines: regexCount,
      code_hints: codeHints,
    });
  }

  if (!looksIncomplete || !allowAi || !nvidiaConfigured(env)) {
    await debug?.log(`${pass}.done`, {
      source: best.source,
      lines: best.lines.length,
      code_hints: best.code_hints,
      incomplete: best.incomplete,
      ai: false,
      ai_skip_reason: !looksIncomplete
        ? "complete"
        : !allowAi
          ? "allowAi_false"
          : "nvidia_unconfigured",
    });
    return best;
  }

  // AI only when we have almost nothing — never block a usable partial list
  // (this is what stuck the UI on “Lista parcial (6/32). Completando con IA…”).
  if (best.lines.length >= 2) {
    await debug?.log(`${pass}.ai_skipped`, {
      reason: "partial_list_ok",
      lines: best.lines.length,
      code_hints: codeHints,
    });
    return best;
  }

  await onStatus?.(
    `Lista parcial (${best.lines.length}/${codeHints || "?"}). Completando con IA…`,
  );
  await debug?.log(`${pass}.ai_start`, {
    lines: best.lines.length,
    code_hints: codeHints,
    timeout_ms: 12_000,
  });
  const aiStarted = Date.now();
  const structured = await Promise.race([
    structureReceiptWithNvidia(env, ocrText, nvidiaChat),
    new Promise((resolve) => setTimeout(() => resolve(null), 12_000)),
  ]);
  await debug?.log(`${pass}.ai_end`, {
    ms: Date.now() - aiStarted,
    ai_lines: Array.isArray(structured) ? structured.length : 0,
    timed_out_or_empty: !structured?.length,
  });
  if (structured?.length && structured.length > best.lines.length) {
    let paid = 0;
    for (const l of structured) {
      const s = Number(l.subtotal_gs);
      if (Number.isFinite(s) && s > 0) paid += s;
    }
    await debug?.log(`${pass}.done`, {
      source: "nvidia",
      lines: Math.min(structured.length, maxLines),
      code_hints: codeHints,
    });
    return {
      lines: structured.slice(0, maxLines),
      paid_total_gs: paid > 0 ? paid : null,
      warnings: ["nvidia_fallback", `had_${best.lines.length}`, `codes_${codeHints}`],
      source: "nvidia",
      code_hints: codeHints,
      incomplete: receiptExtractLooksIncomplete(structured.length, codeHints),
    };
  }

  if (best.lines.length) {
    await onStatus?.(
      `La IA no aportó más ítems; seguimos con ${best.lines.length} producto(s)…`,
    );
  }
  await debug?.log(`${pass}.done`, {
    source: best.source,
    lines: best.lines.length,
    code_hints: best.code_hints,
    ai_used: true,
    ai_helped: false,
  });
  return best;
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 */
export async function getReceiptQuotaState(env, userId) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const sub = await getAlertSubscription(env, userId);
  const quota = receiptQuotaForSubscription(sub);
  const used = await rpc(env, "count_receipt_scans_this_month", {
    p_secret: secret,
    p_user_id: userId,
  });
  const usedN = Number(used) || 0;
  return {
    subscription: sub,
    has_access: receiptAccessOk(sub),
    tier: quota.tier,
    monthly_limit: quota.monthly,
    max_lines: quota.max_lines,
    used: usedN,
    remaining: Math.max(0, quota.monthly - usedN),
  };
}

/**
 * Create scan from image buffer (OCR + parse + insert). Does not match yet.
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {ArrayBuffer} buffer
 * @param {{
 *   store_hint?: string|null,
 *   onStatus?: (message: string) => void|Promise<void>,
 *   onDebug?: (ev: Record<string, unknown>) => void|Promise<void>,
 * }} [opts]
 */
export async function createReceiptScanFromImage(env, userId, buffer, opts = {}) {
  const secret = env.CRON_SECRET || "";
  if (!secret) throw new Error("cron_secret_missing");
  const onStatus = typeof opts.onStatus === "function" ? opts.onStatus : null;
  const debug = createReceiptDebug({
    userId,
    onDebug: opts.onDebug,
  });

  const quota = await getReceiptQuotaState(env, userId);
  await debug.log("quota", {
    has_access: quota.has_access,
    remaining: quota.remaining,
    max_lines: quota.max_lines,
    tier: quota.tier,
  });
  if (!quota.has_access) {
    return {
      ok: false,
      error: "requires_access",
      status: 403,
      message:
        "El análisis de facturas está disponible con la prueba gratuita o una suscripción activa.",
      quota,
      debug: debug.summary(),
    };
  }
  if (quota.remaining <= 0) {
    return {
      ok: false,
      error: "quota_exceeded",
      status: 429,
      message: `Llegaste al tope de ${quota.monthly_limit} facturas este mes. ${
        quota.tier === "paid"
          ? "El cupo se renueva el mes que viene."
          : "Con suscripción podés analizar más facturas por mes."
      }`,
      quota,
      debug: debug.summary(),
    };
  }

  await onStatus?.("Leyendo la factura (OCR)…");
  const ocrStarted = Date.now();
  let ocr = await ocrReceiptImage(env, buffer, { mode: "auto" });
  await debug.log("ocr.auto", {
    ok: Boolean(ocr.ok),
    ms: Date.now() - ocrStarted,
    error: ocr.ok ? null : ocr.error || null,
    chars: ocr.ok ? String(ocr.ocrText || "").length : 0,
    bytes: buffer?.byteLength || 0,
  });
  if (!ocr.ok) {
    return {
      ok: false,
      error: ocr.error || "ocr_failed",
      status: ocr.error === "too_large" ? 413 : 422,
      message: ocr.message || "No pudimos leer la factura.",
      quota,
      debug: debug.summary(),
    };
  }

  // 1) Build the full product list from OCR (code-chunk dump if needed).
  // 2) Persist it. 3) Client matches prices item-by-item via /match.
  let extracted = await extractReceiptLines(env, ocr.ocrText, quota.max_lines, {
    onStatus,
    allowAi: false,
    debug,
    pass: "pass1",
  });
  let codeHints = Number(extracted.code_hints) || countReceiptCodeHints(ocr.ocrText);

  if (extracted.incomplete || extracted.lines.length < Math.max(8, Math.ceil(codeHints * 0.6))) {
    await onStatus?.("Releyendo con OCR más preciso…");
    await debug.log("ocr.document_retry", {
      reason: extracted.incomplete ? "incomplete" : "thin_list",
      lines: extracted.lines.length,
      code_hints: codeHints,
    });
    const docStarted = Date.now();
    const ocrDoc = await ocrReceiptImage(env, buffer, { mode: "document" });
    await debug.log("ocr.document", {
      ok: Boolean(ocrDoc.ok),
      ms: Date.now() - docStarted,
      chars: ocrDoc.ok ? String(ocrDoc.ocrText || "").length : 0,
      error: ocrDoc.ok ? null : ocrDoc.error || null,
    });
    if (ocrDoc.ok) {
      const next = await extractReceiptLines(env, ocrDoc.ocrText, quota.max_lines, {
        onStatus,
        allowAi: false,
        debug,
        pass: "pass2_doc",
      });
      const nextHints = Number(next.code_hints) || countReceiptCodeHints(ocrDoc.ocrText);
      const took = next.lines.length > extracted.lines.length
        || nextHints > codeHints
        || String(ocrDoc.ocrText || "").length > String(ocr.ocrText || "").length;
      await debug.log("ocr.document_choose", {
        took,
        prev_lines: extracted.lines.length,
        next_lines: next.lines.length,
        prev_hints: codeHints,
        next_hints: nextHints,
      });
      if (took) {
        ocr = ocrDoc;
        extracted = next;
        codeHints = nextHints;
      }
    }
  } else {
    await debug.log("ocr.document_skipped", {
      lines: extracted.lines.length,
      code_hints: codeHints,
    });
  }

  // AI only if the list is empty after code-chunk dump + document OCR.
  // A partial list (even 6 rows) must proceed to save + /match — not hang on IA.
  if (!extracted.lines.length) {
    await debug.log("ai.fallback_empty_list", {});
    extracted = await extractReceiptLines(env, ocr.ocrText, quota.max_lines, {
      onStatus,
      allowAi: true,
      debug,
      pass: "pass3_ai",
    });
  }

  if (extracted.lines.length) {
    await onStatus?.(
      `Lista lista: ${extracted.lines.length} producto(s). Ahora comparamos precios…`,
    );
  }

  await debug.log("extract.final", {
    source: extracted.source,
    lines: extracted.lines.length,
    code_hints: codeHints,
    incomplete: Boolean(extracted.incomplete),
    paid_total_gs: extracted.paid_total_gs ?? null,
    warnings: extracted.warnings || [],
    names: (extracted.lines || []).slice(0, 8).map((l) => String(l.name_raw || "").slice(0, 36)),
  });

  if (!extracted.lines.length) {
    return {
      ok: false,
      error: "no_lines",
      status: 422,
      message:
        "No pudimos detectar productos en la factura. Probá con una captura de la tabla de ítems (código, nombre, precio).",
      quota,
      ocr_preview: ocr.ocrText.slice(0, 400),
      debug: debug.summary(),
    };
  }

  const image_sha256 = await sha256Hex(buffer);
  const linesPayload = extracted.lines.map((l) => ({
    line_no: l.line_no,
    code: l.code || null,
    code_kind: l.code_kind || null,
    name_raw: l.name_raw,
    name_norm: l.name_norm || null,
    search_query: l.search_query || null,
    unit_price_gs: l.unit_price_gs || null,
    qty: l.qty ?? null,
    weight_g: l.weight_g || null,
    sold_by: l.sold_by || "unit",
    subtotal_gs: l.subtotal_gs || null,
    meta: l.meta || {},
  }));

  const debugSummary = debug.summary();
  const created = await rpc(env, "create_receipt_scan_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_image_sha256: image_sha256,
    p_ocr_text: ocr.ocrText.slice(0, 100_000),
    p_store_hint: opts.store_hint || null,
    p_lines: linesPayload,
    p_meta: {
      parse_source: extracted.source,
      warnings: extracted.warnings || [],
      disclaimer: "Los precios online pueden diferir de los del local.",
      debug_log: debugSummary,
    },
  });

  if (!created?.ok || !created?.id) {
    await debug.log("persist.failed", { created_ok: Boolean(created?.ok) });
    return {
      ok: false,
      error: "persist_failed",
      status: 500,
      message: "No se pudo guardar el análisis.",
      quota,
      debug: debug.summary(),
    };
  }

  await debug.log("persist.ok", {
    scan_id: created.id,
    line_count: created.line_count,
  });

  return {
    ok: true,
    id: created.id,
    line_count: created.line_count,
    paid_total_gs: created.paid_total_gs,
    lines: linesPayload,
    quota: {
      ...quota,
      used: quota.used + 1,
      remaining: Math.max(0, quota.remaining - 1),
    },
    meta: {
      parse_source: extracted.source,
      image_sha256,
      disclaimer: "Los precios online pueden diferir de los del local.",
      debug_log: debug.summary(),
    },
    debug: debug.summary(),
  };
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} scanId
 */
export async function getReceiptScan(env, userId, scanId) {
  const secret = env.CRON_SECRET || "";
  return rpc(env, "get_receipt_scan_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_scan_id: scanId,
  });
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {number} [limit]
 */
export async function listReceiptScans(env, userId, limit = 10) {
  const secret = env.CRON_SECRET || "";
  return rpc(env, "list_receipt_scans_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_limit: limit,
  });
}

/**
 * Discard a scan owned by the user.
 * 1) Hard-delete RPC (when migration applied)
 * 2) fail_receipt_scan_for_user (always available; frees monthly quota)
 * 3) Service-role REST delete (only if SUPABASE_SERVICE_ROLE_KEY is set)
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} scanId
 */
export async function deleteReceiptScan(env, userId, scanId) {
  const secret = env.CRON_SECRET || "";

  try {
    const out = await rpc(env, "delete_receipt_scan_for_user", {
      p_secret: secret,
      p_user_id: userId,
      p_scan_id: scanId,
    });
    if (out?.ok) return { ok: true, id: scanId, mode: "deleted" };
  } catch {
    /* migration may not be applied yet */
  }

  // Prod today has anon + CRON_SECRET RPCs, but not SERVICE_ROLE_KEY.
  // Marking failed removes it from quota and from the UI history filter.
  try {
    const out = await rpc(env, "fail_receipt_scan_for_user", {
      p_secret: secret,
      p_user_id: userId,
      p_scan_id: scanId,
      p_error_message: "discarded_by_user",
    });
    if (out?.ok) return { ok: true, id: scanId, mode: "discarded" };
  } catch (e) {
    console.error("fail_receipt_scan_failed", e?.message || e);
  }

  try {
    const detail = await getReceiptScan(env, userId, scanId);
    if (!detail?.ok) return { ok: false, error: "not_found" };
    await supabaseFetch(
      env,
      `receipt_scans?id=eq.${encodeURIComponent(scanId)}&user_id=eq.${encodeURIComponent(userId)}`,
      { method: "DELETE", service: true },
    );
    return { ok: true, id: scanId, mode: "deleted" };
  } catch (e) {
    console.error("receipt_scan_rest_delete_failed", e?.message || e);
    return { ok: false, error: "delete_failed" };
  }
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} scanId
 * @param {number} lineNo
 * @param {Record<string, unknown>} patch
 */
export async function updateReceiptLine(env, userId, scanId, lineNo, patch) {
  const secret = env.CRON_SECRET || "";
  return rpc(env, "update_receipt_line_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_scan_id: scanId,
    p_line_no: lineNo,
    p_patch: patch,
  });
}

/**
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} scanId
 * @param {string} [status]
 * @param {string|null} [errorMessage]
 */
export async function finalizeReceiptScan(env, userId, scanId, status = "ready", errorMessage = null) {
  const secret = env.CRON_SECRET || "";
  return rpc(env, "finalize_receipt_scan_for_user", {
    p_secret: secret,
    p_user_id: userId,
    p_scan_id: scanId,
    p_status: status,
    p_error_message: errorMessage,
  });
}

/**
 * Stream matching for a scan (NDJSON events via send).
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} scanId
 * @param {{
 *   limit?: number,
 *   skip?: number[],
 *   abandon?: number[],
 *   send: (ev: Record<string, unknown>) => Promise<void>,
 *   onDebug?: (ev: Record<string, unknown>) => void|Promise<void>,
 * }} opts
 */
export async function matchReceiptScanProgress(env, userId, scanId, opts) {
  const debug = createReceiptDebug({
    scanId,
    userId,
    onDebug: opts.onDebug || opts.send,
  });
  const detail = await getReceiptScan(env, userId, scanId);
  if (!detail?.ok) {
    await debug.log("match.not_found", {});
    await opts.send({ type: "error", error: "No encontramos esa factura." });
    return { ok: false };
  }
  let lines = Array.isArray(detail.lines) ? detail.lines : [];
  const abandon = [...new Set((opts.abandon || []).map(Number).filter(Number.isFinite))];
  const pendingBefore = lines.filter((l) => !l.match_status || l.match_status === "pending");
  await debug.log("match.batch_start", {
    total: lines.length,
    pending: pendingBefore.length,
    limit: opts.limit ?? null,
    skip: (opts.skip || []).slice(0, 20),
    abandon,
    parse_source: detail.scan?.meta?.parse_source || null,
  });

  // Client asks to drop stuck lines so the rest of the ticket can finish.
  for (const lineNo of abandon) {
    const row = lines.find((l) => Number(l.line_no) === lineNo);
    if (!row || (row.match_status && row.match_status !== "pending")) continue;
    const patch = {
      match_status: "unmatched",
      match_score: 0,
      savings_gs: 0,
      meta: { reason: "abandoned_stall" },
    };
    try {
      await updateReceiptLine(env, userId, scanId, lineNo, patch);
      row.match_status = "unmatched";
      await debug.log("match.abandon", {
        line_no: lineNo,
        name: String(row.name_raw || "").slice(0, 40),
      });
      await opts.send({
        type: "item_done",
        line_no: lineNo,
        name: row.name_raw,
        match_status: "unmatched",
        match_name: null,
        match_score: 0,
        paid_gs: row.subtotal_gs,
        market_gs: null,
        savings_gs: 0,
        best_store_id: null,
      });
    } catch (e) {
      console.error("receipt_abandon_line_failed", lineNo, e?.message || e);
      await debug.log("match.abandon_failed", {
        line_no: lineNo,
        error: String(e?.message || e).slice(0, 120),
      });
    }
  }

  const pending = lines.filter((l) => !l.match_status || l.match_status === "pending");
  const skip = (opts.skip || []).map(Number);
  // Tiny batches: one hung explore must not strand the UI at e.g. 6/32.
  const limit = Math.min(Math.max(Number(opts.limit) || RECEIPT_MATCH_BATCH, 1), 3);

  await opts.send({
    type: "plan",
    total: lines.length,
    pending: pending.filter((l) => !skip.includes(Number(l.line_no))).length,
    scan_id: scanId,
    paid_total_gs: detail.scan?.paid_total_gs ?? null,
  });

  const batchStarted = Date.now();
  const summary = await matchReceiptLinesBatch(env, lines, {
    limit,
    skip,
    onProgress: async (ev) => {
      if (ev?.type === "item_done") {
        await debug.log("match.item_done", {
          line_no: ev.line_no,
          status: ev.match_status,
          name: String(ev.name || "").slice(0, 40),
          savings_gs: ev.savings_gs ?? null,
          reason: ev.meta?.reason || null,
        });
      } else if (ev?.type === "item_start") {
        await debug.log("match.item_start", {
          line_no: ev.line_no,
          name: String(ev.name || "").slice(0, 40),
        });
      }
      await opts.send(ev);
    },
    updateLine: async (lineNo, patch) => {
      try {
        await updateReceiptLine(env, userId, scanId, lineNo, patch);
      } catch (e) {
        console.error("receipt_update_line_failed", lineNo, e?.message || e);
        await debug.log("match.update_failed", {
          line_no: lineNo,
          error: String(e?.message || e).slice(0, 120),
        });
      }
    },
  });

  await debug.log("match.batch_end", {
    ms: Date.now() - batchStarted,
    attempted: summary.attempted,
    remaining: summary.remaining,
    matched: summary.matched,
    needs_review: summary.needs_review,
    unmatched: summary.unmatched,
    done_line_nos: summary.done_line_nos || [],
  });

  if (summary.remaining === 0) {
    let fin = null;
    try {
      fin = await finalizeReceiptScan(env, userId, scanId, "ready");
    } catch (e) {
      console.error("receipt_finalize_failed", e?.message || e);
    }
    await debug.log("match.finalize", { status: "ready" });
    await opts.send({
      type: "done",
      ...summary,
      status: "ready",
      paid_total_gs: fin?.paid_total_gs ?? detail.scan?.paid_total_gs,
      market_best_total_gs: fin?.market_best_total_gs ?? null,
      savings_gs: fin?.savings_gs ?? null,
      debug: debug.summary(),
    });
  } else {
    await opts.send({
      type: "done",
      ...summary,
      status: "matching",
      debug: debug.summary(),
    });
  }
  return { ok: true, ...summary, debug: debug.summary() };
}

/**
 * Confirm / pick a candidate for a needs_review line.
 * @param {Record<string, any>} env
 * @param {string} userId
 * @param {string} scanId
 * @param {number} lineNo
 * @param {{ store_id: string, external_id: string, name?: string, price_gs?: number, url?: string, image_url?: string }} pick
 */
export async function confirmReceiptLine(env, userId, scanId, lineNo, pick) {
  const detail = await getReceiptScan(env, userId, scanId);
  if (!detail?.ok) return { ok: false, error: "not_found" };
  const line = (detail.lines || []).find((l) => Number(l.line_no) === Number(lineNo));
  if (!line) return { ok: false, error: "line_not_found" };

  const { marketLineTotalGs, lineSavingsGs } = await import("./receiptMatch.js");
  const bestPrice = Number(pick.price_gs) || null;
  const marketTotal = marketLineTotalGs(line, bestPrice);
  const patch = {
    match_status: "confirmed",
    match_score: 1,
    match_name: String(pick.name || line.match_name || "").slice(0, 240),
    match_store_id: String(pick.store_id || ""),
    match_external_id: String(pick.external_id || ""),
    match_url: pick.url ? String(pick.url).slice(0, 500) : null,
    match_image_url: pick.image_url ? String(pick.image_url).slice(0, 500) : null,
    best_price_gs: bestPrice,
    best_store_id: String(pick.store_id || ""),
    market_unit_price_gs: bestPrice,
    market_line_total_gs: marketTotal,
    savings_gs: lineSavingsGs(line.subtotal_gs, marketTotal),
    user_confirmed: true,
  };
  await updateReceiptLine(env, userId, scanId, lineNo, patch);
  const fin = await finalizeReceiptScan(env, userId, scanId, "ready");
  return { ok: true, line_no: lineNo, ...patch, scan: fin };
}
