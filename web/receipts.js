/**
 * Análisis de factura del súper — client helpers (JWT + NDJSON progress).
 */

import { apiAuth, apiAuthStream } from "./mylist.js?v=29";
import { authAccessToken } from "./auth.js?v=9";
import {
  markTurnstileTokenUsed,
  mountReceiptTurnstile,
  readReceiptTurnstileToken,
  resetReceiptTurnstile,
  takeTurnstileToken,
} from "./turnstile.js?v=12";

/** Abort hung uploads (OCR + one AI pass can take a while on long tickets). */
const RECEIPT_UPLOAD_TIMEOUT_MS = 120_000;

/**
 * Downscale receipt photos before upload — big camera HEICs/JPEGs make Vision hang.
 * Keep more resolution than product-search (text must stay readable).
 * @param {Blob|File} file
 * @returns {Promise<File>}
 */
export async function prepareReceiptImage(file) {
  const type = file?.type || "image/jpeg";
  if (!file || !type.startsWith("image/") || typeof createImageBitmap !== "function") {
    return file instanceof File ? file : new File([file], "factura.jpg", { type });
  }
  try {
    const bitmap = await createImageBitmap(file);
    // Keep more resolution/quality — dense receipt tables need readable digits.
    const maxEdge = 2200;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close?.();
      return file instanceof File ? file : new File([file], "factura.jpg", { type });
    }
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();

    let quality = 0.9;
    let blob = await new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
    });
    while (blob && blob.size > 900_000 && quality > 0.72) {
      quality -= 0.05;
      blob = await new Promise((resolve) => {
        canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
      });
    }
    if (!blob || blob.size < 400) {
      return file instanceof File ? file : new File([file], "factura.jpg", { type });
    }
    const name = String(file.name || "factura.jpg").replace(/\.\w+$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: Date.now() });
  } catch {
    return file instanceof File ? file : new File([file], "factura.jpg", { type });
  }
}

/**
 * @returns {Promise<{ ok: boolean, items?: any[], quota?: Record<string, unknown> }>}
 */
export async function fetchReceiptsState() {
  return apiAuth("/api/me/receipts");
}

/**
 * @param {string} id
 */
export async function fetchReceiptDetail(id) {
  return apiAuth(`/api/me/receipts/${encodeURIComponent(id)}`);
}

/**
 * Delete / discard a receipt analysis.
 * @param {string} id
 */
export async function deleteReceiptApi(id) {
  return apiAuth(`/api/me/receipts/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/**
 * Upload receipt image and consume NDJSON progress.
 * @param {Blob|File} file
 * @param {{
 *   onEvent?: (ev: Record<string, unknown>) => void,
 *   signal?: AbortSignal,
 *   storeHint?: string|null,
 * }} [opts]
 */
export async function uploadReceiptStream(file, opts = {}) {
  await mountReceiptTurnstile();
  let captcha = "";
  try {
    captcha = await takeTurnstileToken("receipt-turnstile", 12000);
  } catch {
    captcha = readReceiptTurnstileToken();
  }
  if (captcha) markTurnstileTokenUsed(captcha);

  const token = await authAccessToken();
  if (!token) {
    const err = new Error("Iniciá sesión.");
    err.code = "auth_required";
    throw err;
  }

  const form = new FormData();
  form.append("image", file, file.name || "factura.jpg");
  if (opts.storeHint) form.append("store_hint", String(opts.storeHint).slice(0, 80));

  const headers = {
    Accept: "application/x-ndjson",
    Authorization: `Bearer ${token}`,
  };
  if (captcha) headers["x-turnstile-token"] = captcha;

  const timeoutCtrl = new AbortController();
  const onOuterAbort = () => timeoutCtrl.abort();
  opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const timer = setTimeout(() => timeoutCtrl.abort(), RECEIPT_UPLOAD_TIMEOUT_MS);
  const signal = timeoutCtrl.signal;

  try {
    const res = await fetch("/api/me/receipts", {
      method: "POST",
      headers,
      body: form,
      signal,
    });

    resetReceiptTurnstile();

    if (!res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        /* ignore */
      }
      const err = new Error(data?.error || `Error ${res.status}`);
      err.status = res.status;
      err.code = data?.code;
      err.quota = data?.quota;
      throw err;
    }

    const ctype = res.headers.get("content-type") || "";
    if (ctype.includes("application/json")) {
      const data = await res.json();
      opts.onEvent?.({ type: "ocr_done", ...data });
      return data;
    }

    // Keep timeout active through OCR + first match batch (stream body).
    return await consumeReceiptNdjson(res, { ...opts, signal });
  } catch (e) {
    if (e?.name === "AbortError") {
      const err = new Error(
        opts.signal?.aborted
          ? "Análisis detenido."
          : "La lectura tardó demasiado. Probá de nuevo con una captura más liviana.",
      );
      err.name = "AbortError";
      err.code = opts.signal?.aborted ? "aborted" : "timeout";
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * Continue matching for an existing scan.
 * @param {string} scanId
 * @param {{ limit?: number, skip?: number[], onEvent?: Function, signal?: AbortSignal }} [opts]
 */
/** If a /match stream stalls mid-batch, abort and let the client continue. */
const RECEIPT_MATCH_TIMEOUT_MS = 35_000;

export async function matchReceiptStream(scanId, opts = {}) {
  const timeoutCtrl = new AbortController();
  const onOuterAbort = () => timeoutCtrl.abort();
  opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
  const timer = setTimeout(() => timeoutCtrl.abort(), RECEIPT_MATCH_TIMEOUT_MS);
  const softTimeout = () => ({
    type: "done",
    status: "matching",
    timed_out: true,
    remaining: 1,
  });

  try {
    const res = await apiAuthStream(
      `/api/me/receipts/${encodeURIComponent(scanId)}/match`,
      {
        method: "POST",
        body: JSON.stringify({
          limit: opts.limit ?? 2,
          skip: opts.skip || [],
          abandon: opts.abandon || [],
        }),
        signal: timeoutCtrl.signal,
      },
    );
    if (!res.ok) {
      let data = null;
      try {
        data = await res.json();
      } catch {
        /* ignore */
      }
      throw new Error(data?.error || `Error ${res.status}`);
    }
    const done = await consumeReceiptNdjson(res, { ...opts, signal: timeoutCtrl.signal });
    if (timeoutCtrl.signal.aborted && !opts.signal?.aborted) return softTimeout();
    return done;
  } catch (e) {
    // Soft timeout: keep matching remaining lines in the next round.
    if (e?.name === "AbortError" && !opts.signal?.aborted) return softTimeout();
    throw e;
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * @param {Response} res
 * @param {{ onEvent?: Function, signal?: AbortSignal }} opts
 */
async function consumeReceiptNdjson(res, opts = {}) {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("Sin respuesta de progreso.");
  const decoder = new TextDecoder();
  let buf = "";
  /** @type {Record<string, unknown>|null} */
  let lastDone = null;

  while (true) {
    if (opts.signal?.aborted) {
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      break;
    }
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      opts.onEvent?.(ev);
      if (ev?.type === "done") lastDone = ev;
      if (ev?.type === "error") {
        const err = new Error(String(ev.error || "Error al analizar"));
        err.event = ev;
        err.code = ev.code;
        err.quota = ev.quota;
        throw err;
      }
    }
  }
  return lastDone;
}

/**
 * @param {string} scanId
 * @param {number} lineNo
 * @param {Record<string, unknown>} match
 */
export async function confirmReceiptLineApi(scanId, lineNo, match) {
  return apiAuth(`/api/me/receipts/${encodeURIComponent(scanId)}/confirm`, {
    method: "POST",
    body: JSON.stringify({ line_no: lineNo, match }),
  });
}

/**
 * Format Gs for display.
 * @param {number|null|undefined} n
 */
export function formatGs(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  return `Gs. ${Math.round(v).toLocaleString("es-PY")}`;
}
