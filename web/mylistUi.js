/**
 * Mi lista board, live refresh stream, bulk edit, legacy basket banner.
 */

import { clearNode, el } from "./dom.js?v=1";
import {
  addToMyListApi,
  apiAuthStream,
  dismissLegacyBasket,
  fetchMyListTrends,
  isAuthReady,
  isLoggedIn,
  myListAtCap,
  myListFullMessage,
  myListLimit,
  mylistHas,
  mylistState,
  refreshMyListLiveStreamApi,
  removeFromMyListApi,
  removeManyFromMyListApi,
  runLegacyBasketImport,
  scoreMylistRows,
  stageLegacyBasketIfAny,
  updateMylistBadge,
} from "./mylist.js?v=29";
import {
  alertsState,
  loadAlertsState,
  maybeShowWelcome,
  renderAlertsCard,
  welcomeState,
} from "./alertsUi.js?v=1";
import { postAlertsAction, setManyProductAlerts } from "./push.js?v=18";
import {
  asuncionDay,
  changePill,
  formatChartDay,
  groupTrends,
  openTrendChart,
  periodDelta,
  periodPill,
  sparkline,
  storeBadge,
  trendDelta,
} from "./mercadoStats.js?v=1";

/** @type {any} */
let els;
/** @type {any} */
let state;
/** @type {(name: string, opts?: object) => void} */
let showView;
/** @type {(slug: string, opts?: object) => void|Promise<void>} */
let openProduct;
/** @type {(gs: number) => string} */
let formatGs;
/** @type {Record<string, string>} */
let STORE_LABELS;
/** @type {() => void} */
let syncProductBasketButton;
/** @type {() => boolean} */
let hasPersistedAuthHint;

/**
 * @param {Record<string, any>} deps
 */
export function initMyListUi(deps) {
  els = deps.els;
  state = deps.state;
  showView = deps.showView;
  openProduct = deps.openProduct;
  formatGs = deps.formatGs;
  STORE_LABELS = deps.STORE_LABELS;
  syncProductBasketButton = deps.syncProductBasketButton;
  hasPersistedAuthHint = deps.hasPersistedAuthHint;
  state.myListSelect = myListSelect;

  els.mylistRange?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".range-tab");
    if (!btn) return;
    const days = Number(btn.getAttribute("data-days")) || 30;
    if (days === mylistState.days) return;
    mylistState.days = days;
    els.mylistRange.querySelectorAll(".range-tab").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    loadMyList(true);
  });

  els.mylistRefresh?.addEventListener("click", () => {
    if (!isLoggedIn() || mylistState.loading || mylistState.refreshing || listRefreshState.running) {
      return;
    }
    refreshMyListLive();
  });

  els.mylistRefreshStop?.addEventListener("click", () => {
    stopMyListRefresh();
  });

}

export function openMyListView() {
  if (state.view !== "mylist") return;

  const ready = isAuthReady();
  const logged = isLoggedIn();
  // First mobile tap often lands before INITIAL_SESSION. A persisted JWT means
  // we should show the Mi lista shell — not bounce to login.
  const likelyLogged = logged || (!ready && hasPersistedAuthHint());

  // Truly logged-out: dedicated login page (never an overlay on this view).
  if (!likelyLogged) {
    showView("login");
    return;
  }

  const hasDomBoard = Boolean(els.mylistList?.childNodes.length);
  const hasMemoryBoard = mylistState.scored.length > 0;
  const panelAlreadyOpen = Boolean(els.mylistPanel && !els.mylistPanel.hidden);

  if (els.mylistRestoring) {
    const hideRestoring = ready || likelyLogged || hasDomBoard || hasMemoryBoard || panelAlreadyOpen;
    if (els.mylistRestoring.hidden !== hideRestoring) {
      els.mylistRestoring.hidden = hideRestoring;
    }
  }
  if (els.mylistPanel && els.mylistPanel.hidden) els.mylistPanel.hidden = false;

  if (logged) {
    // Soft open on every nav tap: never refetch/remount just for switching tabs.
    renderLegacyBasketBanner();
    if (hasDomBoard && (hasMemoryBoard || mylistState.loadedAt)) {
      syncMyListHeroSub();
      return;
    }
    if (hasMemoryBoard) {
      renderMyListBoard(mylistState.scored, mylistState.days);
      syncMyListHeroSub();
      return;
    }
    void loadMyList(false);
  } else {
    // Auth still restoring — keep the panel up with a soft status line.
    if (els.mylistRestoring) els.mylistRestoring.hidden = true;
    if (els.mylistStatus && !hasDomBoard) {
      els.mylistStatus.textContent = "Cargando Mi lista…";
    }
  }
}

/** Sync Actualizar button + status busy UI with mylistState. */
export function syncMyListRefreshButton() {
  if (!els.mylistRefresh) return;
  const busy = Boolean(mylistState.refreshing) || Boolean(listRefreshState.running);
  const disabled = Boolean(mylistState.loading || mylistState.refreshing || listRefreshState.running);
  els.mylistRefresh.disabled = disabled;
  els.mylistRefresh.classList.toggle("is-busy", busy);
  els.mylistRefresh.setAttribute("aria-busy", busy ? "true" : "false");
  const label = els.mylistRefresh.querySelector(".mylist-refresh-label");
  if (label) label.textContent = busy ? "Actualizando…" : "Actualizar";
  if (els.mylistStatus) {
    els.mylistStatus.classList.toggle("is-refreshing", busy);
  }
}

/** Keep Mi lista hero subtitle in sync with the user's list cap. */
export function syncMyListHeroSub() {
  const sub = document.querySelector("#mylist-panel .hero-sub");
  if (!sub) return;
  const lim = myListLimit(alertsState.subscription);
  sub.textContent = `Hasta ${lim} productos · precios del mercado · editable`;
}

/** In-app prompt for pre-auth localStorage basket (replaces window.confirm). */
export function renderLegacyBasketBanner() {
  const host = els.mylistLegacyBanner;
  if (!host) return;
  const pending = mylistState.legacyPending;
  const n = Array.isArray(pending) ? pending.length : 0;
  if (!n || !isLoggedIn()) {
    host.hidden = true;
    clearNode(host);
    return;
  }
  clearNode(host);
  host.hidden = false;
  host.appendChild(
    el("p", {
      className: "mylist-legacy-text",
      text: `Tenés ${n} producto(s) en una lista anterior de este navegador.`,
    }),
  );
  const actions = el("div", { className: "mylist-legacy-actions" });
  const importBtn = el("button", {
    type: "button",
    className: "primary",
    text: "Importar a Mi lista",
    onClick: async () => {
      importBtn.disabled = true;
      dismissBtn.disabled = true;
      try {
        const imported = await runLegacyBasketImport(addToMyListApi);
        renderLegacyBasketBanner();
        await loadMyList(true);
        if (els.mylistStatus) {
          els.mylistStatus.textContent = imported
            ? `Importaste ${imported} producto(s) de la lista anterior.`
            : "No se pudo importar la lista anterior.";
        }
      } catch (e) {
        importBtn.disabled = false;
        dismissBtn.disabled = false;
        if (els.mylistStatus) {
          els.mylistStatus.textContent = e?.message || "No se pudo importar.";
        }
      }
    },
  });
  const dismissBtn = el("button", {
    type: "button",
    className: "ghost",
    text: "Descartar",
    onClick: () => {
      dismissLegacyBasket();
      renderLegacyBasketBanner();
    },
  });
  actions.appendChild(importBtn);
  actions.appendChild(dismissBtn);
  host.appendChild(actions);
}

/** Fingerprint alert toggles so we only remount the board when prefs change. */
function myListAlertPrefsKey() {
  const access = Boolean(alertsState.subscription?.has_access);
  const parts = [];
  for (const [id, on] of alertsState.productPrefs.entries()) {
    parts.push(`${id}:${on === false ? 0 : 1}`);
  }
  parts.sort();
  return `${access}|${parts.join(",")}`;
}

let myListBoardPrefsKey = "";

export function syncMyListStatusLine() {
  if (!els.mylistStatus || mylistState.refreshing) return;
  const lim = myListLimit(alertsState.subscription);
  const n = mylistState.scored.length;
  const days = mylistState.days;
  if (!n) {
    els.mylistStatus.textContent = `Mi lista está vacía · hasta ${lim} productos. Buscá uno y agregalo.`;
  } else if (n >= lim) {
    els.mylistStatus.textContent = `${n}/${lim} productos (tope) · ${days} días`;
  } else {
    els.mylistStatus.textContent = `${n}/${lim} productos · ${days} días`;
  }
}

/** In-flight first/forced load so warm-up + nav can await the same fetch. */
let myListLoadPromise = null;

export async function loadMyList(force = false) {
  if (!isLoggedIn()) {
    openMyListView();
    return;
  }
  if (mylistState.loading && myListLoadPromise) {
    await myListLoadPromise;
    if (!force) return;
  }
  const hasDomBoard = Boolean(els.mylistList?.childNodes.length);
  const hasBoard =
    (mylistState.scored.length > 0 || Boolean(mylistState.loadedAt)) && hasDomBoard;
  // Navigation must never remount a painted board. Only Actualizar / range / mutations use force.
  if (!force && hasBoard) {
    syncMyListHeroSub();
    return;
  }
  mylistState.loading = true;
  syncMyListRefreshButton();
  // Keep the existing board visible while refreshing — only show «Cargando…» on first paint.
  if (els.mylistStatus && !mylistState.refreshing && !hasBoard) {
    els.mylistStatus.textContent = "Cargando Mi lista…";
  }
  myListLoadPromise = (async () => {
    try {
      const { days, rows } = await fetchMyListTrends(mylistState.days);
      const scored = scoreMylistRows(rows, groupTrends, trendDelta, periodDelta);
      mylistState.scored = scored;
      mylistState.loadedAt = Date.now();
      renderMyListBoard(scored, days);
      myListBoardPrefsKey = myListAlertPrefsKey();
      void loadAlertsState(false).then(() => {
        // Re-render toggles only when alert prefs / access actually changed.
        syncMyListHeroSub();
        syncProductBasketButton();
        const nextKey = myListAlertPrefsKey();
        if (nextKey !== myListBoardPrefsKey) {
          myListBoardPrefsKey = nextKey;
          renderMyListBoard(mylistState.scored, mylistState.days);
        }
        syncMyListStatusLine();
      });
      syncMyListStatusLine();
      syncProductBasketButton();
      syncMyListHeroSub();
      if (welcomeState.pendingAutoShow) {
        welcomeState.pendingAutoShow = false;
        maybeShowWelcome();
      }
    } catch (err) {
      if (els.mylistStatus) {
        els.mylistStatus.textContent = err.message || "No se pudo cargar Mi lista.";
      }
      if (err?.status === 401 || err?.code === "auth_required") {
        mylistState.session = null;
        openMyListView();
      }
    } finally {
      mylistState.loading = false;
      myListLoadPromise = null;
      syncMyListRefreshButton();
    }
  })();
  await myListLoadPromise;
}

/* ——— Mi lista «Actualizar»: per-product install-style progress (same UX as Admin) ———
 * Worker streams NDJSON from /api/me/list/refresh-stream. Fresh items emit
 * item_cached (no scrape); stale ones scrape via softRefreshListProduct.
 */
const listRefreshState = {
  running: false,
  /** @type {AbortController|null} */
  abort: null,
  cancelled: false,
  /** @type {Set<string>} */
  attempted: new Set(),
  done: 0,
  total: 0,
  ok: 0,
  cached: 0,
  failed: 0,
};

const LIST_REFRESH_MAX_CHUNKS = 20;

function setListRefreshStep(text) {
  if (els.mylistRefreshStep) els.mylistRefreshStep.textContent = text;
  if (els.mylistStatus && listRefreshState.running) {
    els.mylistStatus.textContent = text;
  }
}

/**
 * @param {"idle"|"running"|"done"|"error"} phase
 */
function setListRefreshPhase(phase) {
  const panel = els.mylistRefreshPanel;
  if (!panel) return;
  panel.hidden = phase === "idle";
  panel.classList.toggle("is-running", phase === "running");
  panel.classList.toggle("is-done", phase === "done");
  panel.classList.toggle("is-error", phase === "error");
  if (els.mylistRefreshStop) els.mylistRefreshStop.hidden = phase !== "running";
}

function syncListRefreshBar() {
  const { done, total } = listRefreshState;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  if (els.mylistRefreshFill) els.mylistRefreshFill.style.width = `${pct}%`;
  if (els.mylistRefreshPct) els.mylistRefreshPct.textContent = `${pct}%`;
  if (els.mylistRefreshCount) els.mylistRefreshCount.textContent = `${done} / ${total}`;
  els.mylistRefreshTrack?.setAttribute("aria-valuenow", String(pct));
}

/**
 * @param {string} text
 * @param {boolean} ok
 */
function pushListRefreshLog(text, ok) {
  const list = els.mylistRefreshLog;
  if (!list) return;
  list.appendChild(el("li", { className: ok ? "" : "is-fail", text }));
  while (list.childElementCount > 6) list.removeChild(list.firstChild);
}

function resetListRefreshUi() {
  listRefreshState.attempted.clear();
  listRefreshState.done = 0;
  listRefreshState.total = 0;
  listRefreshState.ok = 0;
  listRefreshState.cached = 0;
  listRefreshState.failed = 0;
  listRefreshState.cancelled = false;
  if (els.mylistRefreshLog) clearNode(els.mylistRefreshLog);
  setListRefreshPhase("running");
  syncListRefreshBar();
  setListRefreshStep("Preparando actualización…");
}

/**
 * @param {Response} res
 * @returns {Promise<Record<string, any>|null>}
 */
async function consumeListRefreshStream(res) {
  const reader = res.body?.getReader();
  if (!reader) throw new Error("El navegador no pudo leer el progreso.");
  const decoder = new TextDecoder();
  let buffer = "";
  /** @type {Record<string, any>|null} */
  let summary = null;

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const raw = line.trim();
      if (!raw) continue;
      /** @type {Record<string, any>} */
      let ev;
      try {
        ev = JSON.parse(raw);
      } catch {
        continue;
      }
      if (ev.type === "plan") {
        listRefreshState.total = Math.max(
          listRefreshState.total,
          Number(ev.total) || listRefreshState.done + (Number(ev.pending) || 0),
        );
        syncListRefreshBar();
        if (!listRefreshState.total) {
          setListRefreshStep("Revisando precios de tu lista…");
        }
      } else if (ev.type === "item_start") {
        listRefreshState.attempted.add(String(ev.slug || ""));
        const position = listRefreshState.done + 1;
        setListRefreshStep(
          `Revisando «${ev.name || ev.slug}»… (${position}/${listRefreshState.total || position})`,
        );
      } else if (ev.type === "item_cached") {
        listRefreshState.done += 1;
        listRefreshState.cached += 1;
        if (listRefreshState.total < listRefreshState.done) {
          listRefreshState.total = listRefreshState.done;
        }
        const why =
          ev.status === "busy"
            ? "en actualización por otro usuario"
            : "ya al día (caché de hoy)";
        pushListRefreshLog(`${ev.name || ev.slug}: ${why}`, true);
        syncListRefreshBar();
      } else if (ev.type === "item_done") {
        listRefreshState.done += 1;
        if (listRefreshState.total < listRefreshState.done) {
          listRefreshState.total = listRefreshState.done;
        }
        if (ev.ok) {
          listRefreshState.ok += 1;
          const store = STORE_LABELS[ev.best_store_id] || ev.best_store_id || "—";
          const price =
            ev.best_price_gs != null ? ` · ${formatGs(ev.best_price_gs)} en ${store}` : "";
          pushListRefreshLog(`${ev.name || ev.slug}: ${ev.offers} súper(s)${price}`, true);
        } else {
          listRefreshState.failed += 1;
          const why = ev.status === "no_offers" ? "sin ofertas hoy" : "no se pudo actualizar";
          pushListRefreshLog(`${ev.name || ev.slug}: ${why}`, false);
        }
        syncListRefreshBar();
      } else if (ev.type === "stage" && ev.stage === "snapshot") {
        setListRefreshStep("Guardando precios del día…");
      } else if (ev.type === "error") {
        throw new Error(ev.error || "No se pudieron actualizar los precios.");
      } else if (ev.type === "done") {
        summary = ev;
      }
    }
  }
  return summary;
}

/**
 * Live scrape for list products (Actualizar) with install-style progress,
 * then reload the board. Reuses cache when prices are already fresh today.
 */
export async function refreshMyListLive() {
  if (!isLoggedIn() || mylistState.loading || mylistState.refreshing) return;
  if (listRefreshState.running) return;

  listRefreshState.running = true;
  listRefreshState.abort = new AbortController();
  mylistState.refreshing = true;
  mylistState.loading = true;
  syncMyListRefreshButton();
  resetListRefreshUi();

  try {
    let chunks = 0;
    for (;;) {
      chunks += 1;
      const before = listRefreshState.done;
      let res;
      try {
        res = await refreshMyListLiveStreamApi({
          limit: 4,
          skip: [...listRefreshState.attempted].slice(-80),
          signal: listRefreshState.abort.signal,
        });
      } catch (err) {
        if (err?.code === "auth_required" || err?.status === 401) throw err;
        if (listRefreshState.cancelled || err?.name === "AbortError") break;
        throw err;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        if (res.status === 429) {
          throw new Error(
            data.error || "Demasiadas actualizaciones. Esperá un minuto.",
          );
        }
        throw new Error(data.error || "No se pudieron actualizar los precios.");
      }
      const summary = await consumeListRefreshStream(res);
      if (listRefreshState.cancelled) break;
      const remaining = Number(summary?.remaining) || 0;
      const progressed = listRefreshState.done > before;
      if (!remaining || !progressed || chunks >= LIST_REFRESH_MAX_CHUNKS) break;
    }

    if (listRefreshState.cancelled) {
      setListRefreshPhase("idle");
      if (els.mylistStatus) {
        els.mylistStatus.textContent = `Actualización detenida: ${listRefreshState.ok} actualizado(s) · ${listRefreshState.cached} en caché.`;
      }
      mylistState.loading = false;
      await loadMyList(true).catch(() => {});
      return;
    }

    setListRefreshStep("Actualizando tu lista…");
    listRefreshState.total = Math.max(listRefreshState.total, listRefreshState.done);
    syncListRefreshBar();
    mylistState.loading = false;
    await loadMyList(true);

    const { ok, cached, failed, done } = listRefreshState;
    let finalStep;
    if (!done) {
      finalStep = "Tu lista está vacía: agregá un producto para actualizar precios.";
    } else if (!ok && cached && !failed) {
      finalStep = `Todo al día: ${cached} producto(s) reutilizados de la caché de hoy.`;
    } else if (failed) {
      finalStep = `Listo: ${ok} actualizado(s) · ${cached} en caché · ${failed} sin ofertas.`;
    } else if (cached && ok) {
      finalStep = `Listo: ${ok} actualizado(s) · ${cached} ya estaban al día.`;
    } else if (ok) {
      finalStep = `Listo: ${ok} producto(s) actualizados.`;
    } else {
      finalStep = `Listo: ${cached} producto(s) ya al día.`;
    }
    if (!done || (!ok && cached && !failed)) {
      if (els.mylistRefreshFill) els.mylistRefreshFill.style.width = "100%";
      if (els.mylistRefreshPct) els.mylistRefreshPct.textContent = "100%";
      els.mylistRefreshTrack?.setAttribute("aria-valuenow", "100");
    }
    setListRefreshPhase("done");
    setListRefreshStep(finalStep);
    if (els.mylistStatus) els.mylistStatus.textContent = finalStep;
  } catch (err) {
    if (listRefreshState.cancelled || err?.name === "AbortError") {
      setListRefreshPhase("idle");
      if (els.mylistStatus) {
        els.mylistStatus.textContent = `Actualización detenida: ${listRefreshState.ok} actualizado(s).`;
      }
    } else {
      const msg = err?.message || "No se pudieron actualizar los precios.";
      setListRefreshPhase("error");
      setListRefreshStep(msg);
      if (els.mylistStatus) els.mylistStatus.textContent = msg;
    }
    if (err?.status === 401 || err?.code === "auth_required") {
      mylistState.session = null;
      openMyListView();
    }
  } finally {
    listRefreshState.running = false;
    listRefreshState.abort = null;
    mylistState.refreshing = false;
    mylistState.loading = false;
    syncMyListRefreshButton();
  }
}

export function stopMyListRefresh() {
  if (!listRefreshState.running) return;
  listRefreshState.cancelled = true;
  setListRefreshStep("Deteniendo…");
  listRefreshState.abort?.abort();
}

/** Multi-select on Mi lista for bulk remove / alert toggle. */
const myListSelect = {
  active: false,
  busy: false,
  /** @type {Set<string>} */
  selected: new Set(),
};

export function clearMyListSelection() {
  myListSelect.active = false;
  myListSelect.busy = false;
  myListSelect.selected.clear();
  if (state) state.myListSelect = myListSelect;
}

function syncMyListStatusAfterEdit(days) {
  if (!els.mylistStatus) return;
  const lim = myListLimit(alertsState.subscription);
  const n = mylistState.scored.length;
  if (!n) {
    els.mylistStatus.textContent = `Mi lista está vacía · hasta ${lim} productos. Buscá uno y agregalo.`;
  } else if (n >= lim) {
    els.mylistStatus.textContent = `${n}/${lim} productos (tope) · ${days} días · actualizado`;
  } else {
    els.mylistStatus.textContent = `${n}/${lim} productos · ${days} días · actualizado`;
  }
}

/**
 * @param {boolean} enabled
 */
async function bulkSetSelectedAlerts(enabled) {
  const ids = [...myListSelect.selected].filter(Boolean);
  if (!ids.length || myListSelect.busy) return;
  if (!alertsState.subscription?.has_access) {
    if (els.mylistStatus) {
      els.mylistStatus.textContent = "Activá la prueba o Pro para gestionar alertas.";
    }
    return;
  }
  myListSelect.busy = true;
  renderMyListBoard(mylistState.scored, mylistState.days);
  try {
    const res = await setManyProductAlerts(ids, enabled);
    const updated = Number(res?.updated) || ids.length;
    const fail = Number(res?.failed) || 0;
    for (const pid of ids) alertsState.productPrefs.set(pid, enabled);
    myListSelect.busy = false;
    myListSelect.selected.clear();
    myListSelect.active = false;
    renderMyListBoard(mylistState.scored, mylistState.days);
    renderAlertsCard();
    if (els.mylistStatus) {
      const verb = enabled ? "activadas" : "desactivadas";
      els.mylistStatus.textContent =
        fail > 0
          ? `Alertas ${verb}: ${updated} ok · ${fail} con error.`
          : `Alertas ${verb} en ${updated} producto(s).`;
    }
  } catch (e) {
    myListSelect.busy = false;
    renderMyListBoard(mylistState.scored, mylistState.days);
    if (els.mylistStatus) {
      els.mylistStatus.textContent = e?.message || "No se pudieron actualizar las alertas.";
    }
  }
}

async function bulkRemoveSelected() {
  const ids = [...myListSelect.selected].filter(Boolean);
  if (!ids.length || myListSelect.busy) return;
  const okConfirm = window.confirm(
    ids.length === 1
      ? "¿Quitar el producto elegido de Mi lista?"
      : `¿Quitar ${ids.length} productos de Mi lista?`,
  );
  if (!okConfirm) return;
  myListSelect.busy = true;
  renderMyListBoard(mylistState.scored, mylistState.days);
  const items = ids.map((pid) => {
    const row = (mylistState.scored || []).find((s) => {
      const id = String(s?.g?.product_id || s?.g?.id || "");
      return id === pid;
    });
    return { productId: pid, slug: row?.g?.slug || null };
  });
  try {
    const res = await removeManyFromMyListApi(items);
    for (const pid of ids) alertsState.productPrefs.delete(pid);
    const ok = Number(res?.removed) || ids.length;
    const fail = Number(res?.failed) || 0;
    myListSelect.busy = false;
    myListSelect.selected.clear();
    myListSelect.active = false;
    renderMyListBoard(mylistState.scored, mylistState.days);
    syncMyListStatusAfterEdit(mylistState.days);
    syncProductBasketButton();
    syncMyListHeroSub();
    if (els.mylistStatus) {
      els.mylistStatus.textContent =
        fail > 0
          ? `Quitados ${ok} · ${fail} con error.`
          : `Se quitaron ${ok} producto(s) de Mi lista.`;
    }
  } catch (e) {
    myListSelect.busy = false;
    renderMyListBoard(mylistState.scored, mylistState.days);
    if (els.mylistStatus) {
      els.mylistStatus.textContent = e?.message || "No se pudieron quitar los productos.";
    }
  }
}

/**
 * @param {Array<{ g: any, d: any, p: any }>} scored
 * @param {number} days
 */
export function renderMyListBoard(scored, days) {
  if (!els.mylistList) return;
  clearNode(els.mylistList);
  if (!scored.length) {
    clearMyListSelection();
    const lim = myListLimit(alertsState.subscription);
    els.mylistList.appendChild(
      el("p", {
        className: "meta",
        text: `Todavía no hay productos. Compará precios en Inicio y usá «Agregar a Mi lista» (hasta ${lim}).`,
      }),
    );
    return;
  }

  // Drop selections that are no longer on the list.
  for (const id of [...myListSelect.selected]) {
    const still = scored.some((s) => String(s?.g?.product_id || s?.g?.id || "") === id);
    if (!still) myListSelect.selected.delete(id);
  }

  const access = Boolean(alertsState.subscription?.has_access);
  const selecting = myListSelect.active;
  const selectedCount = myListSelect.selected.size;

  els.mylistList.appendChild(
    el("div", { className: "mylist-board-head" }, [
      el("h2", { className: "section-title", text: "Tus productos" }),
      el("button", {
        type: "button",
        className: "ghost mylist-select-toggle",
        text: selecting ? "Cancelar" : "Seleccionar",
        disabled: myListSelect.busy,
        onClick: () => {
          myListSelect.active = !myListSelect.active;
          if (!myListSelect.active) myListSelect.selected.clear();
          renderMyListBoard(mylistState.scored, days);
        },
      }),
    ]),
  );

  if (selecting) {
    const allIds = scored
      .map((s) => String(s?.g?.product_id || s?.g?.id || ""))
      .filter(Boolean);
    const allSelected = allIds.length > 0 && allIds.every((id) => myListSelect.selected.has(id));
    els.mylistList.appendChild(
      el("div", { className: "mylist-bulk-bar", "aria-label": "Acciones sobre la selección" }, [
        el("button", {
          type: "button",
          className: "ghost",
          text: allSelected ? "Ninguno" : "Todos",
          disabled: myListSelect.busy || !allIds.length,
          onClick: () => {
            if (allSelected) myListSelect.selected.clear();
            else allIds.forEach((id) => myListSelect.selected.add(id));
            renderMyListBoard(mylistState.scored, days);
          },
        }),
        el("span", {
          className: "mylist-bulk-count meta",
          text: selectedCount
            ? `${selectedCount} elegido${selectedCount === 1 ? "" : "s"}`
            : "Elegí productos",
        }),
        ...(access
          ? [
              el("button", {
                type: "button",
                className: "ghost",
                text: "Alertas off",
                disabled: myListSelect.busy || !selectedCount,
                title: "Desactivar alerta en los elegidos",
                onClick: () => void bulkSetSelectedAlerts(false),
              }),
              el("button", {
                type: "button",
                className: "ghost",
                text: "Alertas on",
                disabled: myListSelect.busy || !selectedCount,
                title: "Activar alerta en los elegidos",
                onClick: () => void bulkSetSelectedAlerts(true),
              }),
            ]
          : []),
        el("button", {
          type: "button",
          className: "primary",
          text: myListSelect.busy ? "Trabajando…" : "Quitar",
          disabled: myListSelect.busy || !selectedCount,
          onClick: () => void bulkRemoveSelected(),
        }),
      ]),
    );
  }

  const head = el("div", { className: "market-row market-head" }, [
    el("span", { className: "market-name", text: selecting ? "Elegir · Producto" : "Producto" }),
    el("span", { className: "market-price", text: "Precio" }),
    el("span", { className: "market-change", text: "Día" }),
    el("span", { className: "market-change market-period", text: `${days}D` }),
    el("span", { className: "market-updated", text: "Act." }),
    el("span", { className: "market-spark", text: "Tendencia" }),
    el("span", { className: "market-actions", text: selecting ? "" : "" }),
  ]);
  const board = el(
    "div",
    {
      className: `market market--with-actions${selecting ? " market--selecting" : ""}`,
    },
    [head],
  );

  for (const { g, d, p } of scored) {
    const store = d.last
      ? storeBadge(d.last.store_id, d.last.store_name)
      : el("span", { className: "meta", text: "—" });
    const updatedDay = g.updated_at ? asuncionDay(g.updated_at) : null;
    const openItem = () => {
      if (g.slug) openProduct(g.slug, { back: "mylist", name: g.name });
    };
    const pid = String(g.product_id || g.id || "");
    const isSelected = Boolean(pid && myListSelect.selected.has(pid));
    const toggleSelect = () => {
      if (!pid || myListSelect.busy) return;
      if (myListSelect.selected.has(pid)) myListSelect.selected.delete(pid);
      else myListSelect.selected.add(pid);
      renderMyListBoard(mylistState.scored, days);
    };
    const alertOn = access && (alertsState.productPrefs.get(pid) !== false);
    const alertBtn = el("button", {
      type: "button",
      className: `ghost market-alert-btn${alertOn ? " is-on" : ""}`,
      text: alertOn ? "Alerta on" : "Alerta",
      title: access
        ? `Activar/desactivar alerta para ${g.name}`
        : "Activá la prueba de alertas para notificar cambios",
      "aria-pressed": alertOn ? "true" : "false",
      disabled: !access || !pid,
      onClick: async (ev) => {
        ev.stopPropagation();
        if (!access || !pid) return;
        const next = !alertOn;
        alertBtn.disabled = true;
        try {
          await postAlertsAction("set_product", { product_id: pid, enabled: next });
          alertsState.productPrefs.set(pid, next);
          renderMyListBoard(mylistState.scored, days);
          renderAlertsCard();
        } catch (e) {
          alertsState.hint = e?.message || "No se pudo cambiar la alerta.";
          renderAlertsCard();
          alertBtn.disabled = false;
        }
      },
    });
    const removeBtn = el("button", {
      type: "button",
      className: "ghost market-remove",
      text: "Quitar",
      title: `Quitar ${g.name} de Mi lista`,
      "aria-label": `Quitar ${g.name} de Mi lista`,
      onClick: async (ev) => {
        ev.stopPropagation();
        if (!pid) return;
        const ok = window.confirm(`¿Quitar «${g.name}» de Mi lista?`);
        if (!ok) return;
        removeBtn.disabled = true;
        try {
          await removeFromMyListApi(String(pid), g.slug || null);
          alertsState.productPrefs.delete(pid);
          myListSelect.selected.delete(pid);
          renderMyListBoard(mylistState.scored, days);
          syncMyListStatusAfterEdit(days);
          syncProductBasketButton();
          syncMyListHeroSub();
        } catch (e) {
          removeBtn.disabled = false;
          if (els.mylistStatus) els.mylistStatus.textContent = e?.message || "No se pudo quitar.";
        }
      },
    });
    const check = selecting
      ? el("input", {
          type: "checkbox",
          className: "mylist-row-check",
          checked: isSelected,
          disabled: myListSelect.busy || !pid,
          "aria-label": `Elegir ${g.name}`,
          onClick: (ev) => ev.stopPropagation(),
          onChange: (ev) => {
            ev.stopPropagation();
            if (!pid || myListSelect.busy) return;
            if (ev.target.checked) myListSelect.selected.add(pid);
            else myListSelect.selected.delete(pid);
            renderMyListBoard(mylistState.scored, days);
          },
        })
      : null;
    const row = el(
      "div",
      {
        className: `market-row market-row--link${isSelected ? " is-selected" : ""}${
          selecting ? " market-row--selecting" : ""
        }`,
        role: "button",
        tabindex: "0",
        "aria-label": selecting
          ? `${isSelected ? "Quitar de" : "Agregar a"} la selección: ${g.name}`
          : `Ver precios de ${g.name}`,
        onClick: selecting ? toggleSelect : openItem,
        onKeydown: (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            if (selecting) toggleSelect();
            else openItem();
          }
        },
      },
      [
        el("div", { className: "market-name" }, [
          ...(check ? [check] : []),
          el("span", { className: "market-title", text: g.name }),
          el("span", { className: "market-sub" }, [
            el("span", { className: "market-sub-main" }, ["más barato en ", store]),
          ]),
        ]),
        el("span", {
          className: `market-price price-${d.dir}`,
          text: d.last ? formatGs(d.last.price) : "—",
        }),
        el("span", { className: "market-change" }, [changePill(d)]),
        el("span", { className: "market-change market-period" }, [periodPill(p, days)]),
        el("span", {
          className: "market-updated",
          text: updatedDay ? formatChartDay(updatedDay) : "—",
          title: updatedDay ? `Última actualización de precio: ${updatedDay}` : undefined,
        }),
        el("span", { className: "market-spark" }, [
          el(
            "button",
            {
              type: "button",
              className: "market-spark-btn",
              title: "Ver gráfico de precios",
              "aria-label": `Ver evolución del precio de ${g.name}`,
              disabled: selecting,
              onClick: (ev) => {
                ev.stopPropagation();
                if (selecting) return;
                openTrendChart(g);
              },
            },
            [sparkline(g.series, p.dir)],
          ),
        ]),
        el(
          "span",
          { className: "market-actions", onClick: (ev) => ev.stopPropagation() },
          selecting ? [] : [alertBtn, removeBtn],
        ),
      ],
    );
    board.appendChild(row);
  }
  els.mylistList.appendChild(board);
}


export async function flushPendingAdd() {
  const pending = mylistState.pendingAdd;
  if (!pending || !isLoggedIn()) return;
  if (myListAtCap(alertsState.subscription)) {
    mylistState.pendingAdd = null;
    const msg = myListFullMessage(alertsState.subscription);
    if (els.mylistStatus) els.mylistStatus.textContent = msg;
    if (els.searchStatus) els.searchStatus.textContent = msg;
    return;
  }
  mylistState.pendingAdd = null;
  try {
    const data = await addToMyListApi(pending);
    markAddedToList(els.searchStatus, pending.name, null);
    await loadMyList(true);
    if (data?.already && els.mylistStatus) {
      els.mylistStatus.textContent = "Ese producto ya estaba en Mi lista.";
    }
  } catch (e) {
    if (els.mylistStatus) els.mylistStatus.textContent = e?.message || "No se pudo agregar.";
  }
}
