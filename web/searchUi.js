/**
 * Search suggestions, text explore submit, image search.
 */

import { clearNode, el } from "./dom.js?v=1";

/** @type {any} */
let els;
/** @type {any} */
let state;
/** @type {(path: string, options?: RequestInit) => Promise<any>} */
let api;
/** @type {(opts?: object) => void} */
let startWaitScreen;
/** @type {(next?: string) => Promise<void>} */
let finishWaitScreen;
/** @type {(pct: number) => void} */
let setLoadingProgress;
/** @type {() => void} */
let hideExplore;
/** @type {(n?: number) => void} */
let showExploreSkeletons;
/** @type {(detail: any) => void} */
let renderExplore;
/** @type {(rows: any[]) => boolean} */
let renderCachedAsExploreItems;
/** @type {() => Promise<void>} */
let maybeOpenPendingCompare;
/** @type {(q: string) => void} */
let syncSearchQueryToUrl;
/** @type {string[]} */
let SEARCH_WAIT_MESSAGES;

/**
 * @param {Record<string, any>} deps
 */
export function initSearchUi(deps) {
  els = deps.els;
  state = deps.state;
  api = deps.api;
  startWaitScreen = deps.startWaitScreen;
  finishWaitScreen = deps.finishWaitScreen;
  setLoadingProgress = deps.setLoadingProgress;
  hideExplore = deps.hideExplore;
  showExploreSkeletons = deps.showExploreSkeletons;
  renderExplore = deps.renderExplore;
  renderCachedAsExploreItems = deps.renderCachedAsExploreItems;
  maybeOpenPendingCompare = deps.maybeOpenPendingCompare;
  syncSearchQueryToUrl = deps.syncSearchQueryToUrl;
  SEARCH_WAIT_MESSAGES = deps.SEARCH_WAIT_MESSAGES;
  els.q?.addEventListener("input", () => {
    scheduleSuggest();
  });

  els.q?.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (suggestState.open) {
        ev.preventDefault();
        closeSuggest();
      }
      return;
    }
    if (!suggestState.open || !suggestState.items.length) return;
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      setSuggestActive(suggestState.active + 1);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      setSuggestActive(suggestState.active < 0 ? suggestState.items.length - 1 : suggestState.active - 1);
    } else if (ev.key === "Enter" && suggestState.active >= 0) {
      ev.preventDefault();
      pickSuggest(suggestState.items[suggestState.active]);
    }
  });

  els.q?.addEventListener("blur", () => {
    // Delay so mousedown on an option can run first.
    setTimeout(() => {
      if (suggestState.picking) return;
      closeSuggest();
    }, 120);
  });

  document.addEventListener("pointerdown", (ev) => {
    if (!suggestState.open) return;
    const t = /** @type {Node | null} */ (ev.target);
    if (els.suggestList?.contains(t) || els.q === t || els.q?.contains(t)) return;
    closeSuggest();
  });

  els.popularSearches?.addEventListener("click", (ev) => {
    const button = ev.target.closest("[data-popular-query]");
    if (!button || !els.q || !els.searchForm) return;
    const query = String(button.getAttribute("data-popular-query") || "").trim();
    if (!query) return;
    els.q.value = query;
    els.searchForm.requestSubmit();
  });

  els.searchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    closeSuggest();
    const q = els.q.value.trim();
    if (els.searchResults) clearNode(els.searchResults);
    hideExplore();
    state.shareCompare = null;
    // Keep compare in the URL while a shared-link restore is pending.
    if (state.pendingCompareKey) {
      const next = new URL(window.location.href);
      if (q) next.searchParams.set("q", q);
      else next.searchParams.delete("q");
      next.searchParams.set("compare", state.pendingCompareKey);
      const target = next.pathname + next.search + next.hash;
      const current = window.location.pathname + window.location.search + window.location.hash;
      if (target !== current) history.replaceState(null, "", target);
    } else {
      syncSearchQueryToUrl(q);
    }
  
    // Reserve explore layout under the wait screen so home paint after finish has stable height.
    showExploreSkeletons(6);
  
    startWaitScreen({
      title: "Buscando en los súpers",
      query: q,
      messages: SEARCH_WAIT_MESSAGES,
      hint: "Estamos consultando 10 supermercados de Paraguay",
    });
  
    try {
      let data = { rows: [] };
      try {
        data = await api(`/api/search?q=${encodeURIComponent(q)}`);
      } catch {
        /* optional */
      }
      setLoadingProgress(35);

      let explored;
      try {
        const preferUrls = Array.isArray(state.imageGoogleLinks)
          ? state.imageGoogleLinks.slice(0, 12)
          : [];
        state.imageGoogleLinks = null;
        explored = await api("/api/explore", {
          method: "POST",
          body: JSON.stringify(
            preferUrls.length ? { q, prefer_urls: preferUrls } : { q },
          ),
        });
      } catch (err) {
        await finishWaitScreen("home");
        const showed = renderCachedAsExploreItems(data.rows || []);
        if (!showed) hideExplore();
        els.searchStatus.textContent = showed
          ? `Mostrando resultados guardados · ${err.message || "sin búsqueda en vivo"}`
          : err.message || "Sin búsqueda en vivo";
        if (showed) els.explorePanel?.scrollIntoView({ behavior: "smooth", block: "start" });
        state.pendingCompareKey = null;
        return;
      }
  
      await finishWaitScreen("home");
      const n = explored.count || explored.candidates?.length || 0;
      if (n > 0) {
        renderExplore(explored);
        const mins = Math.round((explored.cache_ttl_sec || 1200) / 60);
        const googleHits = (explored.candidates || []).filter((c) => c.from_google).length;
        const googleNote = googleHits
          ? ` · Google confirmó ${googleHits} súper(s)`
          : "";
        els.searchStatus.textContent = explored.cached
          ? `${n} producto(s)${googleNote} · caché compartida (~${mins} min)`
          : `${n} producto(s)${googleNote} · elegí uno para comparar`;
        els.explorePanel?.scrollIntoView({ behavior: "smooth", block: "start" });
        await maybeOpenPendingCompare();
      } else if (renderCachedAsExploreItems(data.rows || [])) {
        els.searchStatus.textContent = "Sin ofertas nuevas en vivo · mostrando resultados guardados";
        els.explorePanel?.scrollIntoView({ behavior: "smooth", block: "start" });
        state.pendingCompareKey = null;
      } else {
        hideExplore();
        els.searchStatus.textContent = "No encontramos productos relacionados ahora";
        state.pendingCompareKey = null;
      }
    } catch (err) {
      await finishWaitScreen("home");
      hideExplore();
      els.searchStatus.textContent = err.message || "Error de búsqueda";
      state.pendingCompareKey = null;
    }
  });

  els.imageSearchBtn?.addEventListener("click", () => {
    els.imageInput?.click();
  });

  els.imageInput?.addEventListener("change", onImageInputChange);
}


/* ——— Search suggestions (autocomplete) ——— */
const suggestState = {
  items: /** @type {string[]} */ ([]),
  active: -1,
  open: false,
  timer: /** @type {ReturnType<typeof setTimeout> | null} */ (null),
  seq: 0,
  picking: false,
};

export function closeSuggest() {
  if (suggestState.timer != null) {
    clearTimeout(suggestState.timer);
    suggestState.timer = null;
  }
  suggestState.seq += 1;
  suggestState.open = false;
  suggestState.active = -1;
  suggestState.items = [];
  if (els.suggestList) {
    els.suggestList.hidden = true;
    clearNode(els.suggestList);
  }
  els.q?.setAttribute("aria-expanded", "false");
  els.q?.removeAttribute("aria-activedescendant");
}

function setSuggestActive(index) {
  const opts = els.suggestList?.querySelectorAll('[role="option"]') || [];
  const n = opts.length;
  if (!n) {
    suggestState.active = -1;
    els.q?.removeAttribute("aria-activedescendant");
    return;
  }
  suggestState.active = ((index % n) + n) % n;
  opts.forEach((node, i) => {
    const on = i === suggestState.active;
    node.setAttribute("aria-selected", on ? "true" : "false");
    if (on) {
      const id = node.id;
      if (id) els.q?.setAttribute("aria-activedescendant", id);
      node.scrollIntoView({ block: "nearest" });
    }
  });
}

function renderSuggest(items) {
  if (!els.suggestList) return;
  clearNode(els.suggestList);
  suggestState.items = items;
  suggestState.active = -1;
  if (!items.length) {
    closeSuggest();
    return;
  }
  items.forEach((text, i) => {
    const id = `suggest-opt-${i}`;
    const opt = el(
      "li",
      {
        id,
        role: "option",
        className: "suggest-option",
        "aria-selected": "false",
        onMousedown: (ev) => {
          ev.preventDefault();
          suggestState.picking = true;
          pickSuggest(text);
        },
      },
      [text],
    );
    els.suggestList.appendChild(opt);
  });
  els.suggestList.hidden = false;
  suggestState.open = true;
  els.q?.setAttribute("aria-expanded", "true");
}

function pickSuggest(text) {
  const q = String(text || "").trim();
  closeSuggest();
  if (!els.q || !q) {
    suggestState.picking = false;
    return;
  }
  els.q.value = q;
  suggestState.picking = false;
  els.searchForm?.requestSubmit();
}

async function fetchSuggestions(raw) {
  const q = String(raw || "").trim();
  if (q.length < 2) {
    closeSuggest();
    return;
  }
  const seq = ++suggestState.seq;
  try {
    const data = await api(`/api/suggest?q=${encodeURIComponent(q)}&limit=8`);
    if (seq !== suggestState.seq) return;
    if (document.activeElement !== els.q) return;
    const items = (data.suggestions || [])
      .map((s) => (typeof s === "string" ? s : s?.text))
      .filter((t) => typeof t === "string" && t.trim())
      .map((t) => t.trim());
    renderSuggest(items);
  } catch {
    if (seq === suggestState.seq) closeSuggest();
  }
}

function scheduleSuggest() {
  if (suggestState.timer) clearTimeout(suggestState.timer);
  suggestState.timer = setTimeout(() => {
    suggestState.timer = null;
    fetchSuggestions(els.q?.value || "");
  }, 250);
}







/**
 * Downscale/compress camera photos so Vision + NVIDIA VLM stay reliable
 * (NVIDIA inline limit ~180KB; big phone photos are often 2–4MB).
 * @param {File} file
 * @returns {Promise<{ blob: Blob, type: string }>}
 */
async function prepareImageForSearch(file) {
  const type = file.type || "image/jpeg";
  if (!type.startsWith("image/") || typeof createImageBitmap !== "function") {
    return { blob: file, type };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxEdge = 1024;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close?.();
      return { blob: file, type };
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    // Aim under ~170KB so NVIDIA VLM accepts inline base64.
    let quality = 0.7;
    let blob = await new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
    });
    while (blob && blob.size > 165_000 && quality > 0.4) {
      quality -= 0.1;
      blob = await new Promise((resolve) => {
        canvas.toBlob((b) => resolve(b), "image/jpeg", quality);
      });
    }
    if (!blob || blob.size < 200) return { blob: file, type };
    return { blob, type: "image/jpeg" };
  } catch {
    return { blob: file, type };
  }
}

async function runImageSearch(file) {
  if (!file) return;
  if (!file.type?.startsWith("image/")) {
    els.searchStatus.textContent = "Elegí un archivo de imagen.";
    return;
  }
  if (file.size > 6 * 1024 * 1024) {
    els.searchStatus.textContent = "La imagen es muy grande (máx. 6 MB).";
    return;
  }

  els.imageSearchBtn?.classList.add("busy");
  els.imageSearchBtn?.setAttribute("disabled", "true");
  closeSuggest();
  els.searchStatus.textContent = "Analizando la foto del producto…";

  try {
    const prepared = await prepareImageForSearch(file);
    const res = await fetch("/api/image-search", {
      method: "POST",
      headers: { "Content-Type": prepared.type || "application/octet-stream" },
      body: prepared.blob,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.query) {
      throw new Error(data.error || "No pudimos identificar el producto.");
    }
    const links = Array.isArray(data.google_links)
      ? data.google_links.filter((l) => l?.store_id && l?.url)
      : [];
    state.imageGoogleLinks = links.length ? links : null;
    els.q.value = data.query;
    // Don't promise "Google encontró N súper(s)" until explore confirms offers —
    // Gemini often invents a single dead link that isn't a product card.
    els.searchStatus.textContent = `Detectamos: “${data.query}” · buscando…`;
    els.searchForm.requestSubmit();
  } catch (err) {
    els.searchStatus.textContent = err.message || "No se pudo analizar la imagen.";
  } finally {
    els.imageSearchBtn?.classList.remove("busy");
    els.imageSearchBtn?.removeAttribute("disabled");
  }
}

// Single native file input. The OS itself offers "Camera / Gallery / Files",
// so we don't show a custom chooser (that caused a double prompt on mobile).

function onImageInputChange(e) {
  const file = e.target.files?.[0];
  runImageSearch(file);
  e.target.value = "";
}


