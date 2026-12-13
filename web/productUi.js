/**
 * Product detail view — table, share, add to Mi lista.
 */

import { clearNode, el } from "./dom.js?v=1";
import { isLoggedIn, myListAtCap, myListFullMessage, mylistHas, mylistState } from "./mylist.js?v=29";

/** @type {any} */
let els;
/** @type {any} */
let state;
/** @type {(path: string, options?: RequestInit) => Promise<any>} */
let api;
/** @type {(name: string, opts?: object) => void} */
let showView;
/** @type {(payload: object) => Promise<boolean>} */
let requireAddToMyList;
/** @type {(statusEl: any, name: string, offer: any) => void} */
let markAddedToList;
/** @type {(o: object) => string} */
let offerSelectionKey;
/** @type {(o: object) => object|null} */
let normalizeOffer;
/** @type {(gs: number) => string} */
let formatGs;
/** @type {(opts: object) => HTMLAnchorElement|null} */
let storeVerifyLink;
/** @type {Record<string, string>} */
let STORE_LABELS;
/** @type {() => any} */
let getSubscription;
/** @type {(btn: any) => void|Promise<void>} */
let shareCurrentComparison;
/** @type {(share: any) => void} */
let syncCompareToUrl;

/**
 * @param {Record<string, any>} deps
 */
export function initProductUi(deps) {
  els = deps.els;
  state = deps.state;
  api = deps.api;
  showView = deps.showView;
  requireAddToMyList = deps.requireAddToMyList;
  markAddedToList = deps.markAddedToList;
  offerSelectionKey = deps.offerSelectionKey;
  normalizeOffer = deps.normalizeOffer;
  formatGs = deps.formatGs;
  storeVerifyLink = deps.storeVerifyLink;
  STORE_LABELS = deps.STORE_LABELS;
  getSubscription = deps.getSubscription;
  shareCurrentComparison = deps.shareCurrentComparison;
  syncCompareToUrl = deps.syncCompareToUrl;
  els.productShare?.addEventListener("click", () => {
    shareCurrentComparison(els.productShare);
  });
  
  els.addToBasket.addEventListener("click", async () => {
    if (!state.productSlug) return;
    if (mylistHas(state.productSlug)) {
      showView("mylist");
      return;
    }
    const rows = state.productRows || [];
    let offer = null;
    if (state.productOfferKey) {
      offer = rows.find((r) => offerSelectionKey(r) === state.productOfferKey) || null;
    } else if (rows.length === 1) {
      offer = rows[0];
    }
    if (rows.length > 1 && !offer) {
      if (els.addToBasketStatus) {
        els.addToBasketStatus.hidden = false;
        els.addToBasketStatus.textContent = "Elegí un súper en la tabla (círculo o Agregar)";
      }
      return;
    }
    if (offer) {
      await addProductOfferToBasket(offer);
      return;
    }
    const rawName = els.productTitle.textContent || state.productSlug;
    const name = rawName === "Cargando…" ? state.productSlug : rawName;
    const added = await requireAddToMyList({
      name,
      slug: state.productSlug,
      offers: [],
    });
    if (added && els.addToBasketStatus) {
      els.addToBasketStatus.hidden = false;
      els.addToBasketStatus.textContent = "Agregado a Mi lista";
    }
    syncProductBasketButton();
  });
}

/** Show / label #add-to-basket for the current canasta product (or hide if none). */
export function syncProductBasketButton() {
  const btn = els.addToBasket;
  if (!btn) return;
  const status = els.addToBasketStatus;
  if (!state.productSlug) {
    btn.hidden = true;
    if (status) {
      status.hidden = true;
      status.textContent = "";
    }
    syncProductShareButton();
    return;
  }
  btn.hidden = false;
  const already = mylistHas(state.productSlug);
  if (already) {
    btn.disabled = false;
    btn.textContent = "Ver Mi lista";
    btn.className = "ghost";
    if (status) {
      status.hidden = false;
      status.textContent = "Ya está en Mi lista";
    }
  } else if (isLoggedIn() && myListAtCap(getSubscription())) {
    btn.textContent = "Lista llena";
    btn.className = "ghost";
    btn.disabled = true;
    if (status) {
      status.hidden = false;
      status.textContent = myListFullMessage(getSubscription());
    }
  } else {
    btn.disabled = false;
    const rows = state.productRows || [];
    const needsPick = rows.length > 1 && !state.productOfferKey;
    btn.textContent = needsPick ? "Elegí un súper abajo" : "Agregar a Mi lista";
    btn.className = "primary";
    if (status && /Ya está en Mi lista|tope|Lista llena/.test(status.textContent || "")) {
      status.hidden = true;
      status.textContent = "";
    }
  }
  syncProductShareButton();
}

export function syncProductShareButton() {
  const btn = els.productShare;
  if (!btn) return;
  const canShare =
    state.shareCompare?.kind === "product" && state.shareCompare.slug;
  btn.hidden = !canShare;
}

export function setProductBack(viewName) {
  const back = viewName === "stats" || viewName === "mylist" ? viewName : "home";
  state.productBack = back;
  if (els.productBack) els.productBack.setAttribute("data-view", back);
}

function renderProductRows(rows, opts = {}) {
  clearNode(els.productTable);
  state.productRows = Array.isArray(rows) ? rows.slice() : [];
  state.productOfferKey = opts.selectedKey || null;
  if (!rows?.length) {
    els.productTable.appendChild(
      el("p", { className: "meta", text: "Sin ofertas en los súpers por ahora." }),
    );
    syncProductBasketButton();
    return;
  }
  const first = rows[0];
  if (!els.productTitle.textContent || els.productTitle.textContent === "Cargando…") {
    els.productTitle.textContent = first?.name || state.productSlug || "Producto";
  }
  if (first?.brand || first?.size_label) {
    els.productMeta.textContent = [first?.brand, first?.size_label].filter(Boolean).join(" · ");
  }

  // One store → preselect; several → user must pick (no silent cheapest).
  if (!state.productOfferKey && rows.length === 1) {
    state.productOfferKey = offerSelectionKey(rows[0]);
  }

  const canAddToList = Boolean(state.productSlug);
  const headCells = [
    canAddToList ? el("th", { text: "" }) : null,
    el("th", { text: "Supermercado" }),
    el("th", { text: "Precio" }),
    el("th", { text: "Link" }),
    canAddToList ? el("th", { className: "no-print", text: "Lista" }) : null,
  ].filter(Boolean);
  const table = el("table", {}, [el("thead", {}, [el("tr", {}, headCells)])]);
  const tbody = el("tbody");
  const fallbackQuery =
    state.explore.query ||
    els.productTitle?.textContent ||
    rows[0]?.name ||
    "";
  const radioName = `product-offer-${state.productSlug || "live"}`;
  for (const row of rows) {
    const key = offerSelectionKey(row);
    const link =
      storeVerifyLink({
        store_id: row.store_id,
        store_name: row.store_name,
        product_url: row.product_url || row.url,
        name: row.name,
        query: fallbackQuery,
      }) || el("span", { text: "—" });
    const cells = [];
    if (canAddToList) {
      const radio = el("input", {
        type: "radio",
        name: radioName,
        className: "offer-pick",
        value: key,
        title: "Elegir este súper",
        onChange: () => {
          state.productOfferKey = key;
          if (els.addToBasketStatus) {
            els.addToBasketStatus.hidden = true;
            els.addToBasketStatus.textContent = "";
          }
          syncProductBasketButton();
        },
      });
      if (state.productOfferKey && state.productOfferKey === key) {
        radio.checked = true;
      }
      cells.push(el("td", {}, [radio]));
    }
    cells.push(
      el("td", { text: row.store_name || STORE_LABELS[row.store_id] || row.store_id }),
      el("td", { text: formatGs(row.price_gs) }),
      el("td", {}, [link]),
    );
    if (canAddToList) {
      cells.push(
        el("td", { className: "no-print" }, [
          el("button", {
            type: "button",
            className: "ghost offer-add-btn",
            text: "Agregar",
            onClick: () => addProductOfferToBasket(row),
          }),
        ]),
      );
    }
    tbody.appendChild(el("tr", { className: "offer-row" }, cells));
  }
  table.appendChild(tbody);
  els.productTable.appendChild(table);
  if (canAddToList && rows.length > 1) {
    els.productTable.appendChild(
      el("p", {
        className: "meta offer-pick-hint no-print",
        text: "Elegí un súper (círculo) o usá Agregar en la fila. No se elige el más barato solo.",
      }),
    );
  }
  syncProductBasketButton();
}

/**
 * @param {Record<string, unknown>} offer
 * @returns {Promise<boolean>}
 */
async function addProductOfferToBasket(offer) {
  if (!state.productSlug) return false;
  if (mylistHas(state.productSlug)) {
    showView("mylist");
    return false;
  }
  const rawName = els.productTitle.textContent || state.productSlug;
  const name = rawName === "Cargando…" ? state.productSlug : rawName;
  const offers = (state.productRows || [])
    .map((r) =>
      normalizeOffer({
        store_id: r.store_id,
        store_name: r.store_name || STORE_LABELS[r.store_id] || r.store_id,
        price_gs: r.price_gs,
        name: r.name,
        url: r.product_url || r.url,
        external_id: r.external_id,
      }),
    )
    .filter(Boolean);
  const selected = normalizeOffer({
    store_id: offer.store_id,
    store_name: offer.store_name || STORE_LABELS[offer.store_id] || offer.store_id,
    price_gs: offer.price_gs,
    name: offer.name,
    url: offer.product_url || offer.url,
    external_id: offer.external_id,
  });
  const payload = {
    name,
    slug: state.productSlug,
    offers: offers.length ? offers : selected ? [selected] : [],
  };
  const added = await requireAddToMyList(payload);
  if (added) {
    markAddedToList(els.addToBasketStatus, name, selected);
    syncProductBasketButton();
  }
  return added;
}

async function refreshProduct(slugOrQuery, { isQuery = false } = {}) {
  const body = isQuery ? { q: slugOrQuery } : { slug: slugOrQuery };
  return api("/api/refresh", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * @param {string} slug
 * @param {{ live?: boolean, back?: string, name?: string }} [opts]
 */
export async function openProduct(slug, opts = {}) {
  const live = opts.live !== false;
  state.productSlug = slug;
  state.shareCompare = {
    kind: "product",
    slug: String(slug),
    title: opts.name || "",
  };
  syncCompareToUrl(state.shareCompare);
  syncProductShareButton();
  setProductBack(opts.back || "home");
  syncProductBasketButton();
  showView("product");
  clearNode(els.productTable);
  els.productTitle.textContent = opts.name || "Cargando…";
  els.productMeta.textContent = live ? "Consultando súpers en vivo…" : "";

  try {
    try {
      const cached = await api(`/api/product/${encodeURIComponent(slug)}`);
      if (cached.rows?.length) renderProductRows(cached.rows);
      else if (!opts.name) els.productTitle.textContent = slug;
    } catch {
      if (!opts.name) els.productTitle.textContent = slug;
    }

    if (!live) return;

    els.productMeta.textContent = "Actualizando precios en los supermercados…";
    const refreshed = await refreshProduct(slug);
    if (refreshed.rows?.length) {
      renderProductRows(refreshed.rows);
      els.productMeta.textContent = refreshed.skipped
        ? "Precios recientes (ya estaban al día)"
        : `Actualizado ahora · ${refreshed.offers || refreshed.rows.length} oferta(s)`;
    } else {
      els.productMeta.textContent = "No se encontraron ofertas nuevas en este momento.";
    }
  } catch (err) {
    if (!els.productTable.childNodes.length && !opts.name) {
      els.productTitle.textContent = "Error";
    }
    els.productMeta.textContent = err.message || "No se pudo actualizar";
  }
}
