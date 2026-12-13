/**
 * Mercado (stats board), home movers, trend chart, admin market refresh stream.
 * Mi lista board reuses exported scorers / pills / openTrendChart.
 */

import { clearNode, el } from "./dom.js?v=1";
import {
  addToMyListApi,
  apiAuth,
  apiAuthStream,
  isLoggedIn,
  myListAtCap,
  myListFullMessage,
  mylistHas,
  mylistState,
} from "./mylist.js?v=29";

/** @type {any} */
let els;
/** @type {(path: string, options?: RequestInit) => Promise<any>} */
let api;
/** @type {(gs: number) => string} */
let formatGs;
/** @type {Record<string, string>} */
let STORE_LABELS;
/** @type {(name: string, opts?: object) => void} */
let showView;
/** @type {(slug: string, opts?: object) => void|Promise<void>} */
let openProduct;
/** @type {() => any} */
let getSubscription;
/** @type {(session?: any) => boolean} */
let isAdminSession;
/** @type {(msg: string) => void} */
let setAdminStatus;

/**
 * @param {{
 *   els: object,
 *   api: Function,
 *   formatGs: Function,
 *   STORE_LABELS: Record<string, string>,
 *   showView: Function,
 *   openProduct: Function,
 *   getSubscription: () => any,
 *   isAdminSession: Function,
 *   setAdminStatus: Function,
 * }} deps
 */
export function initMercadoStats(deps) {
  els = deps.els;
  api = deps.api;
  formatGs = deps.formatGs;
  STORE_LABELS = deps.STORE_LABELS;
  showView = deps.showView;
  openProduct = deps.openProduct;
  getSubscription = deps.getSubscription;
  isAdminSession = deps.isAdminSession;
  setAdminStatus = deps.setAdminStatus;

  els.statsRange?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".range-tab");
    if (!btn) return;
    const days = Number(btn.getAttribute("data-days")) || 30;
    if (days === statsState.days) return;
    statsState.days = days;
    els.statsRange.querySelectorAll(".range-tab").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    // Changing period exits DB search and reloads trends.
    clearMercadoSearch({ reload: true });
  });

  els.statsCategoryToggle?.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (statsState.searchActive) return;
    toggleStatsCategoryMenu();
  });
  els.statsCategoryMenu?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".stats-category-option");
    if (!btn || statsState.searchActive) return;
    const cat = btn.getAttribute("data-category") || "all";
    setStatsCategory(cat);
  });
  document.addEventListener("click", (ev) => {
    if (!els.statsCategoryWrap?.classList.contains("is-open")) return;
    if (els.statsCategoryWrap.contains(ev.target)) return;
    closeStatsCategoryMenu();
  });

  els.statsSearchForm?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    await runMercadoSearch(els.statsQ?.value || "");
  });
  els.statsSearchClear?.addEventListener("click", () => {
    clearMercadoSearch({ reload: false });
  });

  els.chartCloseBtn?.addEventListener("click", closeTrendChart);
  els.chartOverlay?.addEventListener("click", (ev) => {
    if (ev.target === els.chartOverlay) closeTrendChart();
  });
  els.chartPeriod?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".range-tab");
    if (!btn || !chartState.open) return;
    const period = btn.getAttribute("data-period") || "day";
    if (period === chartState.period) return;
    applyChartPeriod(period);
    syncChartTabs();
    loadChartSeries();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (els.statsCategoryWrap?.classList.contains("is-open")) {
        closeStatsCategoryMenu();
        return;
      }
      if (chartState.open) closeTrendChart();
    }
  });
}


/**
 * @type {{ days: number, loading: boolean, refreshing: boolean, loaded: boolean,
 *   loadedAt: number, sortKey: string, sortDir: number, scored: Array<any>,
 *   category: string, searchActive: boolean, searchQuery: string, searchRows: Array<any> }}
 */
export const statsState = {
  days: 7,
  loading: false,
  /** True while Actualizar (fresh=1) is in flight — drives spinner UI. */
  refreshing: false,
  loaded: false,
  loadedAt: 0,
  sortKey: "movers",
  sortDir: 1,
  scored: [],
  /** Active Mercado category filter (`all` or a section id). */
  category: "all",
  /** True while showing `/api/search` results (never scrape). */
  searchActive: false,
  searchQuery: "",
  searchRows: [],
};

/** Display order / labels for Mercado category sections. */
const MERCADO_CATEGORIES = [
  { id: "almacen", label: "Almacén" },
  { id: "frescos", label: "Frescos" },
  { id: "lacteos", label: "Lácteos" },
  { id: "carnicos", label: "Cárnicos" },
  { id: "panaderia", label: "Panadería" },
  { id: "bebidas", label: "Bebidas" },
  { id: "limpieza", label: "Limpieza" },
  { id: "higiene", label: "Higiene" },
  { id: "otros", label: "Otros" },
];

const MERCADO_CATEGORY_IDS = new Set(MERCADO_CATEGORIES.map((c) => c.id));

/**
 * Map DB category to a Mercado display section.
 * `lista` (list_backed) → Otros so it is not confused with the Mi lista tab.
 * @param {string|null|undefined} raw
 */
export function normalizeMercadoCategory(raw) {
  const c = String(raw || "")
    .trim()
    .toLowerCase();
  if (!c || c === "lista" || c === "canasta") return "otros";
  if (MERCADO_CATEGORY_IDS.has(c)) return c;
  return "otros";
}

function mercadoCategoryLabel(id) {
  if (id === "all") return "Todos";
  return MERCADO_CATEGORIES.find((c) => c.id === id)?.label || "Otros";
}

function closeStatsCategoryMenu() {
  const wrap = els.statsCategoryWrap;
  const toggle = els.statsCategoryToggle;
  const menu = els.statsCategoryMenu;
  if (!wrap) return;
  wrap.classList.remove("is-open");
  if (toggle) toggle.setAttribute("aria-expanded", "false");
  if (menu) menu.hidden = true;
}

function openStatsCategoryMenu() {
  const wrap = els.statsCategoryWrap;
  const toggle = els.statsCategoryToggle;
  const menu = els.statsCategoryMenu;
  if (!wrap || statsState.searchActive) return;
  wrap.classList.add("is-open");
  if (toggle) toggle.setAttribute("aria-expanded", "true");
  if (menu) menu.hidden = false;
}

function toggleStatsCategoryMenu() {
  if (els.statsCategoryWrap?.classList.contains("is-open")) closeStatsCategoryMenu();
  else openStatsCategoryMenu();
}

/** @param {string} cat */
function setStatsCategory(cat) {
  const next = cat || "all";
  const changed = next !== statsState.category;
  statsState.category = next;
  syncStatsCategoryTabs();
  closeStatsCategoryMenu();
  if (changed && statsState.scored?.length && !statsState.searchActive) {
    renderStatsList(statsState.scored, statsState.days);
  }
}

function syncStatsCategoryTabs() {
  const wrap = els.statsCategoryWrap;
  const muted = Boolean(statsState.searchActive);
  wrap?.classList.toggle("is-muted", muted);
  if (els.statsCategoryToggle) els.statsCategoryToggle.disabled = muted;
  if (muted) closeStatsCategoryMenu();

  if (els.statsCategoryValue) {
    els.statsCategoryValue.textContent = mercadoCategoryLabel(statsState.category);
  }
  wrap?.classList.toggle("has-filter", statsState.category !== "all");

  els.statsCategoryMenu?.querySelectorAll(".stats-category-option").forEach((btn) => {
    const active = btn.getAttribute("data-category") === statsState.category;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
}

function syncStatsSearchClear() {
  if (!els.statsSearchClear) return;
  els.statsSearchClear.hidden = !statsState.searchActive;
}

/** Home discovery uses cached 7-day trends; it never requests a live refresh. */
const homeMoversState = {
  loading: false,
  loadedAt: 0,
};

/** Chart period presets: one tab sets both lookback and aggregation. */
const CHART_PERIODS = {
  day: { days: 30, grain: "day", label: "últimos 30 días" },
  month: { days: 90, grain: "month", label: "últimos 3 meses" },
  year: { days: 365, grain: "month", label: "último año" },
};

/** @type {{ open: boolean, slug: string|null, name: string, period: keyof typeof CHART_PERIODS, days: number, grain: string, series: Array<any>, loading: boolean }} */
const chartState = {
  open: false,
  slug: null,
  name: "",
  period: "day",
  days: 30,
  grain: "day",
  series: [],
  loading: false,
};

/** @param {keyof typeof CHART_PERIODS | string} period */
function applyChartPeriod(period) {
  const preset = CHART_PERIODS[period] || CHART_PERIODS.day;
  chartState.period = CHART_PERIODS[period] ? period : "day";
  chartState.days = preset.days;
  chartState.grain = preset.grain;
}

/** Map Estadística range tabs → chart Día / Mes / Año presets. */
function chartPeriodForStatsDays(days) {
  const n = Number(days) || 30;
  if (n >= 365) return "year";
  if (n >= 90) return "month";
  return "day";
}

const MONTHS_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** Refetch Estadística if data is older than this (ms). */
const STATS_CLIENT_TTL_MS = 60_000;

/** @param {{ slug?: string|null, product_id?: string|null, id?: string|null }} g */
function mercadoProductOnList(g) {
  if (g?.slug && mylistHas(g.slug)) return true;
  const pid = g?.product_id || g?.id;
  return Boolean(pid && mylistHas(pid));
}

/**
 * Add a Mercado (trends) product to Mi lista without leaving the board.
 * @param {{ name: string, slug?: string|null, product_id?: string|null }} g
 * @param {HTMLButtonElement} btn
 */
async function addMercadoToMyList(g, btn) {
  const payload = {
    name: String(g?.name || "").slice(0, 160),
    slug: g?.slug || null,
    offers: [],
  };
  if (!payload.name) return;

  if (!isLoggedIn()) {
    mylistState.pendingAdd = payload;
    showView("mylist");
    if (els.statsStatus) {
      els.statsStatus.textContent = "Iniciá sesión para guardar en Mi lista.";
    }
    return;
  }

  if (mercadoProductOnList(g)) {
    showView("mylist");
    return;
  }

  if (myListAtCap(getSubscription())) {
    if (els.statsStatus) {
      els.statsStatus.textContent = myListFullMessage(getSubscription());
    }
    return;
  }

  btn.disabled = true;
  try {
    const data = await addToMyListApi(payload);
    mylistState.loadedAt = 0;
    if (els.statsStatus) {
      els.statsStatus.textContent = data?.already
        ? "Ya estaba en Mi lista."
        : `Agregado a Mi lista: ${payload.name}`;
    }
    if (statsState.searchActive) {
      renderMercadoSearchResults(statsState.searchRows, statsState.searchQuery);
    } else if (statsState.scored?.length) {
      renderStatsList(statsState.scored, statsState.days);
    }
  } catch (e) {
    btn.disabled = false;
    if (els.statsStatus) {
      els.statsStatus.textContent = e?.message || "No se pudo agregar.";
    }
    if (e?.code === "auth_required" || e?.status === 401) {
      mylistState.pendingAdd = payload;
      showView("mylist");
    }
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, props = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "text") node.textContent = String(v);
    else if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  return node;
}

function shortDay(iso) {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("es-PY", { day: "2-digit", month: "2-digit" });
}

/** Calendar day YYYY-MM-DD in America/Asunción (or passthrough for date-only). */
export function asuncionDay(isoOrDay) {
  const s = String(isoOrDay || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s.slice(0, 10)) && s.length <= 10) return s.slice(0, 10);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10) || "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Asuncion" }).format(d);
}

/**
 * Group trend rows into per-product series.
 * Accepts compact API shape (product + series[{day,p,sid,sc}]) or legacy flat day×product.
 * @param {Array<Record<string, any>>} rows
 */
export function groupTrends(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];

  // Compact /api/trends (trends-v7): already aggregated per product.
  if (Array.isArray(rows[0]?.series)) {
    return rows
      .map((r) => {
        const series = (Array.isArray(r.series) ? r.series : [])
          .filter((pt) => pt && pt.day != null && Number.isFinite(Number(pt.p ?? pt.price ?? pt.best_price_gs)))
          .map((pt) => {
            const sid = pt.sid || pt.store_id || pt.best_store_id || null;
            return {
              day: String(pt.day).slice(0, 10),
              price: Number(pt.p ?? pt.price ?? pt.best_price_gs),
              store_id: sid,
              store_name:
                pt.store_name ||
                pt.best_store_name ||
                (sid ? STORE_LABELS[sid] || sid : null),
              store_count: Number(pt.sc ?? pt.store_count) || 0,
              updated_at: pt.updated_at || null,
            };
          })
          .sort((a, b) => String(a.day).localeCompare(String(b.day)));
        const last = series[series.length - 1];
        return {
          slug: r.slug,
          product_id: r.product_id || null,
          name: r.name,
          brand: r.brand,
          size_label: r.size_label,
          category: r.category || "otros",
          series,
          updated_at: r.updated_at || last?.updated_at || last?.day || null,
        };
      })
      .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  }

  const map = new Map();
  for (const r of rows) {
    const cur = map.get(r.slug) || {
      slug: r.slug,
      product_id: r.product_id || null,
      name: r.name,
      brand: r.brand,
      size_label: r.size_label,
      category: r.category || "otros",
      series: [],
    };
    if (r.product_id) cur.product_id = r.product_id;
    if (r.day != null && Number.isFinite(Number(r.best_price_gs))) {
      cur.series.push({
        day: r.day,
        price: Number(r.best_price_gs),
        store_id: r.best_store_id,
        store_name: r.best_store_name || STORE_LABELS[r.best_store_id] || r.best_store_id,
        store_count: Number(r.store_count) || 0,
        updated_at: r.updated_at || null,
      });
    }
    map.set(r.slug, cur);
  }
  for (const g of map.values()) {
    g.series.sort((a, b) => String(a.day).localeCompare(String(b.day)));
    const last = g.series[g.series.length - 1];
    // Prefer API updated_at (live scraped_at for today); else latest series day.
    g.updated_at = last?.updated_at || last?.day || null;
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Inline SVG sparkline of best price over time.
 * @param {Array<{ day: string, price: number }>} series
 * @param {string} trend "down" | "up" | "flat"
 */
export function sparkline(series, trend) {
  const w = 240;
  const h = 56;
  const pad = 6;
  const svg = svgEl("svg", {
    class: "spark",
    viewBox: `0 0 ${w} ${h}`,
    width: w,
    height: h,
    role: "img",
    "aria-label": "Evolución del precio",
    preserveAspectRatio: "none",
  });
  const pts = series.filter((p) => Number.isFinite(p.price));
  if (pts.length < 2) {
    svg.appendChild(
      svgEl("line", { x1: pad, y1: h / 2, x2: w - pad, y2: h / 2, class: "spark-flat" }),
    );
    return svg;
  }
  const prices = pts.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;
  const stepX = (w - pad * 2) / (pts.length - 1);
  const coords = pts.map((p, i) => {
    const x = pad + i * stepX;
    const y = pad + (1 - (p.price - min) / span) * (h - pad * 2);
    return [x, y];
  });
  const color =
    trend === "down" ? "var(--ok, #1a7f37)" : trend === "up" ? "var(--danger, #c02626)" : "#6b7280";

  const area = svgEl("polygon", {
    class: "spark-area",
    points:
      `${coords[0][0]},${h - pad} ` +
      coords.map(([x, y]) => `${x},${y}`).join(" ") +
      ` ${coords[coords.length - 1][0]},${h - pad}`,
    fill: color,
  });
  area.style.opacity = "0.12";
  svg.appendChild(area);

  const line = svgEl("polyline", {
    class: "spark-line",
    points: coords.map(([x, y]) => `${x},${y}`).join(" "),
    fill: "none",
    stroke: color,
    "stroke-width": 2.5,
    "stroke-linejoin": "round",
    "stroke-linecap": "round",
  });
  svg.appendChild(line);

  const [lx, ly] = coords[coords.length - 1];
  svg.appendChild(svgEl("circle", { cx: lx, cy: ly, r: 3.5, fill: color }));
  return svg;
}

export function formatChartDay(iso) {
  const parts = String(iso).slice(0, 10).split("-");
  if (parts.length < 3) return String(iso);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!m || !d) return String(iso);
  return `${d} ${MONTHS_SHORT[m - 1] || ""}`;
}

/** ISO week key YYYY-Www for grouping. */
function weekKey(isoDay) {
  const d = new Date(`${String(isoDay).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(d.getTime())) return String(isoDay);
  const day = d.getDay() || 7;
  d.setDate(d.getDate() + 4 - day);
  const year = d.getFullYear();
  const yearStart = new Date(year, 0, 1);
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

function formatWeekLabel(key) {
  const m = /^(\d{4})-W(\d{2})$/.exec(key);
  if (!m) return key;
  return `Sem ${Number(m[2])} · ${m[1]}`;
}

function formatMonthLabel(ym) {
  const parts = String(ym).split("-");
  if (parts.length < 2) return String(ym);
  const month = Number(parts[1]);
  return `${MONTHS_SHORT[month - 1] || parts[1]} ${parts[0]}`;
}

/**
 * Aggregate daily series to day/week/month (last price in each bucket).
 * @param {Array<{ day: string, price: number, store_id?: string, store_name?: string }>} series
 * @param {"day"|"week"|"month"} grain
 */
function aggregateSeries(series, grain) {
  const pts = series.filter((p) => Number.isFinite(p.price));
  if (grain === "day") {
    return pts.map((p) => ({ ...p, label: formatChartDay(p.day) }));
  }
  const map = new Map();
  for (const p of pts) {
    const key = grain === "week" ? weekKey(p.day) : String(p.day).slice(0, 7);
    map.set(key, p);
  }
  return [...map.entries()].map(([key, p]) => ({
    ...p,
    label: grain === "week" ? formatWeekLabel(key) : formatMonthLabel(key),
  }));
}

function chartTrendColor(dir) {
  return dir === "down" ? "var(--ok, #1a7f37)" : dir === "up" ? "var(--danger, #c02626)" : "#6b7280";
}

function niceTicks(min, max, count = 4) {
  if (!(max > min)) return [min];
  const span = max - min;
  const step = span / Math.max(count - 1, 1);
  const ticks = [];
  for (let i = 0; i < count; i += 1) ticks.push(min + step * i);
  return ticks;
}

/**
 * Full price history SVG with axes and hover tips.
 * @param {Array<{ day: string, price: number, label?: string, store_name?: string }>} points
 * @param {string} trendDir
 */
function renderPriceChart(points, trendDir) {
  const w = 640;
  const h = 280;
  const padL = 58;
  const padR = 16;
  const padT = 16;
  const padB = 42;
  const svg = svgEl("svg", {
    class: "price-chart",
    viewBox: `0 0 ${w} ${h}`,
    role: "img",
    "aria-label": "Gráfico de evolución del precio",
  });

  const pts = points.filter((p) => Number.isFinite(p.price));
  if (pts.length < 1) {
    svg.appendChild(
      svgEl("text", {
        class: "price-chart-empty",
        x: w / 2,
        y: h / 2,
        text: "Sin datos en este período",
      }),
    );
    return svg;
  }

  const prices = pts.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const color = chartTrendColor(trendDir);

  const xAt = (i) => (pts.length === 1 ? padL + plotW / 2 : padL + (i / (pts.length - 1)) * plotW);
  const yAt = (price) => padT + (1 - (price - min) / span) * plotH;

  for (const tick of niceTicks(min, max, 4)) {
    const y = yAt(tick);
    svg.appendChild(
      svgEl("line", {
        class: "price-chart-grid",
        x1: padL,
        y1: y,
        x2: w - padR,
        y2: y,
      }),
    );
    svg.appendChild(
      svgEl("text", {
        class: "price-chart-axis",
        x: padL - 8,
        y: y + 4,
        "text-anchor": "end",
        text: formatGs(Math.round(tick)),
      }),
    );
  }

  const labelEvery = Math.max(1, Math.ceil(pts.length / 6));
  pts.forEach((p, i) => {
    if (i % labelEvery !== 0 && i !== pts.length - 1) return;
    svg.appendChild(
      svgEl("text", {
        class: "price-chart-axis",
        x: xAt(i),
        y: h - 12,
        "text-anchor": "middle",
        text: p.label || formatChartDay(p.day),
      }),
    );
  });

  const coords = pts.map((p, i) => [xAt(i), yAt(p.price)]);

  if (coords.length >= 2) {
    const area = svgEl("polygon", {
      class: "price-chart-area",
      points:
        `${coords[0][0]},${padT + plotH} ` +
        coords.map(([x, y]) => `${x},${y}`).join(" ") +
        ` ${coords[coords.length - 1][0]},${padT + plotH}`,
      fill: color,
    });
    svg.appendChild(area);
    svg.appendChild(
      svgEl("polyline", {
        class: "price-chart-line",
        points: coords.map(([x, y]) => `${x},${y}`).join(" "),
        stroke: color,
      }),
    );
  }

  pts.forEach((p, i) => {
    const [x, y] = coords[i];
    const tip = `${p.label || formatChartDay(p.day)} · ${formatGs(p.price)}${
      p.store_name ? ` · ${p.store_name}` : ""
    }`;
    const dot = svgEl("circle", {
      class: "price-chart-dot",
      cx: x,
      cy: y,
      r: i === pts.length - 1 ? 5 : 3.5,
      fill: color,
    });
    dot.addEventListener("mouseenter", () => showChartTip(tip));
    dot.addEventListener("focus", () => showChartTip(tip));
    dot.addEventListener("click", (ev) => {
      ev.stopPropagation();
      showChartTip(tip);
    });
    svg.appendChild(dot);
  });

  return svg;
}

function showChartTip(text) {
  if (!els.chartTip) return;
  els.chartTip.hidden = false;
  els.chartTip.textContent = text;
}

function renderChartSummary(points) {
  clearNode(els.chartSummary);
  const period = periodDelta(points);
  const prices = points.map((p) => p.price).filter(Number.isFinite);
  if (!prices.length) {
    els.chartSummary.appendChild(el("p", { className: "meta", text: "Sin datos." }));
    return;
  }
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const last = points[points.length - 1];
  const changeText =
    period.diff === 0
      ? "Sin cambio"
      : `${period.dir === "down" ? "▼" : "▲"} ${Math.abs(period.pct).toFixed(1)}%`;

  const stat = (label, value, extraClass = "") =>
    el("div", { className: "chart-stat" }, [
      el("span", { className: "chart-stat-label", text: label }),
      el("span", { className: `chart-stat-value ${extraClass}`.trim(), text: value }),
    ]);

  els.chartSummary.append(
    stat("Actual", last ? formatGs(last.price) : "—"),
    stat("Mín / Máx", `${formatGs(min)} · ${formatGs(max)}`),
    stat("Variación", changeText, period.dir === "down" ? "price-down" : period.dir === "up" ? "price-up" : ""),
  );
}

function syncChartTabs() {
  els.chartPeriod?.querySelectorAll(".range-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.getAttribute("data-period") === chartState.period);
  });
}

function paintTrendChart() {
  if (!els.chartCanvas) return;
  clearNode(els.chartCanvas);
  if (els.chartTip) {
    els.chartTip.hidden = true;
    els.chartTip.textContent = "";
  }
  const points = aggregateSeries(chartState.series, chartState.grain);
  const period = periodDelta(points);
  renderChartSummary(points);
  els.chartCanvas.appendChild(renderPriceChart(points, period.dir));
  if (els.chartStatus) {
    const n = points.length;
    const grainLabel = chartState.grain === "month" ? "meses" : "días";
    const periodLabel = CHART_PERIODS[chartState.period]?.label || "";
    els.chartStatus.textContent = n
      ? `${n} ${grainLabel} · ${periodLabel}`
      : "Sin puntos en este período.";
  }
}

async function loadChartSeries() {
  const slug = chartState.slug;
  if (!slug) return;
  chartState.loading = true;
  if (els.chartStatus) els.chartStatus.textContent = "Cargando historial…";
  try {
    let series = [];
    if (chartState.days === statsState.days) {
      const cached = statsState.scored.find((x) => x.g.slug === slug);
      series = cached?.g.series ? [...cached.g.series] : [];
      if (!series.length) {
        const data = await api(`/api/trends?days=${chartState.days}`);
        const groups = groupTrends(data.rows || []);
        series = groups.find((x) => x.slug === slug)?.series || [];
      }
    } else {
      const data = await api(`/api/trends?days=${chartState.days}`);
      const groups = groupTrends(data.rows || []);
      series = groups.find((x) => x.slug === slug)?.series || [];
    }
    if (chartState.slug !== slug) return;
    chartState.series = series;
    paintTrendChart();
  } catch (err) {
    if (els.chartStatus) els.chartStatus.textContent = err.message || "No se pudo cargar el gráfico.";
    clearNode(els.chartCanvas);
    clearNode(els.chartSummary);
  } finally {
    chartState.loading = false;
  }
}

export function closeTrendChart() {
  const overlay = els.chartOverlay;
  if (!overlay) return;
  chartState.open = false;
  chartState.slug = null;
  overlay.classList.remove("open");
  overlay.hidden = true;
  overlay.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
}

/**
 * @param {{ slug: string, name: string, series?: Array<any> }} group
 */
export function openTrendChart(group) {
  if (!els.chartOverlay || !group?.slug) return;
  chartState.open = true;
  chartState.slug = group.slug;
  chartState.name = group.name || group.slug;
  applyChartPeriod(chartPeriodForStatsDays(statsState.days));
  chartState.series = Array.isArray(group.series) ? [...group.series] : [];

  if (els.chartTitle) els.chartTitle.textContent = chartState.name;
  if (els.chartSubtitle) {
    els.chartSubtitle.textContent = "Precio más barato del día · tocá un punto para ver detalle";
  }
  syncChartTabs();

  const overlay = els.chartOverlay;
  overlay.hidden = false;
  overlay.classList.add("open");
  overlay.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";

  if (chartState.series.length && chartState.days === statsState.days) {
    paintTrendChart();
  }
  loadChartSeries();
}

/** Latest and previous distinct-day points for a series. */
export function trendDelta(series) {
  const pts = series.filter((p) => Number.isFinite(p.price));
  if (!pts.length) return { last: null, prev: null, diff: 0, pct: 0, dir: "flat" };
  const last = pts[pts.length - 1];
  const prev = pts.length >= 2 ? pts[pts.length - 2] : null;
  const diff = prev ? last.price - prev.price : 0;
  const pct = prev && prev.price ? (diff / prev.price) * 100 : 0;
  const dir = diff < 0 ? "down" : diff > 0 ? "up" : "flat";
  return { last, prev, diff, pct, dir };
}

/** Change across the whole visible window (first vs last point). */
export function periodDelta(series) {
  const pts = series.filter((p) => Number.isFinite(p.price));
  if (pts.length < 2) {
    return { diff: 0, pct: 0, dir: "flat", first: pts[0] || null, last: pts[pts.length - 1] || null };
  }
  const first = pts[0];
  const last = pts[pts.length - 1];
  const diff = last.price - first.price;
  const pct = first.price ? (diff / first.price) * 100 : 0;
  const dir = diff < 0 ? "down" : diff > 0 ? "up" : "flat";
  return { diff, pct, dir, first, last };
}

function renderHomeMover(item) {
  const { g, p } = item;
  const last = p.last;
  const storeName = last?.store_name || STORE_LABELS[last?.store_id] || last?.store_id || "—";
  const directionLabel = p.dir === "down" ? "bajó" : "subió";
  const openItem = () => openProduct(g.slug, { back: "home", name: g.name });
  const button = el(
    "button",
    {
      type: "button",
      className: `home-mover-card ${p.dir}`,
      "aria-label": `${g.name}: ${directionLabel} ${Math.abs(p.pct).toFixed(1)}%, ${formatGs(last.price)}`,
      onClick: openItem,
    },
    [
      el("span", { className: "home-mover-name", text: g.name }),
      el("span", { className: "home-mover-price", text: formatGs(last.price) }),
      el("span", {
        className: `change-pill ${p.dir}`,
        text: `${p.dir === "down" ? "▼" : "▲"} ${Math.abs(p.pct).toFixed(1)}%`,
      }),
      el("span", { className: "home-mover-meta", text: `Más barato en ${storeName}` }),
    ],
  );
  return el("div", { className: "home-mover-item", role: "listitem" }, [button]);
}

export function homeMoversViewportOk() {
  try {
    return window.matchMedia("(min-width: 720px)").matches;
  } catch {
    return true;
  }
}

function renderHomeMovers(scored) {
  if (!els.homeMoversDown || !els.homeMoversUp || !els.homeMoversContent) return;
  clearNode(els.homeMoversDown);
  clearNode(els.homeMoversUp);

  const eligible = scored.filter(
    ({ g, p }) =>
      g?.slug &&
      p?.last &&
      Number.isFinite(Number(p.last.price)) &&
      Number.isFinite(Number(p.pct)) &&
      p.diff !== 0,
  );
  const down = eligible
    .filter(({ p }) => p.dir === "down")
    .sort((a, b) => a.p.pct - b.p.pct)
    .slice(0, 8);
  const up = eligible
    .filter(({ p }) => p.dir === "up")
    .sort((a, b) => b.p.pct - a.p.pct)
    .slice(0, 8);

  const downGroup = els.homeMoversDown.closest(".home-movers-group");
  const upGroup = els.homeMoversUp.closest(".home-movers-group");
  if (downGroup) downGroup.hidden = down.length === 0;
  if (upGroup) upGroup.hidden = up.length === 0;
  down.forEach((item) => els.homeMoversDown.appendChild(renderHomeMover(item)));
  up.forEach((item) => els.homeMoversUp.appendChild(renderHomeMover(item)));

  const hasMovers = down.length > 0 || up.length > 0;
  els.homeMoversContent.hidden = !hasMovers;
  if (els.homeMoversStatus) {
    els.homeMoversStatus.hidden = hasMovers;
    els.homeMoversStatus.textContent = hasMovers
      ? ""
      : "Todavía no hay suficientes cambios de precio esta semana.";
  }
}

export async function loadHomeMovers(force = false) {
  if (!els.homeMovers || homeMoversState.loading) return;
  // Mobile hides #home-movers — skip the trends fetch on narrow viewports.
  if (!force && !homeMoversViewportOk()) return;
  const stale = !homeMoversState.loadedAt || Date.now() - homeMoversState.loadedAt > 5 * 60_000;
  if (!force && !stale) return;

  homeMoversState.loading = true;
  if (els.homeMoversStatus && !homeMoversState.loadedAt) {
    els.homeMoversStatus.hidden = false;
    els.homeMoversStatus.textContent = "Cargando movimientos…";
  }
  try {
    const data = await api("/api/trends?days=7");
    const scored = groupTrends(data.rows || []).map((g) => ({
      g,
      p: periodDelta(g.series),
    }));
    renderHomeMovers(scored);
    homeMoversState.loadedAt = Date.now();
  } catch {
    if (els.homeMoversContent) els.homeMoversContent.hidden = true;
    if (els.homeMoversStatus) {
      els.homeMoversStatus.hidden = false;
      els.homeMoversStatus.textContent = "No pudimos cargar los movimientos ahora.";
    }
  } finally {
    homeMoversState.loading = false;
  }
}

export function storeBadge(storeId, storeName) {
  return el("span", {
    className: `store-badge store-${storeId || "x"}`,
    text: storeName || STORE_LABELS[storeId] || storeId || "—",
  });
}

export function changePill(d) {
  const arrow = d.dir === "down" ? "▼" : d.dir === "up" ? "▲" : "•";
  const has = d.diff !== 0;
  const text = has ? `${arrow} ${Math.abs(d.pct).toFixed(2)}%` : `${arrow} 0.00%`;
  return el("span", { className: `change-pill ${d.dir}`, text });
}

export function periodPill(p, days) {
  const arrow = p.dir === "down" ? "▼" : p.dir === "up" ? "▲" : "•";
  const text = p.diff !== 0 ? `${arrow} ${Math.abs(p.pct).toFixed(1)}%` : "—";
  const n = Number(days) || 0;
  const label = n === 1 ? "1 día" : `${n} días`;
  return el("span", { className: `change-pill ${p.dir}`, text, title: `Cambio en ${label}` });
}

const PRICE_INF = Number.POSITIVE_INFINITY;

function lastPriceOf(x) {
  return x.d.last ? x.d.last.price : PRICE_INF;
}

/** Sort scored rows by the active column. */
function sortStatsRows(scored) {
  const dir = statsState.sortDir;
  const rows = [...scored];
  switch (statsState.sortKey) {
    case "price":
      rows.sort((a, b) => (lastPriceOf(a) - lastPriceOf(b)) * dir);
      break;
    case "name":
      rows.sort((a, b) => a.g.name.localeCompare(b.g.name) * dir);
      break;
    case "day":
      rows.sort((a, b) => (a.d.pct - b.d.pct) * dir);
      break;
    case "period":
      rows.sort((a, b) => (a.p.pct - b.p.pct) * dir);
      break;
    case "trend":
      // Same signal as the sparkline / N-day pill: period % change.
      rows.sort((a, b) => {
        const ap = Number.isFinite(a.p.pct) ? a.p.pct : 0;
        const bp = Number.isFinite(b.p.pct) ? b.p.pct : 0;
        if (ap !== bp) return (ap - bp) * dir;
        return a.g.name.localeCompare(b.g.name);
      });
      break;
    default:
      // "movers": biggest daily movers first, flats after (alphabetical).
      rows.sort((a, b) => {
        const am = a.d.diff !== 0 ? 1 : 0;
        const bm = b.d.diff !== 0 ? 1 : 0;
        if (am !== bm) return bm - am;
        if (am === 1) return Math.abs(b.d.pct) - Math.abs(a.d.pct);
        return a.g.name.localeCompare(b.g.name);
      });
  }
  return rows;
}

function sortHeader(label, key, className) {
  const active = statsState.sortKey === key;
  const arrow = active ? (statsState.sortDir === 1 ? " ↑" : " ↓") : "";
  const btn = el("button", {
    type: "button",
    className: `market-sort${active ? " active" : ""}`,
    text: label + arrow,
    "aria-label": `Ordenar por ${label}`,
  });
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (statsState.sortKey === key) {
      statsState.sortDir *= -1;
    } else {
      statsState.sortKey = key;
      // Tendencia / cambios: primer click = mayor → menor (más subieron primero).
      // Precio: barato→caro. Nombre: A→Z.
      statsState.sortDir = key === "trend" || key === "day" || key === "period" ? -1 : 1;
    }
    renderStatsList(statsState.scored, statsState.days);
  });
  return el("span", { className }, [btn]);
}

/**
 * Group /api/search offer rows into one card per product (cheapest store).
 * @param {Array<Record<string, any>>} rows
 */
function groupMercadoSearchRows(rows) {
  const map = new Map();
  for (const row of rows || []) {
    if (!row?.slug || !Number.isFinite(Number(row.price_gs))) continue;
    const price = Number(row.price_gs);
    const cur = map.get(row.slug);
    if (!cur || price < cur.price_gs) {
      map.set(row.slug, {
        slug: row.slug,
        product_id: row.product_id || null,
        name: row.name,
        brand: row.brand,
        size_label: row.size_label,
        category: normalizeMercadoCategory(row.category),
        price_gs: price,
        store_id: row.store_id || null,
        store_name: row.store_name || STORE_LABELS[row.store_id] || row.store_id || null,
      });
    }
  }
  return [...map.values()].sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
}

/**
 * Filter scored trends by the active category chip.
 * @param {Array<any>} scored
 */
function filterScoredByCategory(scored) {
  if (statsState.category === "all") return scored;
  return scored.filter(
    ({ g }) => normalizeMercadoCategory(g?.category) === statsState.category,
  );
}

/**
 * Append a Mercado trends row to the board.
 * @param {HTMLElement} board
 * @param {{ g: any, d: any, p: any }} item
 * @param {number} days
 */
function appendStatsTrendRow(board, { g, d, p }, days) {
  const store = d.last
    ? storeBadge(d.last.store_id, d.last.store_name)
    : el("span", { className: "meta", text: "—" });
  const updatedDay = g.updated_at ? asuncionDay(g.updated_at) : null;
  const openItem = () => openProduct(g.slug, { back: "stats", name: g.name });
  const onList = mercadoProductOnList(g);
  const logged = isLoggedIn();
  const addBtn = el("button", {
    type: "button",
    className: `ghost market-add-btn${onList ? " is-on" : ""}`,
    text: onList ? "En lista" : "+ Lista",
    title: onList
      ? `Ver «${g.name}» en Mi lista`
      : logged
        ? `Agregar ${g.name} a Mi lista`
        : "Iniciá sesión en Mi lista",
    "aria-label": onList
      ? `Ver ${g.name} en Mi lista`
      : `Agregar ${g.name} a Mi lista`,
    onClick: async (ev) => {
      ev.stopPropagation();
      await addMercadoToMyList(g, addBtn);
    },
  });
  const row = el(
    "div",
    {
      className: "market-row market-row--link",
      role: "button",
      tabindex: "0",
      "aria-label": `Ver precios de ${g.name}`,
      onClick: openItem,
      onKeydown: (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openItem();
        }
      },
    },
    [
      el("div", { className: "market-name" }, [
        el("span", { className: "market-title", text: g.name }),
        el("span", { className: "market-sub" }, [
          el("span", { className: "market-sub-main" }, ["más barato en ", store]),
        ]),
      ]),
      el("span", { className: `market-price price-${d.dir}`, text: d.last ? formatGs(d.last.price) : "—" }),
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
            onClick: (ev) => {
              ev.stopPropagation();
              openTrendChart(g);
            },
          },
          [sparkline(g.series, p.dir)],
        ),
      ]),
      el("span", { className: "market-actions", onClick: (ev) => ev.stopPropagation() }, [
        addBtn,
      ]),
    ],
  );
  board.appendChild(row);
}

export function renderStatsList(scored, days) {
  if (statsState.searchActive) {
    renderMercadoSearchResults(statsState.searchRows, statsState.searchQuery);
    return;
  }

  clearNode(els.statsList);
  syncStatsCategoryTabs();
  syncStatsSearchClear();

  const filtered = filterScoredByCategory(scored);
  if (!filtered.length) {
    const emptyMsg =
      scored.length && statsState.category !== "all"
        ? `No hay productos en ${mercadoCategoryLabel(statsState.category)} para este período.`
        : "Todavía no hay suficientes datos. El escaneo automático los va cargando cada día.";
    els.statsList.appendChild(el("p", { className: "meta", text: emptyMsg }));
    return;
  }

  const rows = sortStatsRows(filtered);
  const catLabel =
    statsState.category === "all"
      ? "Mercado de la canasta"
      : `Mercado · ${mercadoCategoryLabel(statsState.category)}`;
  els.statsList.appendChild(el("h2", { className: "section-title", text: catLabel }));

  const head = el("div", { className: "market-row market-head" }, [
    sortHeader("Producto", "name", "market-name"),
    sortHeader("Precio", "price", "market-price"),
    sortHeader("Día", "day", "market-change"),
    sortHeader(`${days}D`, "period", "market-change market-period"),
    el("span", { className: "market-updated", text: "Act." }),
    sortHeader("Tendencia", "trend", "market-spark"),
    el("span", { className: "market-actions", text: "" }),
  ]);
  const board = el("div", { className: "market market--with-actions" }, [head]);

  if (statsState.category === "all") {
    /** @type {Map<string, Array<any>>} */
    const byCat = new Map(MERCADO_CATEGORIES.map((c) => [c.id, []]));
    for (const item of rows) {
      const id = normalizeMercadoCategory(item.g?.category);
      byCat.get(id)?.push(item);
    }
    for (const { id, label } of MERCADO_CATEGORIES) {
      const group = byCat.get(id) || [];
      if (!group.length) continue;
      board.appendChild(el("h3", { className: "market-category-title", text: label }));
      for (const item of group) appendStatsTrendRow(board, item, days);
    }
  } else {
    for (const item of rows) appendStatsTrendRow(board, item, days);
  }

  els.statsList.appendChild(board);
}

/**
 * Render DB-only Mercado search hits (never explore/scrape).
 * @param {Array<Record<string, any>>} rows
 * @param {string} query
 */
function renderMercadoSearchResults(rows, query) {
  clearNode(els.statsList);
  syncStatsCategoryTabs();
  syncStatsSearchClear();

  const grouped = groupMercadoSearchRows(rows);
  els.statsList.appendChild(
    el("h2", {
      className: "section-title",
      text: query ? `Resultados: «${query}»` : "Resultados del Mercado",
    }),
  );

  if (!grouped.length) {
    els.statsList.appendChild(
      el("p", {
        className: "meta",
        text: "No encontramos productos en el Mercado con esa búsqueda.",
      }),
    );
    return;
  }

  const head = el("div", { className: "market-row market-head" }, [
    el("span", { className: "market-name", text: "Producto" }),
    el("span", { className: "market-price", text: "Precio" }),
    el("span", { className: "market-change", text: "Súper" }),
    el("span", { className: "market-actions", text: "" }),
  ]);
  const board = el("div", { className: "market market--with-actions market--db-search" }, [head]);

  for (const item of grouped) {
    const openItem = () => openProduct(item.slug, { back: "stats", name: item.name });
    const onList = mercadoProductOnList(item);
    const logged = isLoggedIn();
    const addBtn = el("button", {
      type: "button",
      className: `ghost market-add-btn${onList ? " is-on" : ""}`,
      text: onList ? "En lista" : "+ Lista",
      title: onList
        ? `Ver «${item.name}» en Mi lista`
        : logged
          ? `Agregar ${item.name} a Mi lista`
          : "Iniciá sesión en Mi lista",
      "aria-label": onList
        ? `Ver ${item.name} en Mi lista`
        : `Agregar ${item.name} a Mi lista`,
      onClick: async (ev) => {
        ev.stopPropagation();
        await addMercadoToMyList(item, addBtn);
      },
    });
    board.appendChild(
      el(
        "div",
        {
          className: "market-row market-row--link",
          role: "button",
          tabindex: "0",
          "aria-label": `Ver precios de ${item.name}`,
          onClick: openItem,
          onKeydown: (ev) => {
            if (ev.key === "Enter" || ev.key === " ") {
              ev.preventDefault();
              openItem();
            }
          },
        },
        [
          el("div", { className: "market-name" }, [
            el("span", { className: "market-title", text: item.name }),
            el("span", {
              className: "market-sub",
              text:
                [item.brand, item.size_label, mercadoCategoryLabel(item.category)]
                  .filter(Boolean)
                  .join(" · ") || "Mercado",
            }),
          ]),
          el("span", {
            className: "market-price",
            text: Number.isFinite(item.price_gs) ? formatGs(item.price_gs) : "—",
          }),
          el("span", { className: "market-change" }, [
            storeBadge(item.store_id, item.store_name),
          ]),
          el("span", { className: "market-actions", onClick: (ev) => ev.stopPropagation() }, [
            addBtn,
          ]),
        ],
      ),
    );
  }
  els.statsList.appendChild(board);
}

/**
 * Mercado search: GET /api/search only (never explore / scrape).
 * @param {string} raw
 */
async function runMercadoSearch(raw) {
  const q = String(raw || "").trim();
  if (q.length < 2) {
    clearMercadoSearch({ reload: false });
    if (els.statsStatus) {
      els.statsStatus.textContent = q
        ? "Escribí al menos 2 caracteres."
        : els.statsStatus.textContent;
    }
    return;
  }
  if (els.statsStatus) els.statsStatus.textContent = "Buscando en el Mercado…";
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(q)}&limit=40`);
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    statsState.searchActive = true;
    statsState.searchQuery = q;
    statsState.searchRows = rows;
    if (els.statsQ) els.statsQ.value = q;
    renderMercadoSearchResults(rows, q);
    const n = groupMercadoSearchRows(rows).length;
    if (els.statsStatus) {
      els.statsStatus.textContent = n
        ? `${n} producto(s) en el Mercado · solo base de datos`
        : "Sin resultados en el Mercado.";
    }
  } catch (err) {
    if (els.statsStatus) {
      els.statsStatus.textContent = err?.message || "No se pudo buscar en el Mercado.";
    }
  }
}

/**
 * Leave DB-search mode and show the trends board again.
 * @param {{ reload?: boolean }} [opts]
 */
function clearMercadoSearch(opts = {}) {
  const wasActive = statsState.searchActive;
  statsState.searchActive = false;
  statsState.searchQuery = "";
  statsState.searchRows = [];
  if (els.statsQ) els.statsQ.value = "";
  syncStatsCategoryTabs();
  syncStatsSearchClear();
  if (opts.reload) {
    loadStats(true);
    return;
  }
  if (statsState.scored?.length) {
    renderStatsList(statsState.scored, statsState.days);
    if (wasActive && els.statsStatus) {
      const daysLabel = statsState.days === 1 ? "1 día" : `${statsState.days} días`;
      const n = filterScoredByCategory(statsState.scored).length;
      els.statsStatus.textContent = `${n} producto(s) · ${daysLabel}`;
    }
  } else if (wasActive) {
    loadStats(true);
  }
}

function clearStatsPanels() {
  clearNode(els.statsList);
}

/** Sync Admin «Actualizar precios» busy UI (same pattern as Mi lista). */
function syncStatsRefreshButton() {
  const btn = els.adminStatsRefresh;
  if (!btn) return;
  const busy = Boolean(statsState.refreshing) || Boolean(marketRefreshState.running);
  const disabled = busy || Boolean(statsState.loading);
  btn.disabled = disabled;
  btn.classList.toggle("is-busy", busy);
  btn.setAttribute("aria-busy", busy ? "true" : "false");
  const label = btn.querySelector(".mylist-refresh-label");
  if (label) label.textContent = busy ? "Actualizando…" : "Actualizar precios";
  if (els.statsStatus) {
    els.statsStatus.classList.toggle("is-refreshing", busy);
  }
  const adminStatus = document.getElementById("admin-status");
  if (adminStatus) {
    adminStatus.classList.toggle("is-refreshing", busy);
  }
}

/* ——— Admin «Actualizar precios»: per-product install-style progress ———
 * The Worker streams one NDJSON event per product it actually scrapes
 * (/api/admin/mercado-refresh). Each request is capped by the Worker's time
 * budget, so we call it again — sending the slugs already attempted — until
 * nothing is pending for today. The bar tracks real products, never a timer.
 */
const marketRefreshState = {
  running: false,
  /** @type {AbortController|null} */
  abort: null,
  cancelled: false,
  /** Slugs attempted this run — sent back as `skip` so a failing item cannot loop. */
  attempted: /** @type {Set<string>} */ (new Set()),
  done: 0,
  total: 0,
  ok: 0,
  failed: 0,
};

/** Client-side ceiling on chunk requests so a stuck backend cannot spin forever. */
const MARKET_REFRESH_MAX_CHUNKS = 60;

function setMarketRefreshStep(text) {
  if (els.adminRefreshStep) els.adminRefreshStep.textContent = text;
}

/**
 * @param {"idle"|"running"|"done"|"error"} phase
 */
function setMarketRefreshPhase(phase) {
  const panel = els.adminRefreshPanel;
  if (!panel) return;
  panel.hidden = phase === "idle";
  panel.classList.toggle("is-running", phase === "running");
  panel.classList.toggle("is-done", phase === "done");
  panel.classList.toggle("is-error", phase === "error");
  if (els.adminRefreshStop) els.adminRefreshStop.hidden = phase !== "running";
}

function syncMarketRefreshBar() {
  const { done, total } = marketRefreshState;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  if (els.adminRefreshFill) els.adminRefreshFill.style.width = `${pct}%`;
  if (els.adminRefreshPct) els.adminRefreshPct.textContent = `${pct}%`;
  if (els.adminRefreshCount) els.adminRefreshCount.textContent = `${done} / ${total}`;
  els.adminRefreshTrack?.setAttribute("aria-valuenow", String(pct));
}

/**
 * @param {string} text
 * @param {boolean} ok
 */
function pushMarketRefreshLog(text, ok) {
  const list = els.adminRefreshLog;
  if (!list) return;
  list.appendChild(el("li", { className: ok ? "" : "is-fail", text }));
  while (list.childElementCount > 6) list.removeChild(list.firstChild);
}

function resetMarketRefreshUi() {
  marketRefreshState.attempted.clear();
  marketRefreshState.done = 0;
  marketRefreshState.total = 0;
  marketRefreshState.ok = 0;
  marketRefreshState.failed = 0;
  marketRefreshState.cancelled = false;
  if (els.adminRefreshLog) clearNode(els.adminRefreshLog);
  setMarketRefreshPhase("running");
  syncMarketRefreshBar();
  setMarketRefreshStep("Preparando actualización…");
}

/**
 * Read one NDJSON chunk response, applying every progress event as it lands.
 * @param {Response} res
 * @returns {Promise<Record<string, any>|null>} the final `done` event
 */
async function consumeMarketRefreshStream(res) {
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
        // pending shrinks each chunk, so total = ya hechos + lo que falta.
        marketRefreshState.total = Math.max(
          marketRefreshState.total,
          marketRefreshState.done + (Number(ev.pending) || 0),
        );
        syncMarketRefreshBar();
        if (!marketRefreshState.total) setMarketRefreshStep("Revisando qué falta de hoy…");
      } else if (ev.type === "item_start") {
        marketRefreshState.attempted.add(String(ev.slug || ""));
        const position = marketRefreshState.done + 1;
        setMarketRefreshStep(
          `Buscando precios de «${ev.name || ev.slug}» en los súpers… (${position}/${marketRefreshState.total || position})`,
        );
      } else if (ev.type === "item_done") {
        marketRefreshState.done += 1;
        if (marketRefreshState.total < marketRefreshState.done) {
          marketRefreshState.total = marketRefreshState.done;
        }
        if (ev.ok) {
          marketRefreshState.ok += 1;
          const store = STORE_LABELS[ev.best_store_id] || ev.best_store_id || "—";
          const price = ev.best_price_gs != null ? ` · ${formatGs(ev.best_price_gs)} en ${store}` : "";
          pushMarketRefreshLog(`${ev.name || ev.slug}: ${ev.offers} súper(s)${price}`, true);
        } else {
          marketRefreshState.failed += 1;
          const why = ev.status === "no_offers" ? "sin ofertas hoy" : "no se pudo actualizar";
          pushMarketRefreshLog(`${ev.name || ev.slug}: ${why}`, false);
        }
        syncMarketRefreshBar();
      } else if (ev.type === "stage" && ev.stage === "snapshot") {
        setMarketRefreshStep("Guardando precios del día…");
      } else if (ev.type === "error") {
        throw new Error(ev.error || "No se pudo actualizar el mercado.");
      } else if (ev.type === "done") {
        summary = ev;
      }
    }
  }
  return summary;
}

/**
 * Admin-only: refresh today's market prices product by product, then reload
 * the Mercado table from the (now invalidated) server cache.
 */
export async function refreshMercadoFromAdmin() {
  if (!isAdminSession()) return;
  if (marketRefreshState.running || statsState.loading) return;

  marketRefreshState.running = true;
  marketRefreshState.abort = new AbortController();
  statsState.refreshing = true;
  syncStatsRefreshButton();
  resetMarketRefreshUi();
  setAdminStatus("Actualizando precios del mercado…");

  try {
    let chunks = 0;
    for (;;) {
      chunks += 1;
      const before = marketRefreshState.done;
      const res = await apiAuthStream("/api/admin/mercado-refresh", {
        method: "POST",
        signal: marketRefreshState.abort.signal,
        body: JSON.stringify({ skip: [...marketRefreshState.attempted].slice(-300) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "No se pudo actualizar el mercado.");
      }
      const summary = await consumeMarketRefreshStream(res);
      if (marketRefreshState.cancelled) break;
      const remaining = Number(summary?.remaining) || 0;
      const progressed = marketRefreshState.done > before;
      if (!remaining || !progressed || chunks >= MARKET_REFRESH_MAX_CHUNKS) break;
    }

    if (marketRefreshState.cancelled) {
      setMarketRefreshPhase("idle");
      setAdminStatus(
        `Actualización detenida: ${marketRefreshState.ok} producto(s) actualizados.`,
      );
      return;
    }

    setMarketRefreshStep("Actualizando la tabla de mercado…");
    marketRefreshState.total = Math.max(marketRefreshState.total, marketRefreshState.done);
    syncMarketRefreshBar();
    statsState.refreshing = false;
    await loadStats(true, { fromAdmin: true });

    const { ok, failed, done } = marketRefreshState;
    let finalStep;
    if (!done) finalStep = "Todo al día: no hay productos pendientes de hoy.";
    else if (failed) finalStep = `Listo: ${ok} producto(s) actualizados · ${failed} sin ofertas.`;
    else finalStep = `Listo: ${ok} producto(s) actualizados.`;
    if (!done) {
      // Nothing pending today: fill the bar without inventing products.
      if (els.adminRefreshFill) els.adminRefreshFill.style.width = "100%";
      if (els.adminRefreshPct) els.adminRefreshPct.textContent = "100%";
      els.adminRefreshTrack?.setAttribute("aria-valuenow", "100");
    }
    setMarketRefreshPhase("done");
    setMarketRefreshStep(finalStep);
    setAdminStatus(finalStep);
  } catch (e) {
    if (marketRefreshState.cancelled || e?.name === "AbortError") {
      setMarketRefreshPhase("idle");
      setAdminStatus(
        `Actualización detenida: ${marketRefreshState.ok} producto(s) actualizados.`,
      );
    } else {
      const msg = e?.message || "No se pudo actualizar el mercado.";
      setMarketRefreshPhase("error");
      setMarketRefreshStep(msg);
      setAdminStatus(msg);
    }
  } finally {
    marketRefreshState.running = false;
    marketRefreshState.abort = null;
    statsState.refreshing = false;
    syncStatsRefreshButton();
  }
}

export function stopMercadoRefreshFromAdmin() {
  if (!marketRefreshState.running) return;
  marketRefreshState.cancelled = true;
  setMarketRefreshStep("Deteniendo…");
  marketRefreshState.abort?.abort();
}

export async function loadStats(force = false, opts = {}) {
  const fresh = Boolean(opts.fresh);
  const fromAdmin = Boolean(opts.fromAdmin);
  const days = statsState.days;
  if (statsState.loading) return;
  const stale =
    !statsState.loadedAt || Date.now() - statsState.loadedAt > STATS_CLIENT_TTL_MS;
  if (!force && !fresh && !stale && statsState.loaded && els.statsList?.childNodes.length) return;
  statsState.loading = true;
  statsState.refreshing = fresh;
  syncStatsRefreshButton();
  const loadingMsg = fresh ? "Actualizando mercado…" : "Cargando mercado…";
  if (els.statsStatus) els.statsStatus.textContent = loadingMsg;
  if (fromAdmin) setAdminStatus(loadingMsg);
  clearStatsPanels();
  try {
    const q = fresh ? `&fresh=1` : "";
    // 1D needs yesterday+today (≥2 snapshots) so Día / 1D deltas are computable.
    const fetchDays = Math.max(days, 2);
    const trendsPath = `/api/trends?days=${fetchDays}${q}`;
    // fresh=1 is admin-only on the Worker, so it must carry the JWT.
    const data = fresh ? await apiAuth(trendsPath) : await api(trendsPath);
    const rows = data.rows || [];
    const cached = Boolean(data.cached);
    const groups = groupTrends(rows);
    const scored = groups.map((g) => ({
      g,
      d: trendDelta(g.series),
      p: periodDelta(g.series),
    }));
    statsState.scored = scored;
    renderStatsList(scored, days);
    statsState.loaded = true;
    statsState.loadedAt = Date.now();
    let statusMsg = "";
    if (fresh && data.refresh && !data.refresh.error) {
      const r = data.refresh;
      const parts = [`${groups.length} producto(s)`];
      const nRef = Number(r.refreshed) || 0;
      const nFail = Number(r.failed) || 0;
      const nLeft = Number(r.remaining) || 0;
      if (nRef) parts.push(`${nRef} actualizado(s)`);
      if (nFail) parts.push(`${nFail} sin oferta`);
      if (nLeft > 0) parts.push(`${nLeft} pendientes — volvé a pulsar`);
      else if (!nRef && !nFail) parts.push("ya estaban al día");
      statusMsg = parts.join(" · ");
    } else {
      const daysLabel = days === 1 ? "1 día" : `${days} días`;
      statusMsg = groups.length
        ? `${groups.length} producto(s) · ${daysLabel}${cached ? " · caché" : fresh ? " · al día" : ""}`
        : "Sin datos por ahora.";
    }
    if (els.statsStatus) els.statsStatus.textContent = statusMsg;
    if (fromAdmin) setAdminStatus(statusMsg);
  } catch (err) {
    const msg = err.message || "No se pudo cargar el mercado.";
    if (els.statsStatus) els.statsStatus.textContent = msg;
    if (fromAdmin) setAdminStatus(msg);
  } finally {
    statsState.loading = false;
    statsState.refreshing = false;
    syncStatsRefreshButton();
  }
}


