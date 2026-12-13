/**
 * Structured debug trail for receipt OCR → list → match.
 * Emitted to Worker logs, NDJSON `debug` events, and scan.meta.debug_log.
 */

const MAX_STEPS = 80;

/**
 * @typedef {{
 *   t: string,
 *   step: string,
 *   detail?: Record<string, unknown>,
 * }} ReceiptDebugStep
 */

/**
 * @param {{
 *   scanId?: string|null,
 *   userId?: string|null,
 *   onDebug?: (ev: Record<string, unknown>) => void|Promise<void>,
 * }} [opts]
 */
export function createReceiptDebug(opts = {}) {
  /** @type {ReceiptDebugStep[]} */
  const steps = [];
  const scanId = opts.scanId || null;
  const userId = opts.userId || null;

  /**
   * @param {string} step
   * @param {Record<string, unknown>} [detail]
   */
  async function log(step, detail = {}) {
    const entry = {
      t: new Date().toISOString(),
      step: String(step || "event").slice(0, 80),
      detail: sanitizeDetail(detail),
    };
    steps.push(entry);
    if (steps.length > MAX_STEPS) steps.shift();

    const payload = {
      type: "receipt_debug",
      scan_id: scanId,
      user_id: userId ? String(userId).slice(0, 8) : null,
      ...entry,
    };
    try {
      console.log(JSON.stringify(payload));
    } catch {
      /* ignore */
    }

    if (typeof opts.onDebug === "function") {
      try {
        await opts.onDebug({
          type: "debug",
          step: entry.step,
          detail: entry.detail,
          t: entry.t,
          scan_id: scanId,
        });
      } catch {
        /* ignore stream write failures */
      }
    }
  }

  return {
    log,
    /** @returns {ReceiptDebugStep[]} */
    steps: () => steps.slice(),
    /** Compact summary for scan.meta */
    summary() {
      return {
        steps: steps.slice(-MAX_STEPS),
        last_step: steps.length ? steps[steps.length - 1].step : null,
        count: steps.length,
      };
    },
  };
}

/**
 * @param {Record<string, unknown>} detail
 */
function sanitizeDetail(detail) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(detail || {})) {
    const key = String(k).slice(0, 40);
    if (v == null) {
      out[key] = v;
      continue;
    }
    if (typeof v === "number" || typeof v === "boolean") {
      out[key] = v;
      continue;
    }
    if (typeof v === "string") {
      out[key] = v.slice(0, 240);
      continue;
    }
    if (Array.isArray(v)) {
      out[key] = v.slice(0, 40).map((item) => {
        if (item == null || typeof item === "number" || typeof item === "boolean") return item;
        if (typeof item === "string") return item.slice(0, 120);
        try {
          return JSON.parse(JSON.stringify(item));
        } catch {
          return String(item).slice(0, 80);
        }
      });
      continue;
    }
    if (typeof v === "object") {
      try {
        const raw = JSON.stringify(v);
        out[key] = JSON.parse(raw.length > 500 ? raw.slice(0, 500) : raw);
      } catch {
        out[key] = String(v).slice(0, 120);
      }
      continue;
    }
    out[key] = String(v).slice(0, 120);
  }
  return out;
}
