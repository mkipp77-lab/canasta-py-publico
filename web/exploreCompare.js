/**
 * Explore + compare UI — live search picks, cross-store match, share links.
 * Product table / Mi lista gate stay in app.js; inject via initExploreCompare.
 */

import { clearNode, el } from "./dom.js?v=1";
import { mylistHas } from "./mylist.js?v=29";

/** @type {any} */
let state;
/** @type {any} */
let els;
/** @type {(path: string, options?: RequestInit) => Promise<any>} */
let api;
/** @type {(name: string, opts?: object) => void} */
let showView;
/** @type {(slug: string, opts?: object) => void|Promise<void>} */
let openProduct;
/** @type {(payload: object) => Promise<boolean>} */
let requireAddToMyList;
/** @type {(statusEl: HTMLElement|null, name: string, offer: object|null) => void} */
let markAddedToList;
/** @type {(o: object) => string} */
let offerSelectionKey;
/** @type {(o: object) => object|null} */
let normalizeOffer;
/** @type {(gs: number) => string} */
let formatGs;
/** @type {(opts: object) => HTMLAnchorElement|null} */
let storeVerifyLink;
/** @type {(url: unknown, alt?: string) => HTMLElement} */
let productThumb;
/** @type {Record<string, string>} */
let STORE_LABELS;

/**
 * @param {{
 *   state: object,
 *   els: object,
 *   api: Function,
 *   showView: Function,
 *   openProduct: Function,
 *   requireAddToMyList: Function,
 *   markAddedToList: Function,
 *   offerSelectionKey: Function,
 *   normalizeOffer: Function,
 *   formatGs: Function,
 *   storeVerifyLink: Function,
 *   productThumb: Function,
 *   STORE_LABELS: Record<string, string>,
 * }} deps
 */
export function initExploreCompare(deps) {
  state = deps.state;
  els = deps.els;
  api = deps.api;
  showView = deps.showView;
  openProduct = deps.openProduct;
  requireAddToMyList = deps.requireAddToMyList;
  markAddedToList = deps.markAddedToList;
  offerSelectionKey = deps.offerSelectionKey;
  normalizeOffer = deps.normalizeOffer;
  formatGs = deps.formatGs;
  storeVerifyLink = deps.storeVerifyLink;
  productThumb = deps.productThumb;
  STORE_LABELS = deps.STORE_LABELS;
}


const COMPARE_WAIT_MESSAGES = [
  "Comparando en los súpers…",
  "La IA ordena bloques de productos parecidos…",
  "Alineando ofertas de la misma búsqueda…",
  "Separando coincidencias de cercanos…",
  "Emparejando precios entre góndolas…",
  "Casi listo, armando la comparación…",
];

/** @type {{ msgTimer: number|null, token: number }} */
const compareWaitState = {
  msgTimer: null,
  token: 0,
};

function groupSearchRows(rows) {
  const map = new Map();
  for (const row of rows) {
    const cur = map.get(row.slug) || {
      slug: row.slug,
      name: row.name,
      brand: row.brand,
      size_label: row.size_label,
      best: row.price_gs,
      stores: 0,
      storeSet: new Set(),
    };
    cur.best = Math.min(cur.best, row.price_gs);
    cur.storeSet.add(row.store_id);
    cur.stores = cur.storeSet.size;
    map.set(row.slug, cur);
  }
  return [...map.values()];
}

function renderSearchResults(rows) {
  // Legacy canasta-cache cards removed — everything goes in the explore list.
  if (els.searchResults) clearNode(els.searchResults);
  void rows;
}

/**
 * Show canasta/cache hits inside the same results list (no separate box).
 * @param {Array<Record<string, unknown>>} rows
 */
export function renderCachedAsExploreItems(rows) {
  const grouped = groupSearchRows(rows);
  if (!grouped.length) return false;

  els.explorePanel.hidden = false;
  els.exploreHint.textContent =
    "Resultados guardados de búsquedas anteriores. Tocá uno para ver precios, o buscá de nuevo si no aparece lo que querés.";
  clearNode(els.exploreList);
  clearCompareOut();
  state.explore.query = (els.q?.value || "").trim();
  state.explore.candidates = [];

  for (const item of grouped) {
    els.exploreList.appendChild(
      el("div", { className: "explore-item" }, [
        el("div", { className: "explore-item-main explore-item-main--solo" }, [
          el("div", {}, [
            el("p", { className: "name", text: item.name }),
            el("p", {
              className: "meta",
              text: [item.brand, item.size_label].filter(Boolean).join(" · ") || "Canasta",
            }),
          ]),
          el("p", { className: "price", text: `Desde ${formatGs(item.best)}` }),
        ]),
        el("button", {
          type: "button",
          className: "ghost explore-match-btn",
          text: "Ver precios",
          onClick: () => openProduct(item.slug, { live: false }),
        }),
      ]),
    );
  }
  return true;
}

export function syncSearchQueryToUrl(query) {
  const q = String(query || "").trim();
  const next = new URL(window.location.href);
  if (q) next.searchParams.set("q", q);
  else next.searchParams.delete("q");
  next.searchParams.delete("compare");
  const target = next.pathname + next.search + next.hash;
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (target !== current) {
    history.replaceState(null, "", target);
  }
}

/**
 * Absolute URL that restores a comparison for another person.
 * Explore: `/?q=...&compare=store_id:external_id`
 * Canasta product: `/?compare=slug`
 * @param {{ kind: "explore", query: string, store_id: string, external_id: string } | { kind: "product", slug: string }} share
 */
function buildCompareShareUrl(share) {
  const url = new URL(window.location.origin + (window.location.pathname || "/"));
  if (share?.kind === "product" && share.slug) {
    url.searchParams.set("compare", String(share.slug).trim());
    return url.toString();
  }
  if (share?.kind === "explore" && share.store_id && share.external_id) {
    const q = String(share.query || "").trim();
    if (q) url.searchParams.set("q", q);
    url.searchParams.set(
      "compare",
      `${String(share.store_id).trim()}:${String(share.external_id).trim()}`,
    );
    return url.toString();
  }
  return url.toString();
}

/**
 * Reflect the active comparison in the address bar.
 * Keep short `/c/:id` paths as-is so shared links stay clean after open.
 * @param {{ kind: "explore", query: string, store_id: string, external_id: string } | { kind: "product", slug: string } | null} share
 */
export function syncCompareToUrl(share) {
  if (!share) return;
  if (/^\/c\/[a-z0-9]+$/i.test(window.location.pathname || "")) return;
  const absolute = buildCompareShareUrl(share);
  const next = new URL(absolute);
  const target = next.pathname + next.search + next.hash;
  const current = window.location.pathname + window.location.search + window.location.hash;
  if (target !== current) {
    history.replaceState(null, "", target);
  }
}

/**
 * Build a slim snapshot for Supabase share cache (explore + compare).
 * @returns {{ explore?: object, compare?: object }|null}
 */
function buildShareSnapshot() {
  const candidates = Array.isArray(state.explore.candidates) ? state.explore.candidates : [];
  const compare = state.lastCompareDetail;
  if (!candidates.length && !compare?.matches?.length) return null;
  /** @type {{ explore?: object, compare?: object }} */
  const snapshot = {};
  if (candidates.length) {
    snapshot.explore = {
      query: state.explore.query || "",
      suggested_slug: state.explore.suggested_slug || null,
      suggested_name: state.explore.suggested_name || null,
      candidates,
      count: candidates.length,
    };
  }
  if (compare?.matches?.length) {
    snapshot.compare = compare;
  }
  return snapshot.explore || snapshot.compare ? snapshot : null;
}

/**
 * Create a short `/c/<id>` share URL (falls back to long `?compare=` URL).
 * @param {{ kind: "explore", query: string, store_id: string, external_id: string, title?: string, image?: string } | { kind: "product", slug: string, title?: string, image?: string }} share
 * @returns {Promise<string>}
 */
async function createShortShareUrl(share) {
  const longUrl = buildCompareShareUrl(share);
  let compare = "";
  let q = "";
  if (share?.kind === "product" && share.slug) {
    compare = String(share.slug).trim();
  } else if (share?.kind === "explore" && share.store_id && share.external_id) {
    compare = `${String(share.store_id).trim()}:${String(share.external_id).trim()}`;
    q = String(share.query || "").trim();
  }
  if (!compare) return longUrl;
  try {
    const snapshot = share?.kind === "explore" ? buildShareSnapshot() : null;
    const detail = state.lastCompareDetail;
    const sourceMatch =
      Array.isArray(detail?.matches) &&
      (detail.matches.find((m) => m?.is_source) || detail.matches[0] || null);
    const title =
      String(share.title || "").trim() ||
      String(detail?.product_name || sourceMatch?.name || "").trim() ||
      "";
    const image =
      share.image ||
      sourceMatch?.image_url ||
      null;
    const body = {
      compare,
      ...(q ? { q } : {}),
      ...(title ? { title: title.slice(0, 200) } : {}),
      ...(image ? { image: String(image) } : {}),
      ...(snapshot ? { snapshot } : {}),
    };
    const created = await api("/api/share", {
      method: "POST",
      body: JSON.stringify(body),
    });
    if (created?.id) {
      state.lastShareId = String(created.id).toLowerCase();
    }
    if (created?.url) return String(created.url);
    if (created?.id) {
      return `${window.location.origin}/c/${String(created.id).toLowerCase()}`;
    }
  } catch {
    /* fall back to long URL */
  }
  return longUrl;
}

/**
 * Prefer an existing `/c/:id` (boot or last create); otherwise create one.
 * @returns {Promise<{ id: string|null, url: string|null }>}
 */
async function ensureCompareShareForFeedback() {
  const existing = state.shareBootId || state.lastShareId;
  if (existing) {
    return {
      id: String(existing).toLowerCase(),
      url: `${window.location.origin}/c/${String(existing).toLowerCase()}`,
    };
  }
  if (!state.shareCompare) return { id: null, url: null };
  const url = await createShortShareUrl(state.shareCompare);
  const m = String(url || "").match(/\/c\/([a-z0-9]{4,16})/i);
  if (m) {
    state.lastShareId = m[1].toLowerCase();
    return { id: state.lastShareId, url };
  }
  return { id: null, url: url || null };
}

/**
 * @param {HTMLButtonElement | null | undefined} btn
 * @param {string} [okLabel]
 */
function flashCopied(btn, okLabel = "Enlace copiado") {
  if (!btn) return;
  const prev = btn.textContent;
  btn.textContent = okLabel;
  btn.classList.add("copied");
  setTimeout(() => {
    btn.textContent = prev;
    btn.classList.remove("copied");
  }, 1600);
}

/**
 * Copy text to clipboard with a temporary-input fallback (mobile-friendly).
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextToClipboard(text) {
  const value = String(text || "");
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.width = "1px";
    ta.style.height = "1px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, value.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (ok) return true;
  } catch {
    /* fall through */
  }
  window.prompt("Copiá este enlace:", value);
  return false;
}

/**
 * Copy a link to the current comparison result (prefers short `/c/<id>`).
 * @param {HTMLButtonElement | null | undefined} [btn]
 */
export async function shareCurrentComparison(btn) {
  const share = state.shareCompare;
  if (!share) {
    if (els.searchStatus) els.searchStatus.textContent = "Compará un producto primero para compartir.";
    return;
  }
  if (btn) btn.disabled = true;
  try {
    const url = await createShortShareUrl(share);
    syncCompareToUrl(share);
    const ok = await copyTextToClipboard(url);
    flashCopied(btn);
    if (els.searchStatus) {
      els.searchStatus.textContent = ok ? "Enlace copiado" : "Enlace listo para copiar";
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Find an explore candidate by `store_id:external_id`.
 * @param {string} key
 */
function findCandidateByCompareKey(key) {
  const raw = String(key || "").trim();
  if (!raw.includes(":")) return null;
  const colon = raw.indexOf(":");
  const storeId = raw.slice(0, colon);
  const externalId = raw.slice(colon + 1);
  if (!storeId || !externalId) return null;
  return (
    (state.explore.candidates || []).find(
      (c) =>
        String(c.store_id) === storeId && String(c.external_id) === String(externalId),
    ) || null
  );
}

/**
 * After explore results load, open a shared comparison if `pendingCompareKey` is set.
 * When restoring an expired `/c/:id`, refresh the Supabase snapshot afterward.
 */
export async function maybeOpenPendingCompare() {
  const key = state.pendingCompareKey;
  if (!key) return;
  state.pendingCompareKey = null;
  const product = findCandidateByCompareKey(key);
  if (!product) {
    if (els.searchStatus) {
      els.searchStatus.textContent =
        "No encontramos esa oferta en los resultados actuales. Elegí un producto y compará de nuevo.";
    }
    return;
  }
  await matchProductAcross(product);
  await maybeRefreshShareCache();
}

/**
 * Refresh Supabase share snapshot after a live restore of an expired link.
 */
async function maybeRefreshShareCache() {
  const id = state.shareBootId;
  if (!id) return;
  const snapshot = buildShareSnapshot();
  if (!snapshot) return;
  try {
    await api(`/api/share/${encodeURIComponent(id)}/refresh`, {
      method: "POST",
      body: JSON.stringify({
        snapshot,
        ...(state.shareCompare?.title ? { title: state.shareCompare.title } : {}),
        ...(state.shareCompare?.image ? { image: state.shareCompare.image } : {}),
      }),
    });
  } catch {
    /* non-fatal */
  }
}

export function hideExplore() {
  els.explorePanel.hidden = true;
  clearNode(els.exploreList);
  clearCompareOut();
  state.explore = {
    query: "",
    suggested_slug: null,
    suggested_name: null,
    candidates: [],
  };
  state.lastCompareDetail = null;
}

/**
 * Fixed-height placeholders while POST /api/explore runs (CLS).
 * @param {number} [count]
 */
export function showExploreSkeletons(count = 6) {
  if (!els.exploreList || !els.explorePanel) return;
  clearCompareOut();
  clearNode(els.exploreList);
  els.explorePanel.hidden = false;
  if (els.exploreHint) {
    els.exploreHint.textContent = "Buscando ofertas en los súpers…";
  }
  const n = Math.max(3, Math.min(10, Number(count) || 6));
  for (let i = 0; i < n; i += 1) {
    els.exploreList.appendChild(
      el(
        "div",
        {
          className: "explore-item explore-item--skeleton",
          "aria-hidden": "true",
        },
        [
          el("div", { className: "explore-item-main" }, [
            el("div", { className: "explore-thumb explore-thumb--skeleton" }),
            el("div", { className: "explore-item-body" }, [
              el("div", { className: "explore-skel-line explore-skel-line--title" }),
              el("div", { className: "explore-skel-line explore-skel-line--meta" }),
            ]),
            el("div", { className: "explore-skel-line explore-skel-line--price" }),
          ]),
          el("div", { className: "explore-skel-btn" }),
        ],
      ),
    );
  }
}

export function renderExplore(detail) {
  state.explore.query = detail.query || "";
  state.explore.suggested_slug = detail.suggested_slug || null;
  state.explore.suggested_name = detail.suggested_name || null;
  state.explore.candidates = Array.isArray(detail.candidates) ? detail.candidates : [];
  clearNode(els.exploreList);
  clearCompareOut();

  if (!state.explore.candidates.length) {
    els.explorePanel.hidden = true;
    return;
  }

  els.explorePanel.hidden = false;
  const hintParts = [
    "Elegí un producto y tocá Comparar: se muestran ofertas de esta misma búsqueda en otros súpers. Confirmá si son el mismo.",
  ];
  if (detail.cached) {
    hintParts.unshift("Resultados desde caché compartida.");
  }
  if (state.explore.suggested_name) {
    hintParts.push(`Sugerencia de canasta: ${state.explore.suggested_name}.`);
  }
  els.exploreHint.textContent = hintParts.join(" ");

  for (const c of state.explore.candidates) {
    const nameChildren = [el("p", { className: "name", text: c.name })];
    const verify = storeVerifyLink({
      store_id: c.store_id,
      store_name: c.store_name,
      url: c.url,
      name: c.name,
      query: state.explore.query || c.name,
    });
    if (verify) nameChildren.push(verify);
    nameChildren.push(el("p", { className: "meta", text: c.store_name || c.store_id }));

    const compareBtn = el("button", {
      type: "button",
      className: "ghost explore-match-btn",
      text: "Comparar",
      onClick: (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        matchProductAcross(c);
      },
    });

    els.exploreList.appendChild(
      el("div", { className: "explore-item" }, [
        el("div", { className: "explore-item-main" }, [
          productThumb(c.image_url, c.name),
          el("div", { className: "explore-item-body" }, nameChildren),
          el("p", { className: "price", text: formatGs(c.price_gs) }),
        ]),
        compareBtn,
      ]),
    );
  }
}

function stopCompareWait() {
  if (compareWaitState.msgTimer != null) {
    clearInterval(compareWaitState.msgTimer);
    compareWaitState.msgTimer = null;
  }
  compareWaitState.token += 1;
}

/**
 * Inline wait panel in `#explore-compare-out` while compare-explore runs.
 * Lighter than the full-page search wait screen.
 * @param {string} [productName]
 */
function showCompareWait(productName) {
  if (!els.exploreCompareOut) return;
  stopCompareWait();
  const token = compareWaitState.token;
  clearNode(els.exploreCompareOut);

  const msgEl = el("p", {
    className: "compare-wait-message",
    text: COMPARE_WAIT_MESSAGES[0],
  });
  const blocks = el("div", { className: "compare-wait-blocks", "aria-hidden": "true" }, [
    el("span", { className: "compare-wait-block compare-wait-block--a" }),
    el("span", { className: "compare-wait-block compare-wait-block--b" }),
    el("span", { className: "compare-wait-block compare-wait-block--match" }),
    el("span", { className: "compare-wait-block compare-wait-block--c" }),
  ]);

  els.exploreCompareOut.appendChild(
    el("div", { className: "compare-wait", role: "status", "aria-live": "polite", "aria-busy": "true" }, [
      el("div", { className: "compare-wait-stage" }, [
        blocks,
        el("div", { className: "compare-wait-rail", "aria-hidden": "true" }, [
          el("span", { className: "compare-wait-rail-bar" }),
        ]),
        el("p", { className: "compare-wait-title", text: "Comparando en los súpers…" }),
        productName
          ? el("p", { className: "compare-wait-product", text: `«${String(productName).slice(0, 80)}»` })
          : null,
        msgEl,
      ]),
    ]),
  );
  showCompareOut();

  let msgIndex = 0;
  compareWaitState.msgTimer = window.setInterval(() => {
    if (token !== compareWaitState.token || !msgEl.isConnected) {
      stopCompareWait();
      return;
    }
    msgIndex = (msgIndex + 1) % COMPARE_WAIT_MESSAGES.length;
    msgEl.classList.add("is-fading");
    window.setTimeout(() => {
      if (token !== compareWaitState.token || !msgEl.isConnected) return;
      msgEl.textContent = COMPARE_WAIT_MESSAGES[msgIndex];
      msgEl.classList.remove("is-fading");
    }, 220);
  }, 2400);
}

function clearCompareOut() {
  stopCompareWait();
  if (!els.exploreCompareOut) return;
  clearNode(els.exploreCompareOut);
  els.exploreCompareOut.hidden = true;
  els.explorePanel?.classList.remove("has-compare");
}

function showCompareOut() {
  if (!els.exploreCompareOut) return;
  els.exploreCompareOut.hidden = false;
  els.explorePanel?.classList.add("has-compare");
  requestAnimationFrame(() => {
    els.exploreCompareOut.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

/**
 * Stable basket id for a compare result (canasta slug when known).
 * @param {{ product_name?: string, matches?: Array<Record<string, unknown>> }} detail
 */
function basketIdFromCompare(detail) {
  const slug = state.explore.suggested_slug;
  if (slug) return slug;
  const source =
    (detail.matches || []).find((m) => m.is_source) || (detail.matches || [])[0] || null;
  if (source?.store_id && source?.external_id) {
    return `live:${source.store_id}:${source.external_id}`;
  }
  const name = String(detail.product_name || source?.name || "producto")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  return `live:${name || "producto"}`;
}

/**
 * Build API payload for Mi lista from a compare detail + selected match.
 * @param {{ product_name?: string, matches?: Array<Record<string, unknown>> }} detail
 * @param {Record<string, unknown>|null|undefined} selectedMatch
 */
function mylistPayloadFromCompare(detail, selectedMatch) {
  const matches = Array.isArray(detail.matches) ? detail.matches : [];
  const source = matches.find((m) => m.is_source) || matches[0];
  const slug = state.explore.suggested_slug || null;
  const offers = matches
    .filter((m) => m && m.store_id && Number(m.price_gs) > 0)
    .map((m) =>
      normalizeOffer({
        store_id: m.store_id,
        store_name: m.store_name || STORE_LABELS[m.store_id] || m.store_id,
        price_gs: m.price_gs,
        name: m.name,
        url: m.url || null,
        external_id: m.external_id,
      }),
    )
    .filter(Boolean);
  const name =
    detail.product_name ||
    selectedMatch?.name ||
    source?.name ||
    state.explore.suggested_name ||
    "Producto";
  const idKey = slug || basketIdFromCompare(detail);
  return {
    id: idKey,
    name: String(name).slice(0, 160),
    slug,
    offers,
    selected: selectedMatch ? normalizeOffer(selectedMatch) : null,
  };
}

/**
 * Resolve the match the user picked (radio) or the only match.
 * @param {{ matches?: Array<Record<string, unknown>> }} detail
 */
function resolveCompareSelectedMatch(detail) {
  const matches = (Array.isArray(detail?.matches) ? detail.matches : []).filter(
    (m) => m && m.store_id && Number(m.price_gs) > 0,
  );
  if (!matches.length) return null;
  if (matches.length === 1) return matches[0];
  if (!state.compareOfferKey) return null;
  return matches.find((m) => offerSelectionKey(m) === state.compareOfferKey) || null;
}

/**
 * Action bar for explore comparison: share + add to Mi lista.
 * @param {{ product_name?: string, matches?: Array<Record<string, unknown>> }|null} detail
 */
function appendCompareBasketAction(detail) {
  const matches = (Array.isArray(detail?.matches) ? detail.matches : []).filter(
    (m) => m && m.store_id && Number(m.price_gs) > 0,
  );
  const preview = mylistPayloadFromCompare(detail || {}, matches[0] || null);
  const actions = [];
  const status = el("span", { className: "meta compare-list-status", text: "" });

  const canShare =
    state.shareCompare?.kind === "explore" &&
    state.shareCompare.store_id &&
    state.shareCompare.external_id;
  if (canShare) {
    const shareBtn = el("button", {
      type: "button",
      className: "ghost share-compare-btn",
      text: "Compartir comparación",
      onClick: () => shareCurrentComparison(shareBtn),
    });
    actions.push(shareBtn);
  }

  if (preview?.name) {
    const already =
      mylistHas(preview.id) || (preview.slug && mylistHas(preview.slug));
    if (already) status.textContent = "Ya está en Mi lista";
    const needsPick = !already && matches.length > 1 && !state.compareOfferKey;
    const btn = el("button", {
      type: "button",
      className: already ? "ghost" : "primary",
      text: already
        ? "Ver Mi lista"
        : needsPick
          ? "Elegí un súper abajo"
          : "Agregar a Mi lista",
      onClick: async () => {
        if (mylistHas(preview.id) || (preview.slug && mylistHas(preview.slug))) {
          showView("mylist");
          return;
        }
        const selected = resolveCompareSelectedMatch(detail || {});
        if (!selected) {
          status.textContent =
            matches.length > 1
              ? "Elegí un súper (círculo) o «Agregar a Mi lista»"
              : "No hay oferta para agregar";
          return;
        }
        const item = mylistPayloadFromCompare(detail || {}, selected);
        const added = await requireAddToMyList({
          name: item.name,
          slug: item.slug,
          offers: item.offers,
        });
        if (added) {
          btn.textContent = "Ver Mi lista";
          btn.className = "ghost";
          markAddedToList(status, item.name, item.selected);
        }
      },
    });
    actions.push(btn);
  }

  if (!actions.length) return;

  els.exploreCompareOut.appendChild(
    el("div", { className: "compare-list-actions" }, [...actions, status]),
  );
}

/**
 * @param {Record<string, unknown>} match
 * @param {{ product_name?: string, matches?: Array<Record<string, unknown>> }} detail
 */
async function addCompareMatchToBasket(match, detail) {
  const preview = mylistPayloadFromCompare(detail, match);
  if (!preview?.name) return false;
  if (mylistHas(preview.id) || (preview.slug && mylistHas(preview.slug))) {
    showView("mylist");
    return false;
  }
  state.compareOfferKey = offerSelectionKey(match);
  const added = await requireAddToMyList({
    name: preview.name,
    slug: preview.slug,
    offers: preview.offers,
  });
  if (added) {
    markAddedToList(els.searchStatus, preview.name, preview.selected);
    const status = els.exploreCompareOut?.querySelector(".compare-list-status");
    const btns = els.exploreCompareOut?.querySelectorAll(".compare-list-actions > button") || [];
    for (const btn of btns) {
      if (btn.classList.contains("share-compare-btn")) continue;
      btn.textContent = "Ver Mi lista";
      btn.className = "ghost";
    }
    if (status) {
      markAddedToList(status, preview.name, preview.selected);
    }
  }
  return added;
}

function renderCrossStoreMatch(detail) {
  stopCompareWait();
  clearNode(els.exploreCompareOut);
  state.lastCompareDetail = detail && typeof detail === "object" ? detail : null;
  const matches = Array.isArray(detail.matches) ? detail.matches : [];
  const suggestions = Array.isArray(detail.suggestions) ? detail.suggestions : [];
  const source = matches.find((m) => m.is_source) || matches[0];
  state.compareOfferKey = null;
  const pricedMatches = matches.filter((m) => m && m.store_id && Number(m.price_gs) > 0);
  if (pricedMatches.length === 1) {
    state.compareOfferKey = offerSelectionKey(pricedMatches[0]);
  }

  if (source?.store_id && source?.external_id) {
    state.shareCompare = {
      kind: "explore",
      query: detail.search_query || state.explore.query || detail.product_name || "",
      store_id: String(source.store_id),
      external_id: String(source.external_id),
      title: detail.product_name || source.name || "",
      image: source.image_url || null,
    };
  }
  if (state.shareCompare?.kind === "explore") {
    syncCompareToUrl(state.shareCompare);
  }

  els.exploreCompareOut.appendChild(
    el("h3", { className: "section-title", text: "Comparación" }),
  );
  // Share + list actions at the top so they are always visible (not buried under cards).
  appendCompareBasketAction(detail);

  if (!matches.length) {
    els.exploreCompareOut.appendChild(
      el("p", {
        className: "meta",
        text: "No hay otras ofertas en esta búsqueda. Probá con otras palabras.",
      }),
    );
    showCompareOut();
    return;
  }

  const summaryParts = [`Comparando: ${detail.product_name || source?.name || "producto"}`];
  if (detail.savings_gs > 0) {
    summaryParts.push(`rango hasta ${formatGs(detail.savings_gs)}`);
  }
  summaryParts.push("misma búsqueda · sin auto-match");
  els.exploreCompareOut.appendChild(el("p", { className: "meta", text: summaryParts.join(" · ") }));
  if (pricedMatches.length > 1) {
    els.exploreCompareOut.appendChild(
      el("p", {
        className: "meta offer-pick-hint",
        text: "Para la lista: elegí un súper (círculo) o «Agregar a Mi lista» en la tarjeta.",
      }),
    );
  }

  const compareQuery = detail.search_query || state.explore.query || detail.product_name || "";
  const radioName = "compare-offer-pick";
  for (const m of matches) {
    const link = storeVerifyLink({
      store_id: m.store_id,
      store_name: m.store_name,
      url: m.url,
      name: m.name,
      query: compareQuery || m.name,
    });
    let tag = "Candidato de la búsqueda";
    if (m.is_source) tag = "Tu elección";
    else if (m.confirmed) tag = "Confirmado por usuarios";
    else if (m.provisional) tag = "Sugerido (misma búsqueda)";

    const actions = [];
    const key = offerSelectionKey(m);
    const canAdd = Boolean(m.store_id && Number(m.price_gs) > 0);
    if (canAdd) {
      const radio = el("input", {
        type: "radio",
        name: radioName,
        className: "offer-pick",
        value: key,
        title: "Elegir este súper para la lista",
        onChange: () => {
          state.compareOfferKey = key;
          const topBtn = els.exploreCompareOut?.querySelector(
            ".compare-list-actions button.primary",
          );
          const topStatus = els.exploreCompareOut?.querySelector(".compare-list-status");
          if (topBtn) topBtn.textContent = "Agregar a Mi lista";
          if (topStatus) {
            topStatus.textContent = `${m.store_name || STORE_LABELS[m.store_id] || m.store_id} seleccionado`;
          }
        },
      });
      if (state.compareOfferKey === key) radio.checked = true;
      actions.push(
        radio,
        el("button", {
          type: "button",
          className: "primary offer-add-btn",
          text: "Agregar a Mi lista",
          onClick: () => addCompareMatchToBasket(m, detail),
        }),
      );
    }
    if (!m.is_source && source) {
      if (!m.confirmed) {
        actions.push(
          el("button", {
            type: "button",
            className: "ghost link-confirm-btn",
            text: "Es el mismo",
            onClick: () => confirmExploreLink(source, m, true),
          }),
        );
      }
      actions.push(
        el("button", {
          type: "button",
          className: "ghost link-reject-btn",
          text: m.confirmed ? "Quitar vínculo" : "No es",
          onClick: () => confirmExploreLink(source, m, false),
        }),
      );
    }

    els.exploreCompareOut.appendChild(
      el("article", { className: "card compare-card" }, [
        productThumb(m.image_url, m.name),
        el("div", { className: "compare-card-body" }, [
          el("p", { className: "linkish", text: `${m.store_name || m.store_id} · ${tag}` }),
          el("p", { className: "price", text: formatGs(m.price_gs) }),
          el("p", { className: "meta", text: m.name }),
          link,
          actions.length ? el("div", { className: "compare-link-actions" }, actions) : null,
        ].filter(Boolean)),
      ]),
    );
  }

  const shown = new Set(matches.map((m) => `${m.store_id}:${m.external_id}`));
  const extras = suggestions.filter(
    (s) => !shown.has(`${s.store_id}:${s.external_id}`) && s.match_score >= 0.25,
  );
  if (extras.length && source) {
    els.exploreCompareOut.appendChild(
      el("p", {
        className: "meta",
        text: "Otras ofertas de esta búsqueda (por si el sugerido no es el correcto):",
      }),
    );
    for (const s of extras.slice(0, 8)) {
      const extraLink = storeVerifyLink({
        store_id: s.store_id,
        store_name: s.store_name,
        url: s.url,
        name: s.name,
        query: compareQuery || s.name,
      });
      const extraActions = [
        el("button", {
          type: "button",
          className: "ghost link-confirm-btn",
          text: "Es el mismo",
          onClick: () => confirmExploreLink(source, s, true),
        }),
        el("button", {
          type: "button",
          className: "ghost link-reject-btn",
          text: "No es",
          onClick: () => confirmExploreLink(source, s, false),
        }),
      ];
      if (s.store_id && Number(s.price_gs) > 0) {
        extraActions.unshift(
          el("button", {
            type: "button",
            className: "primary offer-add-btn",
            text: "Agregar a Mi lista",
            onClick: () =>
              addCompareMatchToBasket(s, {
                ...detail,
                matches: [...matches, s],
              }),
          }),
        );
      }
      els.exploreCompareOut.appendChild(
        el("article", { className: "card compare-card compare-card-alt" }, [
          productThumb(s.image_url, s.name),
          el("div", { className: "compare-card-body" }, [
            el("p", { className: "linkish", text: `${s.store_name || s.store_id}` }),
            el("p", { className: "price", text: formatGs(s.price_gs) }),
            el("p", { className: "meta", text: s.name }),
            extraLink,
            el("div", { className: "compare-link-actions" }, extraActions),
          ].filter(Boolean)),
        ]),
      );
    }
  }

  renderFeedbackForm(detail);
  showCompareOut();
}

async function confirmExploreLink(source, other, isSame) {
  try {
    await api("/api/link", {
      method: "POST",
      body: JSON.stringify({
        action: isSame ? "confirm" : "reject",
        a: {
          store_id: source.store_id,
          external_id: source.external_id,
          name: source.name,
          price_gs: source.price_gs,
          url: source.url,
          image_url: source.image_url,
        },
        b: {
          store_id: other.store_id,
          external_id: other.external_id,
          name: other.name,
          price_gs: other.price_gs,
          url: other.url,
          image_url: other.image_url,
        },
      }),
    });
    els.searchStatus.textContent = isSame
      ? "Vínculo guardado — gracias."
      : "Marcado como distinto.";
    const product =
      state.explore.candidates.find(
        (c) =>
          c.store_id === source.store_id &&
          String(c.external_id) === String(source.external_id),
      ) || source;
    await matchProductAcross(product);
  } catch (err) {
    els.searchStatus.textContent = err.message || "No se pudo guardar el vínculo";
  }
}

function renderFeedbackForm(detail) {
  const wrap = el("div", { className: "feedback", id: "match-feedback" });
  wrap.appendChild(
    el("p", {
      className: "meta",
      text: "¿Te sirvió esta comparación?",
    }),
  );
  const thumbs = el("div", {
    className: "thumbs",
    role: "group",
    "aria-label": "Calidad de la comparación",
  });
  const status = el("p", { className: "meta feedback-status" });

  /**
   * @param {"up"|"down"} vote
   * @param {HTMLButtonElement} clicked
   */
  async function castVote(vote, clicked) {
    thumbs.querySelectorAll(".thumb-btn").forEach((b) => {
      b.disabled = true;
      b.classList.toggle("on", b === clicked);
    });
    status.textContent = "Guardando…";
    try {
      let share = { id: state.shareBootId || state.lastShareId || null, url: null };
      if (vote === "down") {
        share = await ensureCompareShareForFeedback();
      } else if (share.id) {
        share.url = `${window.location.origin}/c/${share.id}`;
      }
      const source =
        (Array.isArray(detail.matches) &&
          (detail.matches.find((m) => m?.is_source) || detail.matches[0])) ||
        null;
      const compareKey =
        state.shareCompare?.kind === "explore" &&
        state.shareCompare.store_id &&
        state.shareCompare.external_id
          ? `${state.shareCompare.store_id}:${state.shareCompare.external_id}`
          : source
            ? `${source.store_id}:${source.external_id}`
            : "";
      await api("/api/compare-feedback", {
        method: "POST",
        body: JSON.stringify({
          vote,
          product_name: detail.product_name || detail.query || "",
          search_query: detail.search_query || state.explore.query || "",
          matches: detail.matches || [],
          missing: detail.missing || [],
          seed: source,
          compare: compareKey,
          share_id: share.id,
          share_url: share.url,
          snapshot: vote === "down" ? buildShareSnapshot() : undefined,
          paradigm: detail.paradigm || "explore_compare",
        }),
      });
      status.textContent =
        vote === "down"
          ? "Gracias — quedó marcado para revisar."
          : "¡Gracias! Nos alegra que te haya servido.";
    } catch (err) {
      status.textContent = err.message || "No se pudo guardar";
      thumbs.querySelectorAll(".thumb-btn").forEach((b) => {
        b.disabled = false;
        b.classList.remove("on");
      });
    }
  }

  const upBtn = el("button", {
    type: "button",
    className: "thumb-btn thumb-up",
    "aria-label": "Bien — comparación útil",
    onClick: async (ev) => castVote("up", /** @type {HTMLButtonElement} */ (ev.currentTarget)),
  });
  upBtn.appendChild(el("span", { className: "thumb-icon", text: "👍", "aria-hidden": "true" }));
  upBtn.appendChild(el("span", { className: "thumb-label", text: "Bien" }));

  const downBtn = el("button", {
    type: "button",
    className: "thumb-btn thumb-down",
    "aria-label": "Mal — comparación poco útil",
    onClick: async (ev) => castVote("down", /** @type {HTMLButtonElement} */ (ev.currentTarget)),
  });
  downBtn.appendChild(el("span", { className: "thumb-icon", text: "👎", "aria-hidden": "true" }));
  downBtn.appendChild(el("span", { className: "thumb-label", text: "Mal" }));

  thumbs.appendChild(upBtn);
  thumbs.appendChild(downBtn);
  wrap.appendChild(thumbs);
  wrap.appendChild(status);
  els.exploreCompareOut.appendChild(wrap);
}

async function matchProductAcross(product) {
  // Shareable deep link as soon as the user picks a product to compare.
  if (product?.store_id && product?.external_id) {
    state.shareCompare = {
      kind: "explore",
      query: state.explore.query || product.name || "",
      store_id: String(product.store_id),
      external_id: String(product.external_id),
      title: product.name || "",
      image: product.image_url || null,
    };
  }

  els.explorePanel.hidden = false;
  showCompareWait(product?.name || "");
  els.searchStatus.textContent = "Comparando en los súpers…";

  try {
    const detail = await api("/api/compare-explore", {
      method: "POST",
      body: JSON.stringify({
        product: {
          name: product.name,
          store_id: product.store_id,
          external_id: product.external_id,
          price_gs: product.price_gs,
          url: product.url,
          image_url: product.image_url || null,
        },
        candidates: state.explore.candidates,
        query: state.explore.query || product.name,
      }),
    });
    stopCompareWait();
    renderCrossStoreMatch(detail);
    const n = (detail.matches || []).filter((m) => !m.is_source).length;
    els.searchStatus.textContent =
      n > 0
        ? `Otras ofertas en ${n} súper(s) de esta búsqueda` +
          (detail.savings_gs > 0 ? ` · diferencia hasta ${formatGs(detail.savings_gs)}` : "")
        : "Solo esta oferta en la búsqueda actual — probá otras palabras";
  } catch (err) {
    stopCompareWait();
    clearNode(els.exploreCompareOut);
    els.exploreCompareOut.appendChild(
      el("h3", { className: "section-title", text: "Comparación" }),
    );
    els.exploreCompareOut.appendChild(
      el("p", { className: "meta", text: err.message || "No se pudo comparar" }),
    );
    showCompareOut();
    els.searchStatus.textContent = err.message || "Error al comparar";
  }
}

/**
 * Apply q + compare boot params (long URL or short-link payload).
 * Cache hit: render explore + compare from snapshot (no wait / live scrape).
 * @param {{ q?: string|null, compare?: string|null, cached?: boolean, expired?: boolean, snapshot?: { explore?: object, compare?: object }|null, id?: string }} boot
 */
export function applyCompareBoot(boot) {
  const q = String(boot?.q || "").trim();
  const compare = String(boot?.compare || "").trim();
  if (boot?.id) state.shareBootId = String(boot.id).toLowerCase();

  if (compare && !compare.includes(":")) {
    openProduct(compare);
    return;
  }

  const snapshot = boot?.snapshot && typeof boot.snapshot === "object" ? boot.snapshot : null;
  const cacheHit =
    boot?.cached === true &&
    snapshot &&
    (Array.isArray(snapshot.explore?.candidates) || Array.isArray(snapshot.compare?.matches));

  if (cacheHit) {
    if (q.length >= 2 && els.q) els.q.value = q;
    // Don't override an in-progress Mi lista login (showView locks when logged out).
    if (state.view !== "mylist" && !state.pendingMyListOpen) {
      showView("home");
    }
    if (snapshot.explore?.candidates?.length) {
      renderExplore({
        ...snapshot.explore,
        cached: true,
      });
    }
    if (snapshot.compare?.matches?.length) {
      els.explorePanel.hidden = false;
      renderCrossStoreMatch({ ...snapshot.compare, cached: true });
      const n = (snapshot.compare.matches || []).filter((m) => !m.is_source).length;
      if (els.searchStatus) {
        els.searchStatus.textContent =
          n > 0
            ? `Comparación compartida (caché) · ${n} súper(s)`
            : "Comparación compartida (caché)";
      }
    } else if (compare.includes(":")) {
      state.pendingCompareKey = compare;
      maybeOpenPendingCompare();
    }
    return;
  }

  if (compare.includes(":")) {
    state.pendingCompareKey = compare;
  }

  if (q.length < 2 || !els.q || !els.searchForm) {
    if (state.pendingCompareKey) {
      state.pendingCompareKey = null;
    }
    return;
  }
  els.q.value = q;
  // Defer so listeners and layout are ready (esp. on mobile).
  requestAnimationFrame(() => {
    els.searchForm.requestSubmit();
  });
}
