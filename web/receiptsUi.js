/**
 * Receipts UI — upload, OCR progress, match resume, line confirm / add to list.
 * API helpers live in receipts.js; inject DOM via initReceiptsUi.
 */

import { isLoggedIn, addToMyListApi } from "./mylist.js?v=29";
import {
  confirmReceiptLineApi,
  deleteReceiptApi,
  fetchReceiptDetail,
  fetchReceiptsState,
  formatGs as formatReceiptGs,
  matchReceiptStream,
  prepareReceiptImage,
  uploadReceiptStream,
} from "./receipts.js?v=15";

/** @type {any} */
let els;

/**
 * @param {{ els: object }} deps
 */
export function initReceiptsUi(deps) {
  els = deps.els;
}


/* --- Análisis de factura del súper --------------------------------------- */

const receiptsUi = {
  loading: false,
  uploading: false,
  /** When true, abort handlers clear + delete instead of reopening the scan. */
  discardOnStop: false,
  /** @type {AbortController|null} */
  abort: null,
  /** @type {string|null} */
  scanId: null,
  /** @type {number[]} */
  skip: [],
  /** Lines abandoned after repeated market stalls (persists across rounds). */
  /** @type {number[]} */
  hardSkip: [],
  total: 0,
  done: 0,
  /** @type {Record<string, unknown>|null} */
  quota: null,
  /** @type {Array<Record<string, unknown>>} */
  lines: [],
  wired: false,
};

function setReceiptStopVisible(show) {
  if (els.receiptsStopRow) els.receiptsStopRow.hidden = !show;
  if (els.receiptsStop) els.receiptsStop.hidden = !show;
}

/**
 * @param {string|null|undefined} message
 * @param {{ keepDiscard?: boolean }} [opts]
 */
function clearReceiptAnalysisUi(message, opts = {}) {
  stopReceiptProgressCrawl();
  receiptsUi.scanId = null;
  receiptsUi.lines = [];
  receiptsUi.done = 0;
  receiptsUi.total = 0;
  receiptsUi.skip = [];
  receiptsUi.hardSkip = [];
  if (!opts.keepDiscard) receiptsUi.discardOnStop = false;
  if (els.receiptsSummary) {
    els.receiptsSummary.hidden = true;
    els.receiptsSummary.replaceChildren();
  }
  if (els.receiptsLines) {
    els.receiptsLines.hidden = true;
    els.receiptsLines.replaceChildren();
  }
  if (els.receiptsProgress) {
    els.receiptsProgress.hidden = true;
    els.receiptsProgress.classList.remove("is-running", "is-done", "is-error");
  }
  if (els.receiptsProgressLog) els.receiptsProgressLog.replaceChildren();
  if (els.receiptsProgressStep) els.receiptsProgressStep.textContent = "";
  if (els.receiptsProgressCount) els.receiptsProgressCount.textContent = "0 / 0";
  if (els.receiptsProgressPct) els.receiptsProgressPct.textContent = "0%";
  if (els.receiptsProgressFill) els.receiptsProgressFill.style.width = "0%";
  setReceiptStopVisible(false);
  if (els.receiptsStatus && message != null) {
    els.receiptsStatus.textContent = message;
  }
}

/**
 * Abort in-flight work, wipe the results UI immediately, then discard server-side.
 */
async function stopAndDeleteReceiptAnalysis() {
  const scanId = receiptsUi.scanId;
  const wasUploading = receiptsUi.uploading;
  receiptsUi.discardOnStop = true;
  receiptsUi.abort?.abort();
  receiptsUi.abort = null;

  // Clear first so a slow/failing DELETE cannot leave the stuck progress UI up,
  // and so an in-flight resume loop cannot "win" a paint race for long.
  clearReceiptAnalysisUi(
    scanId ? "Análisis detenido y borrado." : "Análisis detenido.",
    { keepDiscard: true },
  );

  if (scanId) {
    try {
      await deleteReceiptApi(scanId);
    } catch (e) {
      if (els.receiptsStatus) {
        els.receiptsStatus.textContent =
          e?.message || "Análisis detenido. No se pudo borrar del servidor.";
      }
    }
  }
  try {
    await refreshReceiptsCard();
  } catch {
    /* ignore */
  }
  if (!wasUploading) receiptsUi.discardOnStop = false;
}

export function hideReceiptsCard() {
  if (els.receiptsCard) els.receiptsCard.hidden = true;
}

/**
 * Show card for logged-in users; gate upload on entitlement.
 */
export async function refreshReceiptsCard() {
  if (!els.receiptsCard) return;
  if (!isLoggedIn()) {
    hideReceiptsCard();
    return;
  }
  els.receiptsCard.hidden = false;
  wireReceiptsUiOnce();

  try {
    const data = await fetchReceiptsState();
    receiptsUi.quota = data.quota || null;
    const access = Boolean(data.quota?.has_access);
    const remaining = Number(data.quota?.remaining) || 0;
    const monthly = Number(data.quota?.monthly_limit) || 0;
    const used = Number(data.quota?.used) || 0;

    if (els.receiptsQuota) {
      els.receiptsQuota.hidden = !access;
      if (access) {
        els.receiptsQuota.textContent = `Te quedan ${remaining} de ${monthly} facturas este mes (${used} usadas).`;
      }
    }
    if (els.receiptsGate) els.receiptsGate.hidden = access;
    if (els.receiptsUpload) els.receiptsUpload.hidden = !access;

    if (els.receiptsHistory) {
      const items = Array.isArray(data.items) ? data.items : [];
      els.receiptsHistory.hidden = items.length === 0;
      els.receiptsHistory.replaceChildren();
      if (items.length) {
        const title = document.createElement("h3");
        title.className = "receipts-history-title";
        title.textContent = "Análisis recientes";
        els.receiptsHistory.appendChild(title);
        const ul = document.createElement("ul");
        ul.className = "receipts-history-list";
        for (const it of items.slice(0, 5)) {
          const li = document.createElement("li");
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ghost receipts-history-btn";
          const when = it.created_at
            ? new Date(it.created_at).toLocaleDateString("es-PY")
            : "";
          const sav = Number(it.savings_gs);
          btn.textContent = `${when} · ${it.line_count || 0} ítems · ahorro ${
            Number.isFinite(sav) ? formatReceiptGs(sav) : "—"
          }`;
          btn.addEventListener("click", () => {
            void openReceiptDetail(String(it.id));
          });
          li.appendChild(btn);
          ul.appendChild(li);
        }
        els.receiptsHistory.appendChild(ul);
      }
    }
  } catch (e) {
    if (els.receiptsStatus) {
      els.receiptsStatus.textContent = e?.message || "No se pudo cargar facturas.";
    }
  }
}

function wireReceiptsUiOnce() {
  if (receiptsUi.wired) return;
  receiptsUi.wired = true;

  // Native file sheet (Cámara / Galería / Archivos) — same as image search.
  els.receiptsPick?.addEventListener("click", () => {
    els.receiptsFile?.click();
  });

  els.receiptsFile?.addEventListener("change", () => {
    const file = els.receiptsFile.files?.[0];
    if (file) void startReceiptUpload(file);
    if (els.receiptsFile) els.receiptsFile.value = "";
  });

  els.receiptsStop?.addEventListener("click", () => {
    void stopAndDeleteReceiptAnalysis();
  });
}

/** Soft % crawl while OCR waits (avoids a frozen 0% bar). */
let receiptProgressCrawlTimer = null;

function stopReceiptProgressCrawl() {
  if (receiptProgressCrawlTimer != null) {
    clearInterval(receiptProgressCrawlTimer);
    receiptProgressCrawlTimer = null;
  }
}

/**
 * Progress UI: phases so OCR never looks "stuck at 0%".
 * upload 0–12 · ocr 12–38 · match 38–100 by item count.
 * @param {{
 *   phase?: "upload"|"ocr"|"match"|"done"|"error",
 *   done?: number,
 *   total?: number,
 *   step?: string|null,
 *   crawl?: boolean,
 * }} opts
 */
function setReceiptProgress(opts = {}) {
  if (typeof opts === "number") {
    // Legacy: setReceiptProgress(done, total, step)
    const done = opts;
    const total = arguments[1];
    const step = arguments[2];
    return setReceiptProgress({ phase: "match", done, total, step });
  }

  const phase = opts.phase || "match";
  const total = Math.max(Number(opts.total) || 0, 0);
  const done = Math.min(Math.max(Number(opts.done) || 0, 0), total || 0);
  const step = opts.step != null ? String(opts.step) : null;

  if (opts.crawl && phase === "ocr") {
    // handled below after base paint
  } else {
    stopReceiptProgressCrawl();
  }

  let pct = 0;
  let countLabel = "—";
  if (phase === "upload") {
    pct = 8;
    countLabel = "Subiendo";
  } else if (phase === "ocr") {
    pct = Math.max(14, Number(opts.pct) || 18);
    countLabel = "Leyendo";
  } else if (phase === "done") {
    pct = 100;
    countLabel = total ? `${total} / ${total}` : "Listo";
  } else if (phase === "error") {
    pct = Math.max(8, Number(opts.pct) || 0);
    countLabel = "Error";
  } else {
    // match
    const t = Math.max(total, 1);
    const d = done;
    // Reserve 38% for upload+OCR; map items across the rest.
    pct = Math.round(38 + (62 * d) / t);
    // While searching the next item, nudge forward a bit so the bar moves.
    if (opts.searching && d < t) {
      pct = Math.min(99, Math.round(38 + (62 * (d + 0.4)) / t));
    }
    countLabel = `${d} / ${t}`;
  }

  pct = Math.max(0, Math.min(100, Math.round(pct)));

  if (els.receiptsProgress) {
    els.receiptsProgress.hidden = false;
    els.receiptsProgress.classList.toggle("is-running", phase !== "done" && phase !== "error");
    els.receiptsProgress.classList.toggle("is-done", phase === "done");
    els.receiptsProgress.classList.toggle("is-error", phase === "error");
  }
  if (els.receiptsProgressCount) els.receiptsProgressCount.textContent = countLabel;
  if (els.receiptsProgressPct) els.receiptsProgressPct.textContent = `${pct}%`;
  if (els.receiptsProgressFill) els.receiptsProgressFill.style.width = `${Math.max(pct, phase === "ocr" ? 12 : 0)}%`;
  if (els.receiptsProgressTrack) {
    els.receiptsProgressTrack.setAttribute("aria-valuenow", String(pct));
  }
  if (els.receiptsProgressStep && step) els.receiptsProgressStep.textContent = step;

  if (opts.crawl && phase === "ocr") {
    stopReceiptProgressCrawl();
    let crawlPct = pct;
    const ceiling = 36;
    receiptProgressCrawlTimer = setInterval(() => {
      if (crawlPct >= ceiling) return;
      crawlPct += Math.max(0.25, (ceiling - crawlPct) * 0.05);
      const p = Math.min(ceiling, Math.round(crawlPct));
      if (els.receiptsProgressPct) els.receiptsProgressPct.textContent = `${p}%`;
      if (els.receiptsProgressFill) els.receiptsProgressFill.style.width = `${p}%`;
      if (els.receiptsProgressTrack) {
        els.receiptsProgressTrack.setAttribute("aria-valuenow", String(p));
      }
    }, 450);
  }
}

function appendReceiptLog(text, ok = true) {
  if (!els.receiptsProgressLog) return;
  const li = document.createElement("li");
  if (!ok) li.className = "is-fail";
  li.textContent = text;
  els.receiptsProgressLog.prepend(li);
  while (els.receiptsProgressLog.children.length > 24) {
    els.receiptsProgressLog.lastChild?.remove();
  }
}

/** @type {Array<Record<string, unknown>>} */
function pushReceiptDebug(ev) {
  try {
    if (!Array.isArray(window.__canastaReceiptDebug)) window.__canastaReceiptDebug = [];
    window.__canastaReceiptDebug.push({
      t: ev?.t || new Date().toISOString(),
      step: ev?.step,
      detail: ev?.detail || null,
      scan_id: ev?.scan_id || receiptsUi.scanId,
    });
    if (window.__canastaReceiptDebug.length > 200) {
      window.__canastaReceiptDebug.splice(0, window.__canastaReceiptDebug.length - 200);
    }
    console.info("[canasta receipt]", ev?.step, ev?.detail || "");
  } catch {
    /* ignore */
  }
}

function formatReceiptDebugLine(ev) {
  const step = String(ev?.step || "debug");
  const d = ev?.detail && typeof ev.detail === "object" ? ev.detail : {};
  const bits = [];
  for (const key of [
    "lines",
    "regex_lines",
    "dumped_lines",
    "code_hints",
    "pending",
    "remaining",
    "source",
    "ok",
    "ms",
    "reason",
    "ai_skip_reason",
    "status",
    "line_no",
    "name",
    "error",
  ]) {
    if (d[key] != null && d[key] !== "") bits.push(`${key}=${d[key]}`);
  }
  return bits.length ? `dbg · ${step} · ${bits.join(" ")}` : `dbg · ${step}`;
}

/**
 * @param {File} file
 */
async function startReceiptUpload(file) {
  if (receiptsUi.uploading) return;
  receiptsUi.uploading = true;
  receiptsUi.abort = new AbortController();
  receiptsUi.skip = [];
  receiptsUi.hardSkip = [];
  receiptsUi.done = 0;
  receiptsUi.total = 0;
  receiptsUi.scanId = null;
  receiptsUi.lines = [];

  if (els.receiptsSummary) {
    els.receiptsSummary.hidden = true;
    els.receiptsSummary.replaceChildren();
  }
  if (els.receiptsLines) {
    els.receiptsLines.hidden = true;
    els.receiptsLines.replaceChildren();
  }
  receiptsUi.discardOnStop = false;
  if (els.receiptsProgress) els.receiptsProgress.hidden = false;
  if (els.receiptsProgressLog) els.receiptsProgressLog.replaceChildren();
  setReceiptStopVisible(true);
  if (els.receiptsStatus) els.receiptsStatus.textContent = "Preparando imagen…";
  setReceiptProgress({
    phase: "upload",
    step: "1/3 · Preparando y subiendo la foto…",
  });

  try {
    const prepared = await prepareReceiptImage(file);
    if (els.receiptsStatus) {
      const kb = Math.round((prepared.size || 0) / 1024);
      els.receiptsStatus.textContent = kb
        ? `Subiendo captura optimizada (${kb} KB)…`
        : "Subiendo la factura…";
    }
    setReceiptProgress({
      phase: "upload",
      step: "1/3 · Subiendo la foto de la factura…",
    });

    /** @type {Record<string, unknown>|null} */
    let lastDone = null;
    try {
      window.__canastaReceiptDebug = [];
    } catch {
      /* ignore */
    }
    const onEvent = async (ev) => {
      // Detener y borrar: ignore late stream events so the UI stays cleared.
      if (receiptsUi.discardOnStop) return;
      if (ev.type === "debug") {
        pushReceiptDebug(ev);
        appendReceiptLog(formatReceiptDebugLine(ev), true);
        return;
      }
      if (ev.type === "status") {
        const msg = String(ev.message || "Leyendo la factura…");
        const ai = /IA|Interpretando/i.test(msg);
        setReceiptProgress({
          phase: "ocr",
          step: `2/3 · ${msg}`,
          crawl: !ai,
          pct: ai ? 34 : undefined,
        });
        if (els.receiptsStatus) els.receiptsStatus.textContent = msg;
        appendReceiptLog(msg);
      } else if (ev.type === "ocr_done") {
        stopReceiptProgressCrawl();
        receiptsUi.scanId = String(ev.scan_id || ev.id || "");
        receiptsUi.total = Number(ev.line_count) || 0;
        receiptsUi.done = 0;
        const n = receiptsUi.total || 0;
        if (ev.debug) pushReceiptDebug({ step: "ocr_done", detail: ev.debug, scan_id: receiptsUi.scanId });
        setReceiptProgress({
          phase: "match",
          done: 0,
          total: n || 1,
          step: n
            ? `3/3 · Leímos ${n} ítems. Comparando con precios online…`
            : "3/3 · Comparando con precios online…",
        });
        if (els.receiptsStatus) {
          const rem = ev.quota?.remaining;
          els.receiptsStatus.textContent =
            rem != null
              ? `Factura leída (${n} ítems). Te quedan ${rem} este mes. Comparando…`
              : `Factura leída (${n} ítems). Comparando precios…`;
        }
        appendReceiptLog(
          `OCR listo · ${n} líneas${ev.parse_source ? ` · ${ev.parse_source}` : ""}`,
        );
      } else if (ev.type === "plan") {
        receiptsUi.total = Number(ev.total) || receiptsUi.total;
        setReceiptProgress({
          phase: "match",
          done: receiptsUi.done,
          total: receiptsUi.total || 1,
          step: `3/3 · Comparando con el mercado… (${receiptsUi.done}/${receiptsUi.total || "?"})`,
        });
      } else if (ev.type === "item_start") {
        setReceiptProgress({
          phase: "match",
          done: receiptsUi.done,
          total: receiptsUi.total || 1,
          searching: true,
          step: `3/3 · Buscando: ${String(ev.name || "").slice(0, 48)} (${receiptsUi.done + 1}/${receiptsUi.total || "?"})`,
        });
        if (els.receiptsStatus) {
          els.receiptsStatus.textContent = `Buscando precio online: ${String(ev.name || "").slice(0, 56)}`;
        }
      } else if (ev.type === "item_done") {
        receiptsUi.done += 1;
        if (ev.line_no != null) receiptsUi.skip.push(Number(ev.line_no));
        const sav = Number(ev.savings_gs) || 0;
        appendReceiptLog(
          `${String(ev.name || "").slice(0, 36)} · ${ev.match_status || "—"} · ahorro ${formatReceiptGs(sav)}`,
          ev.match_status === "matched" || ev.match_status === "confirmed",
        );
        setReceiptProgress({
          phase: "match",
          done: receiptsUi.done,
          total: receiptsUi.total || 1,
          step: `3/3 · Comparados ${receiptsUi.done} de ${receiptsUi.total || "?"}…`,
        });
      } else if (ev.type === "done") {
        lastDone = ev;
      }
    };

    // Immediate feedback before Turnstile / network wait.
    setReceiptProgress({
      phase: "ocr",
      step: "2/3 · Verificando y leyendo la factura (OCR)…",
      crawl: true,
    });
    if (els.receiptsStatus) {
      els.receiptsStatus.textContent = "Leyendo la factura (puede tardar unos segundos)…";
    }

    try {
      lastDone = (await uploadReceiptStream(prepared, {
        onEvent,
        signal: receiptsUi.abort.signal,
      })) || lastDone;
    } catch (e) {
      // OCR may have succeeded (scanId set) even if the stream ended with a
      // match error — keep going via /match batches instead of aborting.
      if (!receiptsUi.scanId || e?.name === "AbortError") throw e;
      appendReceiptLog(
        e?.message || "Seguimos comparando en lotes…",
        false,
      );
    }

    // Keep comparing in batches until every line is done (or user stops).
    // Matching runs in separate /match requests (not inside the OCR upload).
    if (receiptsUi.scanId && !receiptsUi.abort?.signal.aborted) {
      await resumeReceiptMatching(receiptsUi.scanId, onEvent, receiptsUi.abort.signal);
    } else if (lastDone) {
      renderReceiptSummaryFromDone(lastDone);
    }
    await refreshReceiptsCard();
    if (receiptsUi.scanId) setReceiptStopVisible(true);
  } catch (e) {
    stopReceiptProgressCrawl();
    if (e?.name === "AbortError" && receiptsUi.discardOnStop) {
      // stopAndDeleteReceiptAnalysis already cleared UI / deleted scan.
      return;
    }
    const msg =
      e?.name === "AbortError"
        ? e?.code === "timeout"
          ? e.message
          : "Análisis detenido. Podés reabrir la factura para seguir comparando."
        : e?.message || "No se pudo analizar la factura.";
    if (els.receiptsStatus) els.receiptsStatus.textContent = msg;
    setReceiptProgress({
      phase: "error",
      pct: 36,
      step: `No se pudo completar: ${msg}`,
    });
    appendReceiptLog(msg, false);
    // Keep "Detener y borrar" so a failed attempt can clear the stuck error UI.
    setReceiptStopVisible(true);
    if (e?.name === "AbortError" && receiptsUi.scanId) {
      try {
        await openReceiptDetail(receiptsUi.scanId, { resume: false });
      } catch {
        /* ignore */
      }
    } else if (e?.code === "requires_access" || e?.status === 403) {
      await refreshReceiptsCard();
    }
  } finally {
    const discarded = receiptsUi.discardOnStop;
    receiptsUi.uploading = false;
    receiptsUi.discardOnStop = false;
    stopReceiptProgressCrawl();
    if (discarded) {
      setReceiptStopVisible(false);
    } else if (receiptsUi.scanId || els.receiptsProgress?.classList.contains("is-error")) {
      setReceiptStopVisible(true);
    } else {
      setReceiptStopVisible(false);
    }
  }
}

/**
 * Human label for scan.status (never show raw DB tokens like «matching»).
 * @param {string|null|undefined} status
 * @param {number} [pending]
 */
function receiptStatusLabel(status, pending = 0) {
  const s = String(status || "");
  if (s === "ready") return "Análisis listo.";
  if (s === "matching" || pending > 0) {
    return pending > 0
      ? `Comparando con precios online… (${pending} ítem(s) pendientes)`
      : "Comparando con precios online…";
  }
  if (s === "failed") return "No se pudo completar el análisis.";
  if (s === "ocr" || s === "parsing") return "Leyendo la factura…";
  return s ? `Estado: ${s}` : "Procesando…";
}

/**
 * Finish matching for a scan in batches of ~3 lines (server limit).
 * @param {string} scanId
 * @param {(ev: Record<string, unknown>) => unknown} onEvent
 * @param {AbortSignal} [signal]
 */
function receiptDiscarded(signal) {
  return Boolean(receiptsUi.discardOnStop || signal?.aborted);
}

async function resumeReceiptMatching(scanId, onEvent, signal) {
  if (!scanId) return;
  if (receiptDiscarded(signal)) return;
  if (els.receiptsProgress) els.receiptsProgress.hidden = false;
  setReceiptStopVisible(true);

  let stallRounds = 0;
  let lastDoneCount = -1;

  // 32 lines × batches of 2 needs headroom; timeouts may add extra rounds.
  for (let round = 0; round < 80; round += 1) {
    if (receiptDiscarded(signal)) return;

    let data;
    try {
      data = await fetchReceiptDetail(scanId);
    } catch (e) {
      if (receiptDiscarded(signal) || e?.name === "AbortError") return;
      throw e;
    }
    if (receiptDiscarded(signal)) return;

    const scan = data?.scan || {};
    // User discarded → server marks failed; stop painting immediately.
    if (String(scan.status || "") === "failed") return;

    const lines = Array.isArray(data?.lines) ? data.lines : [];
    const pendingLines = lines.filter(
      (l) => !l.match_status || l.match_status === "pending",
    );
    const doneCount = Math.max(0, lines.length - pendingLines.length);

    receiptsUi.scanId = scanId;
    receiptsUi.total = lines.length;
    receiptsUi.done = doneCount;
    receiptsUi.skip = lines
      .filter((l) => l.match_status && l.match_status !== "pending")
      .map((l) => Number(l.line_no))
      .filter(Number.isFinite);

    renderReceiptSummaryFromDone({
      paid_total_gs: scan.paid_total_gs,
      market_best_total_gs: scan.market_best_total_gs,
      savings_gs: scan.savings_gs,
    });
    renderReceiptLines(lines);

    if (scan.status === "ready" || pendingLines.length === 0) {
      if (receiptDiscarded(signal)) return;
      await openReceiptDetail(scanId, { resume: false });
      return;
    }

    if (doneCount === lastDoneCount) stallRounds += 1;
    else {
      stallRounds = 0;
      lastDoneCount = doneCount;
    }

    const msg = receiptStatusLabel("matching", pendingLines.length);
    setReceiptProgress({
      phase: "match",
      done: doneCount,
      total: lines.length || 1,
      step: `3/3 · ${msg}`,
    });
    if (els.receiptsStatus) els.receiptsStatus.textContent = msg;

    try {
      // On repeated stalls, abandon the oldest pending line so one bad item
      // cannot block the rest of the ticket forever.
      /** @type {number[]} */
      const abandon = [];
      const pendingAlive = pendingLines.filter(
        (l) => !receiptsUi.hardSkip.includes(Number(l.line_no)),
      );
      if (stallRounds >= 2 && pendingAlive[0]?.line_no != null) {
        const stuck = Number(pendingAlive[0].line_no);
        if (!receiptsUi.hardSkip.includes(stuck)) {
          receiptsUi.hardSkip.push(stuck);
          abandon.push(stuck);
          appendReceiptLog(`Salteamos ítem #${stuck} (sin respuesta del mercado)`, false);
        }
        stallRounds = 0;
      }

      const skip = [
        ...new Set([...receiptsUi.skip, ...receiptsUi.hardSkip]),
      ];

      const batchDone = await matchReceiptStream(scanId, {
        skip,
        abandon,
        onEvent,
        signal,
      });
      if (receiptDiscarded(signal)) return;
      if (batchDone?.timed_out) {
        if (els.receiptsStatus) {
          els.receiptsStatus.textContent =
            "El mercado tardó; seguimos con los siguientes…";
        }
        continue;
      }
      if (batchDone?.status === "ready" || Number(batchDone?.remaining) === 0) {
        setReceiptProgress({
          phase: "done",
          done: lines.length,
          total: lines.length,
          step: "Análisis listo.",
        });
        await openReceiptDetail(scanId, { resume: false });
        return;
      }
    } catch (e) {
      if (e?.name === "AbortError" || receiptDiscarded(signal)) return;
      // Transient match failure: show and retry next round from DB state.
      if (els.receiptsStatus) {
        els.receiptsStatus.textContent =
          e?.message || "Reintentando comparación con el mercado…";
      }
    }
  }

  if (receiptDiscarded(signal)) return;
  await openReceiptDetail(scanId, { resume: false });
}

/**
 * @param {Record<string, unknown>} done
 */
function renderReceiptSummaryFromDone(done) {
  if (!els.receiptsSummary) return;
  els.receiptsSummary.hidden = false;
  els.receiptsSummary.replaceChildren();
  const paid = formatReceiptGs(done.paid_total_gs);
  const market = formatReceiptGs(done.market_best_total_gs);
  const sav = formatReceiptGs(done.savings_gs);
  const h = document.createElement("p");
  h.className = "receipts-summary-line";
  h.textContent = `Pagaste ${paid} · Mejor online ${market} · Ahorro posible ${sav}`;
  const note = document.createElement("p");
  note.className = "meta";
  note.textContent = "Los precios online pueden diferir de los del local.";
  els.receiptsSummary.append(h, note);
}

/**
 * @param {string} scanId
 * @param {{ resume?: boolean }} [opts]
 */
async function openReceiptDetail(scanId, opts = {}) {
  const resume = opts.resume !== false;
  if (receiptsUi.discardOnStop) return;
  try {
    const data = await fetchReceiptDetail(scanId);
    if (receiptsUi.discardOnStop) return;
    if (!data?.ok && !data?.scan) throw new Error("No encontramos esa factura.");
    const scan = data.scan || {};
    if (String(scan.status || "") === "failed") {
      clearReceiptAnalysisUi("Análisis borrado.");
      return;
    }
    const lines = Array.isArray(data.lines) ? data.lines : [];
    receiptsUi.scanId = String(scan.id || scanId);
    receiptsUi.lines = lines;

    const pending = lines.filter(
      (l) => !l.match_status || l.match_status === "pending",
    ).length;

    renderReceiptSummaryFromDone({
      paid_total_gs: scan.paid_total_gs,
      market_best_total_gs: scan.market_best_total_gs,
      savings_gs: scan.savings_gs,
    });
    renderReceiptLines(lines);

    if (resume && (scan.status === "matching" || pending > 0) && !receiptsUi.uploading) {
      if (els.receiptsStatus) {
        els.receiptsStatus.textContent = receiptStatusLabel("matching", pending);
      }
      receiptsUi.uploading = true;
      receiptsUi.abort = new AbortController();
      try {
        await resumeReceiptMatching(String(scan.id || scanId), (ev) => {
          if (ev.type === "debug") {
            pushReceiptDebug(ev);
            appendReceiptLog(formatReceiptDebugLine(ev), true);
            return;
          }
          if (ev.type === "item_done") {
            receiptsUi.done += 1;
            if (ev.line_no != null) receiptsUi.skip.push(Number(ev.line_no));
            setReceiptProgress({
              phase: "match",
              done: receiptsUi.done,
              total: receiptsUi.total || lines.length,
              step: `3/3 · Comparados ${receiptsUi.done} de ${receiptsUi.total || lines.length}…`,
            });
          } else if (ev.type === "item_start") {
            setReceiptProgress({
              phase: "match",
              done: receiptsUi.done,
              total: receiptsUi.total || lines.length,
              searching: true,
              step: `3/3 · Buscando: ${String(ev.name || "").slice(0, 48)}`,
            });
          }
        }, receiptsUi.abort.signal);
      } finally {
        receiptsUi.uploading = false;
        stopReceiptProgressCrawl();
        if (receiptsUi.discardOnStop || !receiptsUi.scanId) {
          setReceiptStopVisible(false);
        } else {
          setReceiptStopVisible(true);
        }
      }
      return;
    }

    stopReceiptProgressCrawl();
    if (els.receiptsProgress) {
      if (pending > 0) {
        els.receiptsProgress.hidden = false;
        setReceiptProgress({
          phase: "match",
          done: lines.length - pending,
          total: lines.length || 1,
          step: receiptStatusLabel(scan.status, pending),
        });
      } else {
        els.receiptsProgress.hidden = true;
        els.receiptsProgress.classList.remove("is-running", "is-done", "is-error");
      }
    }
    if (els.receiptsStatus) {
      els.receiptsStatus.textContent = receiptStatusLabel(scan.status, pending);
    }
    setReceiptStopVisible(Boolean(receiptsUi.scanId));
  } catch (e) {
    stopReceiptProgressCrawl();
    if (els.receiptsStatus) {
      els.receiptsStatus.textContent = e?.message || "No se pudo abrir el análisis.";
    }
  }
}

/**
 * @param {Array<Record<string, unknown>>} lines
 */
function isReceiptPlaceholderName(name) {
  return /^producto\s+\d{4,14}$/i.test(String(name || "").trim());
}

/**
 * @param {Array<Record<string, unknown>>} lines
 */
function renderReceiptLines(lines) {
  if (!els.receiptsLines) return;
  els.receiptsLines.hidden = false;
  els.receiptsLines.replaceChildren();
  const list = document.createElement("ul");
  list.className = "receipts-line-list";

  for (const line of lines) {
    const li = document.createElement("li");
    li.className = `receipts-line receipts-line--${line.match_status || "pending"}`;

    const rawName = String(line.name_raw || "").trim();
    const placeholder = isReceiptPlaceholderName(rawName);
    const code = String(line.code || "").trim();

    const name = document.createElement("div");
    name.className = "receipts-line-name";
    if (placeholder && code) {
      name.textContent = `Código ${code} · nombre no leído`;
    } else if (!rawName && code) {
      name.textContent = `Código ${code}`;
    } else {
      name.textContent = rawName || "Ítem";
    }

    if (code && !placeholder) {
      const codeEl = document.createElement("div");
      codeEl.className = "meta receipts-line-code";
      codeEl.textContent = `Código ${code}`;
      li.append(name, codeEl);
    } else {
      li.append(name);
    }

    if (placeholder) {
      const hint = document.createElement("div");
      hint.className = "meta receipts-line-hint";
      hint.textContent =
        "No pudimos leer el nombre en la foto. Revisá el ticket o volvé a subir una captura más nítida de la tabla.";
      li.appendChild(hint);
    }

    const meta = document.createElement("div");
    meta.className = "meta receipts-line-meta";
    const reason = String(line.meta?.reason || "");
    const parts = [
      `Pagaste ${formatReceiptGs(line.subtotal_gs)}`,
      line.unit_price_gs != null && Number(line.unit_price_gs) > 0
        ? `Unit. ${formatReceiptGs(line.unit_price_gs)}`
        : null,
      line.qty != null ? `Cant. ${line.qty}` : null,
      line.market_line_total_gs != null
        ? `Mercado ${formatReceiptGs(line.market_line_total_gs)}`
        : null,
      line.savings_gs != null ? `Ahorro ${formatReceiptGs(line.savings_gs)}` : null,
      reason === "missing_name"
        ? "Falta el nombre para comparar"
        : line.match_status === "needs_review"
          ? "Revisar coincidencia"
          : line.match_name
            ? `↔ ${String(line.match_name).slice(0, 40)}`
            : line.match_status === "unmatched"
              ? "Sin match online"
              : line.match_status || "",
    ].filter(Boolean);
    meta.textContent = parts.join(" · ");
    li.appendChild(meta);

    if (line.match_status === "needs_review" || line.match_status === "matched") {
      const actions = document.createElement("div");
      actions.className = "receipts-line-actions";
      if (line.match_store_id && line.match_external_id && line.match_name) {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "ghost";
        addBtn.textContent = "Agregar a Mi lista";
        addBtn.addEventListener("click", async () => {
          try {
            await addToMyListApi({
              name: String(line.match_name),
              offers: [
                {
                  store_id: line.match_store_id,
                  external_id: line.match_external_id,
                  name: line.match_name,
                  price_gs: line.best_price_gs || line.market_unit_price_gs,
                  url: line.match_url || null,
                  image_url: line.match_image_url || null,
                },
              ],
            });
            addBtn.textContent = "En Mi lista";
            addBtn.disabled = true;
          } catch (e) {
            addBtn.textContent = e?.message?.slice(0, 40) || "Error";
          }
        });
        actions.appendChild(addBtn);
      }

      const cands = Array.isArray(line.candidates) ? line.candidates : [];
      if (line.match_status === "needs_review" && cands.length && !placeholder) {
        for (const c of cands.slice(0, 3)) {
          const conf = document.createElement("button");
          conf.type = "button";
          conf.className = "ghost";
          const store = c.store_name || c.store_id || "";
          const label = String(c.name || "").slice(0, 32);
          conf.textContent = store
            ? `Usar: ${label} · ${store} (${formatReceiptGs(c.price_gs)})`
            : `Usar: ${label} (${formatReceiptGs(c.price_gs)})`;
          conf.title = String(c.name || "");
          conf.addEventListener("click", async () => {
            try {
              await confirmReceiptLineApi(receiptsUi.scanId, Number(line.line_no), c);
              await openReceiptDetail(receiptsUi.scanId);
            } catch (e) {
              if (els.receiptsStatus) {
                els.receiptsStatus.textContent = e?.message || "No se pudo confirmar.";
              }
            }
          });
          actions.appendChild(conf);
        }
      }
      if (actions.childNodes.length) li.appendChild(actions);
    }

    list.appendChild(li);
  }
  els.receiptsLines.appendChild(list);
}
