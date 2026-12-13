/**
 * Background Mercado refresh ("Segundo plano").
 *
 * The admin sets a KV flag; every 15-min alerts-dispatch cron tick picks it up
 * and chunk-processes the market products still missing today's live prices
 * (same `refreshMarketProductsToday` engine as the interactive streaming run),
 * so the Admin tab does not need to stay open. When nothing is pending the
 * run finishes and the admin gets a Web Push via the admin_test outbox path.
 */

import { rpc } from "./supabase.js";
import { invalidateTrendsCache } from "./searchCache.js";
import {
  asuncionDateString,
  pendingMarketProductsToday,
  refreshMarketProductsToday,
} from "./listRefresh.js";
import { enqueueAdminPushTest, HARD_ADMIN_EMAIL } from "./admin.js";
import { dispatchClaimedNotificationItems } from "./outbox.js";

/** KV key (SEARCH_CACHE) holding the background run state. */
export const MARKET_BG_KV_KEY = "admin:mercado-refresh-bg";
/** Products scraped per cron tick (Worker subrequest budget, like streaming). */
export const MARKET_BG_BATCH = 4;
/** Keep finished-run state visible in Admin for a few days. */
const MARKET_BG_TTL_SEC = 3 * 24 * 3600;
/** Cap the skip list like the streaming client does. */
const MARKET_BG_MAX_SKIP = 300;

/**
 * Normalize whatever is stored in KV to a well-typed state object.
 * @param {any} raw
 */
export function shapeMarketBgState(raw) {
  const s = raw && typeof raw === "object" ? raw : null;
  if (!s) return null;
  const status = String(s.status || "");
  if (!["pending", "running", "done", "cancelled", "error"].includes(status)) {
    return null;
  }
  return {
    status,
    day: String(s.day || ""),
    requested_at: s.requested_at || null,
    updated_at: s.updated_at || null,
    last_tick_at: s.last_tick_at || null,
    finished_at: s.finished_at || null,
    attempted: Array.isArray(s.attempted)
      ? s.attempted.map((x) => String(x)).slice(-MARKET_BG_MAX_SKIP)
      : [],
    done: Number(s.done) || 0,
    ok: Number(s.ok) || 0,
    failed: Number(s.failed) || 0,
    total: Number(s.total) || 0,
    pending: Number(s.pending) || 0,
    notified: Boolean(s.notified),
    error: s.error ? String(s.error).slice(0, 160) : null,
  };
}

/** Public projection for the Admin UI (no slug list). */
export function marketBgStatePublic(state) {
  if (!state) return null;
  const { attempted, ...rest } = state;
  return rest;
}

/**
 * @param {Record<string, any>} env
 */
export async function readMarketBgState(env) {
  const kv = env.SEARCH_CACHE;
  if (!kv?.get) return null;
  try {
    const raw = await kv.get(MARKET_BG_KV_KEY);
    return raw ? shapeMarketBgState(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/**
 * @param {Record<string, any>} env
 * @param {Record<string, any>} state
 */
async function writeMarketBgState(env, state) {
  const kv = env.SEARCH_CACHE;
  if (!kv?.put) return;
  await kv
    .put(MARKET_BG_KV_KEY, JSON.stringify(state), {
      expirationTtl: MARKET_BG_TTL_SEC,
    })
    .catch(() => {});
}

/**
 * Admin action: start (or restart) a background run. Computes today's pending
 * count so the UI can show the workload immediately.
 * @param {Record<string, any>} env
 */
export async function startMarketBgRun(env) {
  const now = new Date().toISOString();
  const { total, pending } = await pendingMarketProductsToday(env);
  const state = {
    status: pending.length ? "pending" : "done",
    day: asuncionDateString(),
    requested_at: now,
    updated_at: now,
    last_tick_at: null,
    finished_at: pending.length ? null : now,
    attempted: [],
    done: 0,
    ok: 0,
    failed: 0,
    total,
    pending: pending.length,
    notified: false,
    error: null,
  };
  await writeMarketBgState(env, state);
  return state;
}

/**
 * Admin action: cancel a pending/running background run.
 * @param {Record<string, any>} env
 */
export async function cancelMarketBgRun(env) {
  const state = await readMarketBgState(env);
  if (!state || (state.status !== "pending" && state.status !== "running")) {
    return state;
  }
  state.status = "cancelled";
  state.finished_at = new Date().toISOString();
  state.updated_at = state.finished_at;
  await writeMarketBgState(env, state);
  return state;
}

/**
 * Whether a background Mercado tick should wipe trends KV.
 * Only at end of the whole run (not every 4-product cron tick).
 * @param {{ done?: number }} stateAfterTick
 * @param {{ remaining: number, attempted: number }} summary
 */
export function marketBgShouldInvalidateTrends(stateAfterTick, summary) {
  const finished = summary.remaining <= 0 || summary.attempted === 0;
  if (!finished) return false;
  return (Number(stateAfterTick?.done) || 0) > 0 || summary.attempted > 0;
}

/**
 * Cron tick: process one chunk of the background run, persist a DB snapshot
 * each tick with progress, invalidate trends KV once when the run finishes,
 * and notify the admin when done. Cheap no-op when no run is pending.
 * @param {Record<string, any>} env
 */
export async function tickMarketBgRun(env) {
  const state = await readMarketBgState(env);
  if (!state || (state.status !== "pending" && state.status !== "running")) {
    return { skipped: true };
  }

  // Day rollover: pending work is always "today's", so retry everything.
  const today = asuncionDateString();
  if (state.day !== today) {
    state.day = today;
    state.attempted = [];
  }
  state.status = "running";

  /** @type {string[]} */
  const attemptedNow = [];
  let summary;
  try {
    summary = await refreshMarketProductsToday(
      env,
      { limit: MARKET_BG_BATCH, skip: state.attempted },
      (ev) => {
        if (ev?.type === "item_start" && ev.slug) attemptedNow.push(String(ev.slug));
      },
    );
  } catch (e) {
    state.status = "error";
    state.error = String(e?.message || e).slice(0, 160);
    state.finished_at = new Date().toISOString();
    state.updated_at = state.finished_at;
    await writeMarketBgState(env, state);
    console.error("market_bg_tick_failed", e?.message || e);
    return { ok: false, error: state.error };
  }

  const now = new Date().toISOString();
  state.attempted = [...state.attempted, ...attemptedNow].slice(-MARKET_BG_MAX_SKIP);
  state.done += summary.attempted;
  state.ok += summary.refreshed;
  state.failed += summary.failed;
  state.total = summary.total;
  state.pending = summary.remaining;
  state.last_tick_at = now;
  state.updated_at = now;

  if (summary.attempted > 0) {
    // Persist partial progress in Postgres so mid-run /api/trends refills
    // (after KV TTL) see fresh snapshots. Do NOT invalidate trends KV every
    // 4-product tick — Free delete quota; TTL + final invalidate is enough.
    await rpc(env, "snapshot_daily_prices", { p_secret: env.CRON_SECRET }).catch((e) =>
      console.error("market_bg_snapshot", e?.message || e),
    );
  }

  const finished = summary.remaining <= 0 || summary.attempted === 0;
  if (finished) {
    state.status = "done";
    state.finished_at = now;
    // One invalidate at end of the whole background run (not per tick).
    if (marketBgShouldInvalidateTrends(state, summary)) {
      await invalidateTrendsCache(env).catch(() => {});
    }
  }
  await writeMarketBgState(env, state);

  if (finished) {
    await notifyAdminMarketBgDone(env, state).catch((e) =>
      console.error("market_bg_notify", e?.message || e),
    );
  }

  console.log(
    `market_bg_tick attempted=${summary.attempted} ok=${summary.refreshed} failed=${summary.failed} remaining=${summary.remaining} status=${state.status}`,
  );
  return { ok: true, ...summary, status: state.status };
}

/**
 * Web Push to the hard admin via the admin_test outbox path (immediate claim).
 * @param {Record<string, any>} env
 * @param {Record<string, any>} state
 */
async function notifyAdminMarketBgDone(env, state) {
  const title = `Actualización de mercado completa: ${state.ok} producto(s)`;
  const body = state.failed
    ? `Segundo plano: ${state.ok} actualizados · ${state.failed} sin ofertas hoy.`
    : `Segundo plano: ${state.ok} producto(s) actualizados.`;
  const enqueued = await enqueueAdminPushTest(env, {
    scope: "user",
    email: HARD_ADMIN_EMAIL,
    title,
    body,
  });
  if (enqueued.ok && enqueued.items.length) {
    await dispatchClaimedNotificationItems(env, enqueued.items);
    state.notified = true;
    state.updated_at = new Date().toISOString();
    await writeMarketBgState(env, state);
  }
}
