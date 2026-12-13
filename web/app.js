/**
 * CanastaPY frontend — no innerHTML with API data; prices come only from /api/*.
 * Search explores related supermarket offers; the user picks what counts.
 * Mi lista requires Supabase Auth (see auth.js / mylist.js).
 */

import {
  addToMyListApi,
  fetchMyListTrends,
  initMylistAuth,
  isLoggedIn,
  myListAtCap,
  myListFullMessage,
  mylistState,
  signOut,
  stageLegacyBasketIfAny,
  updateMylistBadge,
  syncAccountPasswordFieldsActive,
} from "./mylist.js?v=29";
import {
  ensureAuthTurnstile,
  loadTurnstileSitekey,
  mountSupportTurnstile,
  readSupportTurnstileToken,
  resetSupportTurnstile,
  watchAuthTurnstile,
  warmTurnstile,
} from "./turnstile.js?v=12";
import { disablePushOnThisDevice } from "./push.js?v=18";
import { clearNode, el } from "./dom.js?v=1";
import {
  initAdminPanelUi,
  isAdminSession,
  openAdminPanelIfNeeded,
  setAdminStatus,
  syncAdminChrome,
} from "./admin.js?v=1";
import {
  applyCompareBoot,
  hideExplore,
  initExploreCompare,
  maybeOpenPendingCompare,
  renderCachedAsExploreItems,
  renderExplore,
  shareCurrentComparison,
  showExploreSkeletons,
  syncCompareToUrl,
  syncSearchQueryToUrl,
} from "./exploreCompare.js?v=1";
import {
  hideReceiptsCard,
  initReceiptsUi,
  refreshReceiptsCard,
} from "./receiptsUi.js?v=2";
import {
  changePill,
  formatChartDay,
  groupTrends,
  homeMoversViewportOk,
  initMercadoStats,
  loadHomeMovers,
  loadStats,
  openTrendChart,
  periodDelta,
  periodPill,
  refreshMercadoFromAdmin,
  renderStatsList,
  sparkline,
  statsState,
  stopMercadoRefreshFromAdmin,
  storeBadge,
  trendDelta,
} from "./mercadoStats.js?v=3";
import {
  alertsState,
  closeWelcomeModal,
  initAlertsUi,
  loadAlertsState,
  maybeShowWelcome,
  maybeVerifyAlertsPaymentFromUrl,
  openAlertsFeedView,
  renderAlertsCard,
  syncAccountPlansCard,
  syncPremiumChrome,
  updateAlertsNav,
  welcomeState,
  WELCOME_SEEN_SESSION_KEY,
} from "./alertsUi.js?v=1";
import {
  clearMyListSelection,
  flushPendingAdd,
  initMyListUi,
  loadMyList,
  openMyListView,
  renderLegacyBasketBanner,
  renderMyListBoard,
} from "./mylistUi.js?v=2";
import { closeSuggest, initSearchUi } from "./searchUi.js?v=4";
import {
  initProductUi,
  openProduct,
  syncProductBasketButton,
} from "./productUi.js?v=1";
import { bootDisclaimerGate, isDisclaimerOpen } from "./disclaimerGate.js?v=3";
import { enableInstallPrompt, syncLoginInstallUi } from "./installPrompt.js?v=2";

/**
 * Mobile zoom lock for Chrome (Android + iOS) and Safari.
 * Viewport meta alone is ignored/ineffective on modern mobile browsers.
 * Does not block single-finger scroll or horizontal rails (only multi-touch).
 */
function installMobileZoomLock() {
  if (typeof window === "undefined" || window.__canastaZoomLock) return;
  window.__canastaZoomLock = true;

  const opts = { passive: false, capture: true };
  const viewportContent =
    "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover";

  const isCoarseMobile = () => {
    try {
      if (window.matchMedia("(pointer: coarse)").matches) return true;
      if (window.matchMedia("(hover: none) and (max-width: 900px)").matches) return true;
    } catch {
      /* ignore */
    }
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  };

  const reinstateViewport = () => {
    const meta = document.querySelector('meta[name="viewport"]');
    if (meta) meta.setAttribute("content", viewportContent);
  };

  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(type, (e) => e.preventDefault(), opts);
  }

  const disclaimerReading = () =>
    Boolean(
      document.body?.classList?.contains("disclaimer-gate-reading") ||
        document.documentElement?.classList?.contains("disclaimer-reading"),
    );

  // Chrome needs multi-touch blocked on touchstart + touchmove (passive: false).
  // Never interfere with single-finger pan — especially while reading the legal text.
  const blockMultiTouch = (e) => {
    if (disclaimerReading()) return;
    if (e.touches && e.touches.length > 1) e.preventDefault();
  };
  document.addEventListener("touchstart", blockMultiTouch, opts);
  document.addEventListener("touchmove", blockMultiTouch, opts);

  let lastTouchEnd = 0;
  document.addEventListener(
    "touchend",
    (e) => {
      if (disclaimerReading()) return;
      const now = Date.now();
      if (now - lastTouchEnd <= 300) e.preventDefault();
      lastTouchEnd = now;
    },
    opts,
  );

  // Ctrl+wheel pinch (Chromium) on mobile / coarse pointers only — leave desktop alone.
  document.addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey && isCoarseMobile()) e.preventDefault();
    },
    opts,
  );

  if (isCoarseMobile()) {
    reinstateViewport();
    window.addEventListener("orientationchange", reinstateViewport);
    const vv = window.visualViewport;
    if (vv) {
      let last = vv.scale;
      vv.addEventListener("resize", () => {
        if (Math.abs(vv.scale - 1) > 0.01 || Math.abs(vv.scale - last) > 0.01) {
          reinstateViewport();
          last = vv.scale;
        }
      });
    }
  }
}

installMobileZoomLock();

const state = {
  view: "home",
  productSlug: null,
  /** Where ← Volver should go from the product view (`home` | `stats` | `mylist` | `alerts`). */
  productBack: "home",
  /** Open Alertas after auth finishes (push deep link race). */
  pendingAlertOpen: false,
  /** Keep Mi lista open across auth bootstrap (cold tap before session settles). */
  pendingMyListOpen: false,
  /** Mobile mandatory-login gate (do not auto-open Mi lista after auth). */
  mobileAuthGate: false,
  /** Mobile hub: show search hero instead of tile grid. */
  mobileHubSearch: false,
  /** Multi-select on Mi lista (bulk remove / alert toggle). */
  myListSelect: null,
  explore: {
    query: "",
    suggested_slug: null,
    suggested_name: null,
    candidates: [],
  },
  /**
   * Last comparison that can be shared.
   * Explore: `{ kind: "explore", query, store_id, external_id, title?, image? }`
   * Canasta product: `{ kind: "product", slug, title?, image? }`
   * @type {{ kind: "explore", query: string, store_id: string, external_id: string, title?: string, image?: string|null } | { kind: "product", slug: string, title?: string, image?: string|null } | null}
   */
  shareCompare: null,
  /** Last compare-explore API detail (for share snapshot). */
  lastCompareDetail: null,
  /** Short share id when opened via `/c/:id` (for cache refresh after live restore). */
  shareBootId: null,
  /** Last short share id created during this session (for thumbs-down reports). */
  lastShareId: null,
  /** After `?q=` search, auto-run compare for `store_id:external_id`. */
  pendingCompareKey: null,
  /** Last product price rows (for store pick when adding to lista). */
  productRows: [],
  /** Selected offer key in product table (`store_id` or `store_id:external_id`). */
  productOfferKey: null,
  /** Selected offer key in explore comparison. */
  compareOfferKey: null,
  /**
   * Supermarket product links from Google image search (Gemini + Search).
   * Passed once into `/api/explore` as `prefer_urls`, then cleared.
   * @type {Array<{ store_id: string, url: string, name?: string|null, price_gs?: number|null }>|null}
   */
  imageGoogleLinks: null,
};



const els = {
  views: {
    home: document.getElementById("view-home"),
    loading: document.getElementById("view-loading"),
    product: document.getElementById("view-product"),
    stats: document.getElementById("view-stats"),
    mylist: document.getElementById("view-mylist"),
    receipts: document.getElementById("view-receipts"),
    login: document.getElementById("view-login"),
    alerts: document.getElementById("view-alerts"),
    account: document.getElementById("view-account"),
    about: document.getElementById("view-about"),
    disclaimer: document.getElementById("view-disclaimer"),
  },
  navAlerts: document.getElementById("nav-alerts"),
  alertsNavBadge: document.getElementById("alerts-nav-badge"),
  alertsFeedList: document.getElementById("alerts-feed-list"),
  alertsFeedStatus: document.getElementById("alerts-feed-status"),
  searchForm: document.getElementById("search-form"),
  q: document.getElementById("q"),
  suggestList: document.getElementById("suggest-list"),
  searchStatus: document.getElementById("search-status"),
  imageSearchBtn: document.getElementById("image-search-btn"),
  imageInput: document.getElementById("image-input"),
  popularSearches: document.querySelector(".popular-searches-list"),
  homeMovers: document.getElementById("home-movers"),
  homeMoversStatus: document.getElementById("home-movers-status"),
  homeMoversContent: document.getElementById("home-movers-content"),
  homeMoversDown: document.getElementById("home-movers-down"),
  homeMoversUp: document.getElementById("home-movers-up"),
  explorePanel: document.getElementById("explore-panel"),
  exploreHint: document.getElementById("explore-hint"),
  exploreList: document.getElementById("explore-list"),
  exploreCompareOut: document.getElementById("explore-compare-out"),
  productTitle: document.getElementById("product-title"),
  productMeta: document.getElementById("product-meta"),
  productTable: document.getElementById("product-table"),
  productBack: document.getElementById("product-back"),
  addToBasket: document.getElementById("add-to-basket"),
  addToBasketStatus: document.getElementById("add-to-basket-status"),
  productShare: document.getElementById("product-share"),
  mylistGate: document.getElementById("view-login"),
  mylistPanel: document.getElementById("mylist-panel"),
  mylistRestoring: document.getElementById("mylist-restoring"),
  mylistList: document.getElementById("mylist-list"),
  mylistLegacyBanner: document.getElementById("mylist-legacy-banner"),
  mylistStatus: document.getElementById("mylist-status"),
  mylistRange: document.getElementById("mylist-range"),
  mylistRefresh: document.getElementById("mylist-refresh"),
  mylistRefreshStop: document.getElementById("mylist-refresh-stop"),
  mylistRefreshPanel: document.getElementById("mylist-refresh-progress"),
  mylistRefreshCount: document.getElementById("mylist-refresh-count"),
  mylistRefreshPct: document.getElementById("mylist-refresh-pct"),
  mylistRefreshTrack: document.getElementById("mylist-refresh-track"),
  mylistRefreshFill: document.getElementById("mylist-refresh-fill"),
  mylistRefreshStep: document.getElementById("mylist-refresh-step"),
  mylistRefreshLog: document.getElementById("mylist-refresh-log"),
  alertsCard: document.getElementById("alerts-card"),
  alertsActions: document.getElementById("alerts-actions"),
  alertsStatusLine: document.getElementById("alerts-status-line"),
  alertsHint: document.getElementById("alerts-hint"),
  receiptsCard: document.getElementById("receipts-card"),
  receiptsQuota: document.getElementById("receipts-quota"),
  receiptsGate: document.getElementById("receipts-gate"),
  receiptsUpload: document.getElementById("receipts-upload"),
  receiptsFile: document.getElementById("receipts-file"),
  receiptsPick: document.getElementById("receipts-pick"),
  receiptsStatus: document.getElementById("receipts-status"),
  receiptsProgress: document.getElementById("receipts-progress"),
  receiptsProgressCount: document.getElementById("receipts-progress-count"),
  receiptsProgressPct: document.getElementById("receipts-progress-pct"),
  receiptsProgressTrack: document.getElementById("receipts-progress-track"),
  receiptsProgressFill: document.getElementById("receipts-progress-fill"),
  receiptsProgressStep: document.getElementById("receipts-progress-step"),
  receiptsProgressLog: document.getElementById("receipts-progress-log"),
  receiptsStop: document.getElementById("receipts-stop"),
  receiptsStopRow: document.getElementById("receipts-stop-row"),
  receiptsSummary: document.getElementById("receipts-summary"),
  receiptsLines: document.getElementById("receipts-lines"),
  receiptsHistory: document.getElementById("receipts-history"),
  loadingTitle: document.getElementById("loading-title"),
  loadingQuery: document.getElementById("loading-query"),
  loadingMessage: document.getElementById("loading-message"),
  loadingBar: document.getElementById("loading-bar"),
  loadingHint: document.getElementById("loading-hint"),
  statsRange: document.getElementById("stats-range"),
  statsCategoryWrap: document.getElementById("stats-category-wrap"),
  statsCategoryToggle: document.getElementById("stats-category-toggle"),
  statsCategoryMenu: document.getElementById("stats-category-menu"),
  statsCategoryValue: document.getElementById("stats-category-value"),
  statsSearchForm: document.getElementById("stats-search"),
  statsQ: document.getElementById("stats-q"),
  statsSearchClear: document.getElementById("stats-search-clear"),
  adminStatsRefresh: document.getElementById("admin-stats-refresh"),
  adminRefreshStop: document.getElementById("admin-refresh-stop"),
  adminRefreshBg: document.getElementById("admin-refresh-bg"),
  adminRefreshBgCancel: document.getElementById("admin-refresh-bg-cancel"),
  adminBgStatus: document.getElementById("admin-bg-status"),
  adminRefreshPanel: document.getElementById("admin-refresh-progress"),
  adminRefreshCount: document.getElementById("admin-refresh-count"),
  adminRefreshPct: document.getElementById("admin-refresh-pct"),
  adminRefreshTrack: document.getElementById("admin-refresh-track"),
  adminRefreshFill: document.getElementById("admin-refresh-fill"),
  adminRefreshStep: document.getElementById("admin-refresh-step"),
  adminRefreshLog: document.getElementById("admin-refresh-log"),
  adminPushTitle: document.getElementById("admin-push-title"),
  adminPushBody: document.getElementById("admin-push-body"),
  adminPushAll: document.getElementById("admin-push-all"),
  statsStatus: document.getElementById("stats-status"),
  statsList: document.getElementById("stats-list"),
  chartOverlay: document.getElementById("chartOverlay"),
  chartTitle: document.getElementById("chartTitle"),
  chartSubtitle: document.getElementById("chartSubtitle"),
  chartPeriod: document.getElementById("chart-period"),
  chartSummary: document.getElementById("chart-summary"),
  chartCanvas: document.getElementById("chart-canvas"),
  chartTip: document.getElementById("chart-tip"),
  chartStatus: document.getElementById("chart-status"),
  chartCloseBtn: document.getElementById("chartCloseBtn"),
};


/** @type {{ timer: number|null, msgTimer: number|null, progress: number, token: number }} */
const waitState = {
  timer: null,
  msgTimer: null,
  progress: 0,
  token: 0,
};

const SEARCH_WAIT_MESSAGES = [
  "Mirando góndolas en Superseis…",
  "Consultando precios en Stock…",
  "Revisando ofertas en Casa Rica…",
  "Chequeando Fortis y Areté…",
  "Mirando Biggie y Los Jardines…",
  "Comparando en Supermas y San Cayetano…",
  "Consultando precios en Salemma…",
  "Comparando nombres y marcas…",
  "Casi listo, ordenando resultados…",
  "Un segundo más, los súpers a veces tardan…",
];

function setLoadingProgress(pct) {
  waitState.progress = Math.max(0, Math.min(100, pct));
  if (els.loadingBar) els.loadingBar.style.width = `${waitState.progress}%`;
}

function stopWaitScreen() {
  if (waitState.timer != null) {
    clearInterval(waitState.timer);
    waitState.timer = null;
  }
  if (waitState.msgTimer != null) {
    clearInterval(waitState.msgTimer);
    waitState.msgTimer = null;
  }
}

/**
 * Full-page wait with magnifier + progress + rotating messages.
 * @param {{ title: string, query?: string, messages?: string[], hint?: string }} opts
 */
function startWaitScreen(opts) {
  // Mobile hub hides the search/results UI — stay in search mode while waiting.
  if (isMobileShell() && (isLoggedIn() || hasPersistedAuthHint())) {
    state.mobileHubSearch = true;
  }
  stopWaitScreen();
  waitState.token += 1;
  const messages = opts.messages?.length ? opts.messages : SEARCH_WAIT_MESSAGES;
  let msgIndex = 0;

  if (els.loadingTitle) els.loadingTitle.textContent = opts.title || "Buscando…";
  if (els.loadingQuery) els.loadingQuery.textContent = opts.query ? `«${opts.query}»` : "";
  if (els.loadingHint) {
    els.loadingHint.textContent = opts.hint || "Esto puede tardar unos segundos";
  }
  if (els.loadingMessage) {
    els.loadingMessage.classList.remove("is-fading");
    els.loadingMessage.textContent = messages[0];
  }
  setLoadingProgress(8);
  showView("loading");

  waitState.timer = window.setInterval(() => {
    // Ease toward ~88% while waiting; finish() jumps to 100
    if (waitState.progress < 88) {
      const step = waitState.progress < 40 ? 4.5 : waitState.progress < 70 ? 2.2 : 0.9;
      setLoadingProgress(waitState.progress + step);
    }
  }, 400);

  waitState.msgTimer = window.setInterval(() => {
    msgIndex = (msgIndex + 1) % messages.length;
    if (!els.loadingMessage) return;
    els.loadingMessage.classList.add("is-fading");
    window.setTimeout(() => {
      if (!els.loadingMessage) return;
      els.loadingMessage.textContent = messages[msgIndex];
      els.loadingMessage.classList.remove("is-fading");
    }, 220);
  }, 2600);
}

async function finishWaitScreen(nextView = "home") {
  const token = waitState.token;
  setLoadingProgress(100);
  stopWaitScreen();
  await new Promise((r) => setTimeout(r, 280));
  // User navigated away (e.g. Inicio / Mi lista) while we were finishing — don't steal the view
  if (token !== waitState.token) return;
  if (state.view === "mylist" || state.pendingMyListOpen) return;
  showView(nextView);
}

/**
 * Stable key for picking an offer in UI (radio / per-row add).
 * @param {{ store_id?: unknown, external_id?: unknown, price_gs?: unknown }} o
 */
function offerSelectionKey(o) {
  if (!o) return "";
  const sid = String(o.store_id || "").trim();
  if (!sid) return "";
  const eid = String(o.external_id || "").trim();
  if (eid) return `${sid}:${eid}`;
  const price = Math.round(Number(o.price_gs));
  return Number.isFinite(price) && price > 0 ? `${sid}:${price}` : sid;
}

/**
 * @param {unknown} o
 * @returns {{ store_id: string, store_name: string, price_gs: number, name: string, url: string|null, external_id?: string }|null}
 */
function normalizeOffer(o) {
  if (!o || typeof o !== "object") return null;
  const store_id = String(o.store_id || "").slice(0, 40);
  const price_gs = Math.round(Number(o.price_gs));
  if (!store_id || !Number.isFinite(price_gs) || price_gs <= 0) return null;
  const external_id = String(o.external_id || "").slice(0, 80);
  /** @type {{ store_id: string, store_name: string, price_gs: number, name: string, url: string|null, external_id?: string }} */
  const out = {
    store_id,
    store_name: String(o.store_name || store_id).slice(0, 80),
    price_gs,
    name: String(o.name || "").slice(0, 160),
    url: o.url || o.product_url ? String(o.url || o.product_url).slice(0, 500) : null,
  };
  if (external_id) out.external_id = external_id;
  return out;
}

/**
 * Feedback after adding from compare / product.
 * @param {HTMLElement|null|undefined} statusEl
 * @param {string} name
 * @param {{ store_name?: string, price_gs?: number }|null} offer
 */
function markAddedToList(statusEl, name, offer) {
  const storeBit = offer?.store_name
    ? ` · ${offer.store_name}${offer.price_gs ? ` ${formatGs(offer.price_gs)}` : ""}`
    : "";
  if (statusEl) {
    statusEl.hidden = false;
    statusEl.textContent = `Agregado a Mi lista${storeBit}`;
  }
  if (els.searchStatus) els.searchStatus.textContent = `Agregado a Mi lista: ${name}${storeBit}`;
}

/**
 * Require login before adding; stores pending payload for after auth.
 * @param {{ name: string, slug?: string|null, offers?: Array<Record<string, unknown>> }} payload
 * @returns {Promise<boolean>} true if added (or already queued to gate)
 */
async function requireAddToMyList(payload) {
  if (!isLoggedIn()) {
    mylistState.pendingAdd = payload;
    showView("mylist");
    if (els.searchStatus) {
      els.searchStatus.textContent = "Iniciá sesión para guardar en Mi lista.";
    }
    return false;
  }
  if (myListAtCap(alertsState.subscription)) {
    const msg = myListFullMessage(alertsState.subscription);
    if (els.searchStatus) els.searchStatus.textContent = msg;
    if (els.addToBasketStatus) {
      els.addToBasketStatus.hidden = false;
      els.addToBasketStatus.textContent = msg;
    }
    return false;
  }
  try {
    const data = await addToMyListApi(payload);
    if (data?.already) {
      showView("mylist");
      return false;
    }
    await loadMyList(true);
    showView("mylist");
    return true;
  } catch (e) {
    if (els.searchStatus) els.searchStatus.textContent = e?.message || "No se pudo agregar.";
    if (e?.code === "auth_required" || e?.status === 401) {
      mylistState.pendingAdd = payload;
      showView("mylist");
    }
    return false;
  }
}



function formatGs(gs) {
  const n = Number(gs);
  if (!Number.isFinite(n)) return "—";
  return `Gs. ${Math.round(n).toLocaleString("es-PY")}`;
}

function safeUrl(value) {
  try {
    const u = new URL(String(value || ""));
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

const STORE_LABELS = {
  superseis: "Superseis",
  stock: "Stock",
  casarica: "Casa Rica",
  fortis: "Fortis",
  arete: "Areté",
  sancayetano: "San Cayetano",
  supermas: "Supermas",
  losjardines: "Los Jardines",
  biggie: "Biggie",
  salemma: "Salemma",
};

/** Search URL builders — match connector patterns in worker/connectors/*. */
const STORE_SEARCH_URL = {
  superseis: (q) => `https://www.superseis.com.py/search?search=${q}`,
  stock: (q) => `https://stock.com.py/search.aspx?searchterms=${q}`,
  casarica: (q) => `https://www.casarica.com.py/catalogo?q=${q}`,
  fortis: (q) => `https://www.fortis.com.py/busqueda?query=${q}`,
  arete: (q) => `https://www.arete.com.py/productos?q=${q}`,
  sancayetano: (q) => `https://www.sancayetano.com.py/productos?q=${q}`,
  supermas: (q) => `https://www.supermas.com.py/productos?q=${q}`,
  losjardines: (q) => `https://www.losjardinesonline.com.py/productos?q=${q}`,
  biggie: (q) => `https://biggie.com.py/search?q=${q}`,
  salemma: (q) => `https://salemmaonline.com.py/buscar?q=${q}`,
};

const STORE_HOME_URL = {
  superseis: "https://www.superseis.com.py/",
  stock: "https://stock.com.py/",
  casarica: "https://www.casarica.com.py/",
  fortis: "https://www.fortis.com.py/",
  arete: "https://www.arete.com.py/",
  sancayetano: "https://www.sancayetano.com.py/",
  supermas: "https://www.supermas.com.py/",
  losjardines: "https://www.losjardinesonline.com.py/",
  biggie: "https://biggie.com.py/",
  salemma: "https://salemmaonline.com.py/",
};

/**
 * @param {string} storeId
 * @param {string} query
 * @returns {string|null}
 */
function storeSearchUrl(storeId, query) {
  const build = STORE_SEARCH_URL[String(storeId || "")];
  const q = String(query || "").trim();
  if (!build || !q) return null;
  return build(encodeURIComponent(q));
}

/**
 * Link to verify a price on the supermarket site (product page or in-store search).
 * @param {{ store_id?: string, store_name?: string, url?: string|null, product_url?: string|null, name?: string, query?: string }} opts
 * @returns {HTMLAnchorElement|null}
 */
function storeVerifyLink(opts = {}) {
  const storeId = String(opts.store_id || "");
  const label = opts.store_name || STORE_LABELS[storeId] || storeId || "el súper";
  const stop = (ev) => ev.stopPropagation();
  const productUrl = safeUrl(opts.product_url || opts.url);
  if (productUrl) {
    return el("a", {
      className: "ext store-verify",
      href: productUrl,
      target: "_blank",
      rel: "noopener noreferrer",
      text: `Abrir en ${label}`,
      onClick: stop,
    });
  }
  const searchUrl = storeSearchUrl(storeId, opts.query || opts.name || "");
  if (searchUrl) {
    return el("a", {
      className: "ext store-verify",
      href: searchUrl,
      target: "_blank",
      rel: "noopener noreferrer",
      text: `Buscar en ${label}`,
      onClick: stop,
    });
  }
  const home = STORE_HOME_URL[storeId];
  if (home) {
    return el("a", {
      className: "ext store-verify",
      href: home,
      target: "_blank",
      rel: "noopener noreferrer",
      text: `Abrir en ${label}`,
      onClick: stop,
    });
  }
  return null;
}


/**
 * Product thumbnail for search/compare rows. Falls back to an empty plate.
 * @param {unknown} imageUrl
 * @param {string} [alt]
 */
function productThumb(imageUrl, alt = "") {
  const url = safeUrl(imageUrl);
  if (url) {
    const img = el("img", {
      className: "explore-thumb",
      src: url,
      alt: alt || "",
      width: "54",
      height: "54",
      loading: "lazy",
      decoding: "async",
      referrerpolicy: "no-referrer",
    });
    img.addEventListener("error", () => {
      const fallback = el("div", {
        className: "explore-thumb explore-thumb--empty",
        "aria-hidden": "true",
      });
      img.replaceWith(fallback);
    });
    return img;
  }
  return el("div", {
    className: "explore-thumb explore-thumb--empty",
    "aria-hidden": "true",
  });
}


async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Error de red");
  return data;
}

function closeSupportIfOpen() {
  const overlay = document.getElementById("supportOverlay");
  if (!overlay) return;
  overlay.classList.remove("open");
  overlay.hidden = true;
  overlay.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}


/** Once per browser tab session — anon movement signal. */
function pingPresenceOnce() {
  try {
    if (sessionStorage.getItem("canasta_presence_v1")) return;
    sessionStorage.setItem("canasta_presence_v1", "1");
  } catch {
    /* private mode — still ping once per load */
  }
  const headers = {
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const token = mylistState.session?.access_token;
  if (token) headers.Authorization = `Bearer ${token}`;
  void fetch("/api/presence", {
    method: "POST",
    headers,
    body: "{}",
    keepalive: true,
  }).catch(() => {});
}

/** Phone / coarse-pointer shell (login gate + hub dashboard). */
function isMobileShell() {
  try {
    if (window.matchMedia("(max-width: 720px)").matches) return true;
    if (window.matchMedia("(pointer: coarse) and (max-width: 900px)").matches) return true;
  } catch {
    /* ignore */
  }
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
}

function mobileLoginRequired() {
  return isMobileShell() && !isLoggedIn() && !hasPersistedAuthHint();
}

/**
 * @param {import("@supabase/supabase-js").Session | null | undefined} session
 */
function syncMobileHubGreeting(session) {
  const hello = document.getElementById("mobile-hub-hello");
  const meta = document.getElementById("mobile-hub-meta");
  if (!hello) return;
  const email = session?.user?.email?.trim() || "";
  const userMeta = session?.user?.user_metadata || {};
  const fullName = String(userMeta.full_name || userMeta.name || "").trim();
  const short =
    fullName.split(/\s+/)[0] ||
    (email.includes("@") ? email.split("@")[0] : "") ||
    "";
  hello.textContent = short ? `Hola, ${short}!` : "Hola!";
  if (meta) {
    meta.textContent = email ? email : "Compará precios en 10 súpers";
  }
}

function syncMobileShell() {
  const mobile = isMobileShell();
  const logged = isLoggedIn() || hasPersistedAuthHint();
  document.body.classList.toggle("mobile-shell", mobile);
  document.documentElement.classList.toggle("boot-mobile-gate", mobile && !logged);

  const hub = document.getElementById("mobile-hub");
  const bottomNav = document.getElementById("mobile-bottom-nav");
  const hero = document.getElementById("home-hero");
  const showHub = mobile && logged && state.view === "home" && !state.mobileHubSearch;
  if (hub) hub.hidden = !showHub;
  const searchBack = document.getElementById("mobile-search-back");
  const searchMode = mobile && logged && state.mobileHubSearch;
  if (hero) {
    // Desktop / search mode / logged-out desktop keep the classic hero.
    hero.hidden = Boolean(showHub);
    hero.classList.toggle("mobile-search-mode", searchMode);
  }
  if (searchBack) searchBack.hidden = !searchMode;
  if (bottomNav) {
    bottomNav.hidden = !(mobile && logged);
    bottomNav.querySelectorAll(".mobile-bottom-nav-btn[data-view]").forEach((btn) => {
      const target = btn.getAttribute("data-view");
      const current = state.view === "login" ? "home" : state.view;
      const active = target === current || (target === "home" && current === "loading");
      btn.classList.toggle("is-active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
  }
  syncMobileHubGreeting(mylistState.session);
}

function syncHeaderAuth(session) {
  const logged = Boolean(session?.access_token);
  document.body.classList.toggle("session-logged", logged);
  const aboutBtn = document.getElementById("nav-about");
  const accountWrap = document.getElementById("top-account");
  if (aboutBtn) aboutBtn.hidden = logged;
  if (accountWrap) accountWrap.hidden = !logged;
  syncAdminChrome(session);
  syncPremiumChrome();
  syncAccountPlansCard();
  syncMobileShell();
  if (logged && state.view === "about") {
    showView("account");
  }
  // Never bounce to Inicio while the user is trying to open Mi lista.
  if (!logged && state.view === "account" && !state.pendingMyListOpen) {
    goHome();
  }
}

function preferMyListFromUrl() {
  try {
    return new URLSearchParams(window.location.search).get("view") === "mylist";
  } catch {
    return false;
  }
}

function preferLoginFromUrl() {
  try {
    const v = new URLSearchParams(window.location.search).get("view");
    return v === "login" || v === "mylist";
  } catch {
    return false;
  }
}

/** Logged-out login intent — keep races from yanking away until Inicio / nav leaves. */
function myListAuthLockActive() {
  if (isLoggedIn()) return false;
  return state.view === "login" || state.pendingMyListOpen || preferLoginFromUrl();
}

/**
 * @param {string} name
 * @param {{ force?: boolean, leaveMyList?: boolean, mobileGate?: boolean }} [opts]
 *   leaveMyList=true from goHome / «Volver al inicio».
 */
function showView(name, opts = {}) {
  const leaveMyList = Boolean(opts.leaveMyList);
  // Mobile: login is mandatory — any non-auth view redirects to the gate.
  if (
    mobileLoginRequired() &&
    name !== "login" &&
    name !== "disclaimer" &&
    name !== "loading"
  ) {
    state.mobileAuthGate = true;
    opts = { ...opts, mobileGate: true };
    name = "login";
  }
  // While logged-out on login, ignore accidental view steals — but never block Inicio
  // (desktop). On mobile the gate above already rewrote home → login.
  if (
    !leaveMyList &&
    !opts.force &&
    name !== "login" &&
    name !== "loading" &&
    name !== "home" &&
    myListAuthLockActive()
  ) {
    return;
  }
  // Logged-out Mi lista / Facturas / Cuenta → dedicated login page (not an overlay).
  if (
    (name === "mylist" || name === "receipts" || name === "account") &&
    !isLoggedIn() &&
    !hasPersistedAuthHint()
  ) {
    state.pendingMyListOpen = true;
    name = "login";
  }
  if (name === "alerts" && !isLoggedIn()) {
    // Push can land before Supabase restores the session; queue and open after login.
    state.pendingAlertOpen = true;
    state.pendingMyListOpen = true;
    name = "login";
  }
  if (name === "login") {
    // Mandatory mobile gate must not auto-open Mi lista after a successful login.
    if (opts.mobileGate || state.mobileAuthGate) {
      state.mobileAuthGate = true;
      state.pendingMyListOpen = false;
    } else {
      state.pendingMyListOpen = true;
    }
    document.documentElement.classList.add("boot-login");
    document.documentElement.classList.remove("boot-mylist");
  } else if (name === "mylist") {
    state.pendingMyListOpen = true;
    state.mobileAuthGate = false;
    document.documentElement.classList.add("boot-mylist");
    document.documentElement.classList.remove("boot-login");
  } else if (name === "home" || leaveMyList) {
    state.pendingMyListOpen = false;
    // Keep mobileHubSearch across loading → results. Cleared only by goHome / ← Menú.
  }
  if (name !== "loading") {
    // Invalidate in-flight finishWaitScreen so it can't override this navigation
    waitState.token += 1;
    stopWaitScreen();
  }
  state.view = name;
  for (const [key, node] of Object.entries(els.views)) {
    if (!node) continue;
    node.hidden = key !== name;
  }
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    const target = btn.getAttribute("data-view");
    if (name === "loading") {
      btn.removeAttribute("aria-current");
      return;
    }
    // Login is reached via Mi lista — keep that nav item highlighted.
    const current = name === "login" ? "mylist" : name;
    if (target === current) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  });
  // Persist view in the URL (replaceState — no history spam).
  try {
    const u = new URL(window.location.href);
    let urlChanged = false;
    const prev = u.searchParams.get("view");
    if (name === "login") {
      document.documentElement.classList.add("boot-login");
      document.documentElement.classList.remove("boot-mylist");
      if (prev !== "login") {
        u.searchParams.set("view", "login");
        urlChanged = true;
      }
    } else if (name === "mylist") {
      document.documentElement.classList.add("boot-mylist");
      document.documentElement.classList.remove("boot-login");
      if (prev !== "mylist") {
        u.searchParams.set("view", "mylist");
        urlChanged = true;
      }
    } else {
      document.documentElement.classList.remove("boot-login", "boot-mylist");
      if (prev === "login" || prev === "mylist") {
        u.searchParams.delete("view");
        urlChanged = true;
      }
    }
    if (urlChanged) {
      history.replaceState(
        name === "login" || name === "mylist" ? { canastaView: name } : {},
        "",
        u.pathname + u.search + u.hash
      );
    }
  } catch {
    /* ignore */
  }
  if (name === "login") {
    syncLoginInstallUi();
    watchAuthTurnstile(true);
    // Mount after paint (outside the card). Revive only if the iframe is gone —
    // always forcing remount raced and made Turnstile disappear.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ensureAuthTurnstile().catch(() => {});
      });
    });
  } else {
    watchAuthTurnstile(false);
  }
  if (name === "mylist") openMyListView();
  else if (state.myListSelect?.active) clearMyListSelection();
  if (name === "receipts") {
    window.scrollTo({ top: 0, behavior: "auto" });
    void refreshReceiptsCard();
  }
  if (name === "alerts") {
    renderAlertsCard();
    openAlertsFeedView();
  }
  if (name === "account") openAdminPanelIfNeeded();
  // Mount account new-password fields only on Cuenta (avoids poisoning login autofill).
  syncAccountPasswordFieldsActive(name === "account");
  if (name === "stats") loadStats(true);
  if (name === "home" || name === "disclaimer" || name === "about" || name === "login") {
    window.scrollTo({ top: 0, behavior: name === "home" ? "smooth" : "auto" });
  }
  if (name === "home") loadHomeMovers();
  syncMobileShell();
}

// Cold boot: honor login / Mi lista URLs before auth callbacks race to Inicio.
if (preferLoginFromUrl()) {
  state.pendingMyListOpen = true;
}

/** @deprecated Overlay removed — login is `#view-login`. Kept as a safe no-op. */
function hideMyListGate() {
  document.body.classList.remove("mylist-gate-open");
  if (!document.body.classList.contains("disclaimer-gate-open")) {
    document.body.style.overflow = "";
  }
}

/**
 * Reset to a blank first-visit home (Inicio / logo).
 * Clears search, explore/compare, status, share boot leftovers, and URL params.
 * Product ← Volver uses `showView("home")` instead so results stay.
 * @param {{ force?: boolean }} [opts] kept for callers; Inicio is never blocked.
 */
function goHome(_opts = {}) {
  closeSupportIfOpen();
  closeSuggest();
  if (els.q) els.q.value = "";
  if (els.searchStatus) els.searchStatus.textContent = "";
  if (els.searchResults) clearNode(els.searchResults);
  hideExplore();
  state.pendingMyListOpen = false;
  state.mobileHubSearch = false;
  state.shareCompare = null;
  state.pendingCompareKey = null;
  state.compareOfferKey = null;
  state.productSlug = null;
  state.productRows = [];
  state.productOfferKey = null;
  state.productBack = "home";
  try {
    window.__CANASTA_SHARE__ = null;
  } catch {
    /* ignore */
  }
  const clean = "/";
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (current !== clean) {
    history.replaceState(null, "", clean);
  }
  if (mobileLoginRequired()) {
    state.mobileAuthGate = true;
    showView("login", { force: true, leaveMyList: true, mobileGate: true });
    return;
  }
  showView("home", { force: true, leaveMyList: true });
  // Desktop: focus search. Mobile: no autofocus — user chooses type or photo.
  if (!isMobileShell()) {
    els.q?.focus({ preventScroll: true });
  }
}



/** True when localStorage still has a Supabase session (auth restore in flight). */
function hasPersistedAuthHint() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith("sb-") || !k.includes("auth-token")) continue;
      const raw = localStorage.getItem(k);
      if (raw && raw.includes("access_token")) return true;
    }
  } catch {
    /* private mode */
  }
  return false;
}






document.querySelectorAll("[data-view]").forEach((btn) => {
  btn.addEventListener("click", (ev) => {
    const view = btn.getAttribute("data-view");
    if (!view) return;
    if (btn.tagName === "A") ev.preventDefault();
    // Inicio / logo: full blank reset. Product ← Volver keeps explore results.
    if (view === "home" && btn.id !== "product-back") goHome();
    else showView(view);
  });
});

document.getElementById("mylist-gate-home")?.addEventListener("click", () => {
  if (mobileLoginRequired()) return;
  goHome();
});

document.getElementById("mobile-hub")?.addEventListener("click", (ev) => {
  const tile = /** @type {HTMLElement | null} */ (ev.target.closest("[data-hub], [data-view]"));
  if (!tile || !document.getElementById("mobile-hub")?.contains(tile)) return;
  const hub = tile.getAttribute("data-hub");
  if (hub === "search") {
    state.mobileHubSearch = true;
    syncMobileShell();
    // Don't autofocus the text field — leave room to type or take a photo.
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    document.getElementById("home-hero")?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  const view = tile.getAttribute("data-view");
  if (view) showView(view);
});

document.getElementById("mobile-search-back")?.addEventListener("click", () => {
  state.mobileHubSearch = false;
  if (els.q) els.q.value = "";
  if (els.searchStatus) els.searchStatus.textContent = "";
  hideExplore();
  syncMobileShell();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

initMylistAuth({
  onSession: async (session, event) => {
    syncHeaderAuth(session);
    syncSupportAuthFields(session);
    updateMylistBadge();
    syncProductBasketButton();
    pingPresenceOnce();

    // Mobile Safari/Chrome often emit TOKEN_REFRESHED while you tap around.
    // Remounting Mi lista on every refresh looked like a one-shot page restart.
    if (event === "TOKEN_REFRESHED") {
      if (session && state.view === "mylist") {
        void loadAlertsState(false);
      }
      return;
    }

    // USER_UPDATED / etc. must not remount Mi lista or re-open plans.
    const freshAuth = event === "SIGNED_IN" || event === "INITIAL_SESSION";
    const realLogout = !session && (event === "SIGNED_OUT" || event === "INITIAL_SESSION");
    if (!session && !realLogout) {
      return;
    }
    if (session && !freshAuth && event !== "PASSWORD_RECOVERY") {
      if (state.view === "mylist") openMyListView();
      if (state.view === "account") openAdminPanelIfNeeded();
      return;
    }

    // User tapped Mi lista / login while auth was still loading — keep that intent.
    const wantMyList =
      state.pendingMyListOpen || state.view === "mylist" || state.view === "login";
    state.pendingMyListOpen = false;
    if (session) {
      hideMyListGate();
      // Plans overlay + Alertas ASAP — before legacy-basket confirm blocks the thread.
      void loadAlertsState(freshAuth);
      // Warm Mi lista as soon as the session restores so the first nav tap does
      // not blank→reload the section (the “restarts once, then fine” report).
      if (!mylistState.passwordRecovery && !mylistState.loadedAt) {
        void loadMyList(false);
      }
      // Stage legacy basket for an in-app banner — never window.confirm (mobile
      // dismiss tap was falling through to Inicio and kicking the user home once).
      stageLegacyBasketIfAny();
      await flushPendingAdd();
      void maybeVerifyAlertsPaymentFromUrl();
      // Push deep-link may arrive before auth restores; honor it now.
      if (state.pendingAlertOpen) {
        state.pendingAlertOpen = false;
        state.mobileAuthGate = false;
        showView("alerts");
      } else if (state.mobileAuthGate && isMobileShell() && !mylistState.passwordRecovery) {
        // Mandatory mobile login → hub home (not Mi lista).
        state.mobileAuthGate = false;
        state.pendingMyListOpen = false;
        document.documentElement.classList.remove("boot-login", "boot-mobile-gate");
        showView("home", { force: true, leaveMyList: true });
      } else if (wantMyList && !mylistState.passwordRecovery) {
        const boardReady =
          Boolean(mylistState.loadedAt) ||
          mylistState.scored.length > 0 ||
          Boolean(els.mylistList?.childNodes.length);
        showView("mylist");
        if (!boardReady) {
          await loadMyList(false);
        }
        renderLegacyBasketBanner();
      } else if (!mylistState.passwordRecovery && !mylistState.loadedAt && !mylistState.loading) {
        try {
          await fetchMyListTrends(mylistState.days);
        } catch {
          /* badge best-effort */
        }
        if (state.view === "mylist") renderLegacyBasketBanner();
      }
      if (statsState.scored?.length && (state.view === "stats" || els.statsList?.childNodes.length)) {
        renderStatsList(statsState.scored, statsState.days);
      }
      if (state.view === "account") openAdminPanelIfNeeded();
    } else {
      // Logged out: open the login page only when the user asked for Mi lista.
      hideMyListGate();
      alertsState.loaded = false;
      alertsState.subscription = null;
      alertsState.productPrefs = new Map();
      alertsState.pushRegistered = false;
      alertsState.pushDeviceCount = 0;
      alertsState.unread = 0;
      alertsState.feed = [];
      alertsState.welcomeVariant = "";
      // Keep welcomeSeenAt / sessionStorage on SIGNED_OUT so a flaky mobile
      // reconnect cannot re-open the plans overlay (feels like a full restart).
      // Explicit logout (nav button) still clears them below.
      if (event === "INITIAL_SESSION") {
        alertsState.welcomeSeenAt = null;
        welcomeState.pendingAutoShow = false;
        welcomeState.autoShown = false;
        try {
          sessionStorage.removeItem(WELCOME_SEEN_SESSION_KEY);
        } catch {
          /* ignore */
        }
      }
      // Never burn welcome_seen_at on auth teardown / racey null sessions.
      if (welcomeState.open) closeWelcomeModal({ markSeen: false });
      if (els.alertsCard) els.alertsCard.hidden = true;
      hideReceiptsCard();
      updateAlertsNav();
      if (statsState.scored?.length && (state.view === "stats" || els.statsList?.childNodes.length)) {
        renderStatsList(statsState.scored, statsState.days);
      }
      if (wantMyList || mobileLoginRequired()) {
        if (state.view !== "login") {
          showView("login", {
            force: true,
            mobileGate: mobileLoginRequired(),
          });
        }
      } else if (
        state.view === "account" ||
        state.view === "alerts" ||
        state.view === "mylist" ||
        state.view === "receipts"
      ) {
        goHome({ force: true });
      }
    }
    syncMobileShell();
  },
  onPasswordRecovery: async () => {
    hideMyListGate();
    showView("account");
  },
});

initReceiptsUi({ els });

initMyListUi({
  els,
  state,
  showView,
  openProduct,
  formatGs,
  STORE_LABELS,
  syncProductBasketButton,
  hasPersistedAuthHint,
});

initProductUi({
  els,
  state,
  api,
  showView,
  requireAddToMyList,
  markAddedToList,
  offerSelectionKey,
  normalizeOffer,
  formatGs,
  storeVerifyLink,
  STORE_LABELS,
  getSubscription: () => alertsState.subscription,
  shareCurrentComparison,
  syncCompareToUrl,
});

initSearchUi({
  els,
  state,
  api,
  startWaitScreen,
  finishWaitScreen,
  setLoadingProgress,
  hideExplore,
  showExploreSkeletons,
  renderExplore,
  renderCachedAsExploreItems,
  maybeOpenPendingCompare,
  syncSearchQueryToUrl,
  SEARCH_WAIT_MESSAGES,
});

initAlertsUi({
  els,
  showView,
  openProduct,
  renderMyListBoard,
  getView: () => state.view,
  isDisclaimerOpen,
});

initMercadoStats({
  els,
  api,
  formatGs,
  STORE_LABELS,
  showView,
  openProduct,
  getSubscription: () => alertsState.subscription,
  isAdminSession,
  setAdminStatus,
});


initExploreCompare({
  state,
  els,
  api,
  showView,
  openProduct,
  requireAddToMyList,
  markAddedToList,
  offerSelectionKey,
  normalizeOffer,
  formatGs,
  storeVerifyLink,
  productThumb,
  STORE_LABELS,
});

initAdminPanelUi({
  onMercadoRefresh: () => void refreshMercadoFromAdmin(),
  onMercadoStop: () => stopMercadoRefreshFromAdmin(),
});
// «Ver planes» must work before the overlay is ever auto-shown.

async function performLogout() {
  // Leave Mi lista/Cuenta first so onSession(null) cannot reopen the gate.
  if (!isMobileShell()) goHome();
  hideMyListGate();
  try {
    await disablePushOnThisDevice();
  } catch {
    /* best-effort: unregister this device before JWT is cleared */
  }
  try {
    await signOut();
  } catch {
    /* local storage cleared inside signOut best-effort */
  }
  // Force UI even if auth events are delayed/missed (flaky mobile).
  mylistState.session = null;
  mylistState.authReady = true;
  mylistState.passwordRecovery = false;
  alertsState.loaded = false;
  alertsState.subscription = null;
  alertsState.productPrefs = new Map();
  alertsState.pushRegistered = false;
  alertsState.pushDeviceCount = 0;
  alertsState.unread = 0;
  alertsState.feed = [];
  alertsState.welcomeVariant = "";
  alertsState.welcomeSeenAt = null;
  welcomeState.pendingAutoShow = false;
  welcomeState.autoShown = false;
  try {
    sessionStorage.removeItem(WELCOME_SEEN_SESSION_KEY);
  } catch {
    /* ignore */
  }
  if (welcomeState.open) closeWelcomeModal({ markSeen: false });
  if (els.alertsCard) els.alertsCard.hidden = true;
  hideReceiptsCard();
  updateAlertsNav();
  syncHeaderAuth(null);
  syncSupportAuthFields(null);
  updateMylistBadge();
  hideMyListGate();
  if (isMobileShell()) {
    state.mobileAuthGate = true;
    showView("login", { force: true, leaveMyList: true, mobileGate: true });
  } else {
    goHome();
  }
}

document.getElementById("nav-logout")?.addEventListener("click", () => {
  void performLogout();
});
document.getElementById("mobile-nav-logout")?.addEventListener("click", () => {
  void performLogout();
});

updateMylistBadge();
hideExplore();

/** True when supportEmail was filled from the auth session (not typed by the user). */
let supportEmailAuthFilled = false;

/**
 * Prefill/lock support correo from the Supabase session.
 * Locked with readOnly (not disabled) so the value still submits.
 * @param {import("@supabase/supabase-js").Session | null | undefined} session
 * @param {{ prefillName?: boolean }} [options] Set prefillName:false to keep the
 *   name field empty (e.g. after a successful send, so it does not stick to the
 *   account name).
 */
function syncSupportAuthFields(session, options = {}) {
  const { prefillName = true } = options;
  const emailEl = document.getElementById("supportEmail");
  const nameEl = document.getElementById("supportName");
  if (!emailEl) return;

  const email = session?.user?.email?.trim() || "";
  if (email) {
    emailEl.value = email;
    emailEl.readOnly = true;
    emailEl.classList.add("is-locked");
    emailEl.setAttribute("aria-readonly", "true");
    supportEmailAuthFilled = true;

    if (prefillName && nameEl && !nameEl.value.trim()) {
      const meta = session?.user?.user_metadata || {};
      const fullName = String(meta.full_name || meta.name || "").trim();
      if (fullName) nameEl.value = fullName;
    }
    return;
  }

  emailEl.readOnly = false;
  emailEl.classList.remove("is-locked");
  emailEl.removeAttribute("aria-readonly");
  if (supportEmailAuthFilled) {
    emailEl.value = "";
    supportEmailAuthFilled = false;
  }
}

function initSupport() {
  const overlay = document.getElementById("supportOverlay");
  const form = document.getElementById("supportForm");
  const openBtns = document.querySelectorAll("[data-support-open]");
  const closeBtn = document.getElementById("supportCloseBtn");
  const sendBtn = document.getElementById("supportSendBtn");
  const statusEl = document.getElementById("supportStatus");
  if (!overlay || !form || !openBtns.length) return;

  function setStatus(msg, ok) {
    if (!statusEl) return;
    statusEl.textContent = msg || "";
    statusEl.className = "support-status" + (msg ? (ok ? " ok" : " err") : "");
  }

  function openSupport() {
    syncSupportAuthFields(mylistState.session);
    overlay.hidden = false;
    requestAnimationFrame(() => overlay.classList.add("open"));
    overlay.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    setStatus("");
    mountSupportTurnstile().catch(() => {});
    document.getElementById("supportName")?.focus();
  }

  function closeSupport() {
    overlay.classList.remove("open");
    overlay.setAttribute("aria-hidden", "true");
    setTimeout(() => {
      overlay.hidden = true;
    }, 280);
    document.body.style.overflow = "";
  }

  openBtns.forEach((btn) => btn.addEventListener("click", openSupport));
  if (closeBtn) closeBtn.addEventListener("click", closeSupport);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeSupport();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay.classList.contains("open")) closeSupport();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameEl = document.getElementById("supportName");
    const emailEl = document.getElementById("supportEmail");
    const subjectEl = document.getElementById("supportSubject");
    const messageEl = document.getElementById("supportMessage");
    const name = nameEl?.value.trim() || "";
    const sessionEmail = mylistState.session?.user?.email?.trim() || "";
    const reply = (isLoggedIn() && sessionEmail ? sessionEmail : emailEl?.value.trim()) || "";
    const subject = subjectEl?.value.trim() || "";
    const message = messageEl?.value.trim() || "";
    if (!name) {
      setStatus("El nombre es obligatorio.", false);
      nameEl?.focus();
      return;
    }
    if (!reply) {
      setStatus("El correo es obligatorio.", false);
      emailEl?.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(reply)) {
      setStatus("Ingresá un correo válido.", false);
      emailEl?.focus();
      return;
    }
    if (!subject) {
      setStatus("El asunto es obligatorio.", false);
      subjectEl?.focus();
      return;
    }
    if (!message) {
      setStatus("El mensaje es obligatorio.", false);
      messageEl?.focus();
      return;
    }

    const sitekey = await loadTurnstileSitekey();
    const captchaToken = readSupportTurnstileToken();
    if (sitekey && !captchaToken) {
      setStatus("Completá la verificación de seguridad.", false);
      return;
    }

    sendBtn.disabled = true;
    sendBtn.textContent = "Enviando…";
    setStatus("");
    try {
      const data = await api("/api/support", {
        method: "POST",
        body: JSON.stringify({ name, reply, subject, message, captchaToken }),
      });
      if (!data?.success) throw new Error(data?.message || "No se pudo enviar.");
      form.reset();
      // Clear editable fields for a fresh suggestion; keep the email locked from
      // the session but do NOT re-stick the account name into the name field.
      syncSupportAuthFields(mylistState.session, { prefillName: false });
      resetSupportTurnstile();
      setStatus("Sugerencia enviada. Gracias.", true);
      setTimeout(closeSupport, 1400);
    } catch (err) {
      resetSupportTurnstile();
      setStatus(err?.message || "No se pudo enviar.", false);
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = "Enviar sugerencia";
    }
  });
}

initSupport();

// Coffee tip UI temporarily disabled (FAB + overlay removed from index.html).
// Restore initCoffee() + markup when re-enabling.


/**
 * Route a price-alert notification deep link.
 * Push always opens the Alertas tab (product is one tap away from the feed).
 * Accepts `/?view=alerts` and legacy `/?p=<slug>`.
 * NOTE: `/?view=mylist` is NOT an alert link — handled by bootFromUrl/showView.
 * Treating it as one stripped the param and bounced incognito users through Inicio.
 * @param {string} [href]
 * @returns {boolean} true when the URL was an alert link and got handled
 */
function routeAlertDeepLink(href) {
  let params;
  try {
    params = new URL(href || window.location.href).searchParams;
  } catch {
    return false;
  }
  const slug = String(params.get("p") || "").trim();
  const view = String(params.get("view") || "").trim();
  if (!slug && view !== "alerts") return false;

  // Drop alert params so a reload/back doesn't re-trigger the deep link.
  // Never touch view=mylist here.
  try {
    const u = new URL(window.location.href);
    u.searchParams.delete("p");
    if (view === "alerts") u.searchParams.delete("view");
    window.history.replaceState({}, "", u.pathname + u.search + u.hash);
  } catch {
    /* ignore */
  }

  if (!isLoggedIn()) {
    state.pendingAlertOpen = true;
    return true;
  }
  showView("alerts");
  return true;
}

/**
 * Open shared links:
 * - `/c/<id>` → short share (boot payload or `/api/share/:id`)
 * - `/?compare=slug` → canasta product prices
 * - `/?q=...&compare=store_id:external_id` → explore + auto-compare
 * - `/?q=...` → search only (kept for deep links)
 * - `/?view=alerts` (or legacy `/?p=slug`) → Alertas tab
 */
async function bootFromUrl() {
  // Login / Mi lista before alert deep-links.
  if (preferLoginFromUrl() || state.pendingMyListOpen) {
    state.pendingMyListOpen = true;
    if (hasPersistedAuthHint() && preferMyListFromUrl()) {
      showView("mylist", { force: true });
    } else if (!isLoggedIn()) {
      showView("login", {
        force: true,
        mobileGate: mobileLoginRequired() && !preferMyListFromUrl(),
      });
    } else {
      showView("mylist", { force: true });
    }
    return;
  }

  // Mobile cold start without session → mandatory login (hub after auth).
  if (mobileLoginRequired()) {
    state.mobileAuthGate = true;
    showView("login", { force: true, mobileGate: true });
    return;
  }

  if (routeAlertDeepLink()) return;

  const shortMatch = (window.location.pathname || "").match(/^\/c\/([a-z0-9]{4,16})$/i);
  if (shortMatch) {
    /** @type {{ id?: string, q?: string|null, compare?: string|null, cached?: boolean, expired?: boolean, snapshot?: object|null }|null} */
    let boot =
      typeof window.__CANASTA_SHARE__ === "object" && window.__CANASTA_SHARE__
        ? window.__CANASTA_SHARE__
        : null;
    if (!boot?.compare) {
      try {
        boot = await api(`/api/share/${shortMatch[1].toLowerCase()}`);
      } catch {
        if (els.searchStatus) {
          els.searchStatus.textContent = "Este enlace ya no está disponible.";
        }
        return;
      }
    }
    applyCompareBoot(boot || {});
    return;
  }

  const params = new URLSearchParams(window.location.search);
  applyCompareBoot({
    q: params.get("q") || "",
    compare: params.get("compare") || "",
  });
}

/**
 * @returns {{ v: number, at: string } | null}
 */


function registerCanastaServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // A focused (already-open) client keeps its URL, so the SW tells us where to go.
  navigator.serviceWorker.addEventListener("message", (event) => {
    const msg = event?.data;
    if (!msg || msg.type !== "notification-click") return;
    routeAlertDeepLink(String(msg.url || ""));
  });
  const start = () => {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => {
        // Pull the fixed SW promptly (skipWaiting + clients.claim on activate).
        void reg.update();
      })
      .catch(() => {
        /* installability may still work later */
      });
  };
  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}


registerCanastaServiceWorker();

// Stabilize the mobile nav before the first tap: session-logged hides Mercado /
// Propósito and shows Cuenta. Applying it from the persisted JWT avoids a mid-tap
// layout shift that can land the click on Inicio.
if (hasPersistedAuthHint()) {
  document.body.classList.add("session-logged");
}
if (isMobileShell()) {
  document.body.classList.add("mobile-shell");
  if (!hasPersistedAuthHint()) {
    state.mobileAuthGate = true;
    document.documentElement.classList.add("boot-login", "boot-mobile-gate");
  }
}
syncMobileShell();
window.addEventListener("resize", () => {
  syncMobileShell();
});

window.addEventListener("popstate", () => {
  if (preferLoginFromUrl()) {
    if (isLoggedIn() || hasPersistedAuthHint()) showView("mylist", { force: true });
    else showView("login", { force: true, mobileGate: mobileLoginRequired() });
  } else goHome({ force: true });
});

if (bootDisclaimerGate({
  els,
  showView,
  preferLoginFromUrl,
  hasPersistedAuthHint,
  getView: () => state.view,
  getPendingMyListOpen: () => state.pendingMyListOpen,
  onAccepted: () => {
    bootFromUrl();
    loadHomeMovers();
    enableInstallPrompt();
    scheduleWarmTurnstile();
  },
})) {
  bootFromUrl();
  loadHomeMovers();
  enableInstallPrompt();
  // Prefetch Turnstile while the user is still on Inicio — avoids a late
  // script/iframe inject when they open login (looked like a blink).
  scheduleWarmTurnstile();
}

// If the user resizes into desktop, load movers once they become visible.
window.addEventListener("resize", () => {
  if (state.view === "home" && homeMoversViewportOk()) loadHomeMovers();
});
