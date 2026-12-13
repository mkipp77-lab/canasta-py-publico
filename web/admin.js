/**
 * Admin panel — activity, users, subscriptions, push test, mercado bg.
 * Streaming Mercado refresh stays in app.js and is injected via initAdminPanelUi.
 */

import { apiAuth, mylistState } from "./mylist.js?v=29";
import { clearNode, el } from "./dom.js?v=1";

/** @type {{
 *   pushTitle: HTMLInputElement|null,
 *   pushBody: HTMLInputElement|null,
 *   pushAll: HTMLButtonElement|null,
 *   statsRefresh: HTMLButtonElement|null,
 *   refreshStop: HTMLButtonElement|null,
 *   refreshBg: HTMLButtonElement|null,
 *   refreshBgCancel: HTMLButtonElement|null,
 *   bgStatus: HTMLElement|null,
 * }} */
const adminDom = {
  pushTitle: null,
  pushBody: null,
  pushAll: null,
  statsRefresh: null,
  refreshStop: null,
  refreshBg: null,
  refreshBgCancel: null,
  bgStatus: null,
};

function bindAdminDom() {
  adminDom.pushTitle = /** @type {HTMLInputElement|null} */ (
    document.getElementById("admin-push-title")
  );
  adminDom.pushBody = /** @type {HTMLInputElement|null} */ (
    document.getElementById("admin-push-body")
  );
  adminDom.pushAll = /** @type {HTMLButtonElement|null} */ (
    document.getElementById("admin-push-all")
  );
  adminDom.statsRefresh = /** @type {HTMLButtonElement|null} */ (
    document.getElementById("admin-stats-refresh")
  );
  adminDom.refreshStop = /** @type {HTMLButtonElement|null} */ (
    document.getElementById("admin-refresh-stop")
  );
  adminDom.refreshBg = /** @type {HTMLButtonElement|null} */ (
    document.getElementById("admin-refresh-bg")
  );
  adminDom.refreshBgCancel = /** @type {HTMLButtonElement|null} */ (
    document.getElementById("admin-refresh-bg-cancel")
  );
  adminDom.bgStatus = document.getElementById("admin-bg-status");
}

/** @type {{ onMercadoRefresh?: () => void, onMercadoStop?: () => void }} */
let adminHooks = {};


/** Hard-coded admin gate (must match Worker HARD_ADMIN_EMAIL). */
const HARD_ADMIN_EMAIL = "admin@example.invalid";
/** Allowlisted test account (must match Worker TESTEO_EMAIL). */
const TESTEO_EMAIL = "testeo@example.invalid";

const adminState = {
  tab: /** @type {"activity"|"users"|"subs"} */ ("activity"),
  loading: false,
  loaded: false,
  activity: /** @type {any} */ (null),
  users: /** @type {any[]} */ ([]),
  totalUsers: 0,
  status: "",
  pushBusy: false,
  /** True while activate / deactivate / extend_trial request is in flight. */
  subBusy: false,
  /** True while presence wipe (activity reset) is in flight. */
  activityResetBusy: false,
  /** True while testeo account reset is in flight. */
  testeoResetBusy: false,
};

function isTesteoAdminUser(u) {
  return Boolean(u?.is_testeo) || normalizeAdminEmail(u?.email) === TESTEO_EMAIL;
}

/** Active paid with valid period — mirrors Worker `isActivePaidAdminRow`. */
function isActivePaidAdminRow(u) {
  if (u?.sub_status !== "active") return false;
  const end = Date.parse(u?.current_period_end || 0);
  return Number.isFinite(end) && end > Date.now();
}

/** Show/enable «Renovar prueba +15 días» when not active paid. */
function canAdminExtendTrial(u) {
  return Boolean(u) && !isActivePaidAdminRow(u);
}

function normalizeAdminEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function isAdminSession(session = mylistState.session) {
  return normalizeAdminEmail(session?.user?.email) === HARD_ADMIN_EMAIL;
}

export function syncAdminChrome(session) {
  const admin = isAdminSession(session);
  const panel = document.getElementById("admin-panel");
  const navAdmin = document.getElementById("nav-admin");
  if (panel) panel.hidden = !admin;
  if (navAdmin) navAdmin.hidden = !admin;
  if (!admin) {
    adminState.loaded = false;
    adminState.activity = null;
    adminState.users = [];
  }
}

function formatAdminDate(iso) {
  if (!iso) return "—";
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return "—";
  try {
    return new Intl.DateTimeFormat("es-PY", {
      timeZone: "America/Asuncion",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return String(iso).slice(0, 10);
  }
}

function subStatusBadge(status) {
  const s = String(status || "sin plan");
  let cls = "admin-badge";
  if (s === "active" || s === "trialing") cls += " admin-badge--ok";
  else if (s === "past_due") cls += " admin-badge--warn";
  else cls += " admin-badge--off";
  const labels = {
    trialing: "prueba",
    active: "activa",
    past_due: "atrasada",
    canceled: "cancelada",
    expired: "vencida",
  };
  return el("span", { className: cls, text: labels[s] || s });
}

export function setAdminStatus(msg) {
  adminState.status = msg || "";
  const node = document.getElementById("admin-status");
  if (node) node.textContent = adminState.status;
}

function selectAdminTab(tab) {
  adminState.tab = tab;
  document.querySelectorAll(".admin-tab").forEach((btn) => {
    const t = btn.getAttribute("data-admin-tab");
    btn.setAttribute("aria-selected", t === tab ? "true" : "false");
  });
  for (const id of ["activity", "users", "subs"]) {
    const panel = document.getElementById(`admin-tab-${id}`);
    if (panel) panel.hidden = id !== tab;
  }
  renderAdminPanels();
}

function renderAdminActivity() {
  const root = document.getElementById("admin-tab-activity");
  if (!root) return;
  clearNode(root);
  const data = adminState.activity;
  if (!data) {
    root.appendChild(el("p", { className: "meta", text: "Sin datos aún." }));
    return;
  }
  const t = data.totals || {};
  root.appendChild(
    el("div", { className: "admin-summary" }, [
      el("div", { className: "admin-stat" }, [
        el("p", { className: "admin-stat-label", text: "Visitas (hits)" }),
        el("p", { className: "admin-stat-value", text: String(t.hits ?? 0) }),
      ]),
      el("div", { className: "admin-stat" }, [
        el("p", { className: "admin-stat-label", text: "Únicos" }),
        el("p", { className: "admin-stat-value", text: String(t.unique_visitors ?? 0) }),
      ]),
      el("div", { className: "admin-stat" }, [
        el("p", { className: "admin-stat-label", text: "Anónimos" }),
        el("p", { className: "admin-stat-value", text: String(t.unique_anon ?? 0) }),
      ]),
      el("div", { className: "admin-stat" }, [
        el("p", { className: "admin-stat-label", text: "Con sesión" }),
        el("p", { className: "admin-stat-value", text: String(t.unique_registered ?? 0) }),
      ]),
    ]),
  );
  root.appendChild(
    el("p", {
      className: "meta",
      text: "Huellas diarias (IP+UA hasheados). Sin IP en claro. Movimiento no registrado ≈ anónimos.",
    }),
  );
  root.appendChild(
    el("div", { className: "admin-activity-actions" }, [
      el("button", {
        type: "button",
        className: "ghost",
        id: "admin-activity-reset",
        text: "Reiniciar actividad",
        disabled: adminState.activityResetBusy,
        title:
          "Borra todo el historial de presencia (hits / anónimos). No toca usuarios, suscripciones ni push.",
        onclick: () => void adminResetActivity(),
      }),
    ]),
  );

  const byDay = Array.isArray(data.by_day) ? data.by_day : [];
  if (byDay.length) {
    const wrap = el("div", { className: "admin-table-wrap" });
    const table = el("table", { className: "admin-table" });
    table.appendChild(
      el("thead", {}, [
        el("tr", {}, [
          el("th", { text: "Día" }),
          el("th", { text: "Únicos" }),
          el("th", { text: "Anón." }),
          el("th", { text: "Sesión" }),
          el("th", { text: "Hits" }),
        ]),
      ]),
    );
    const tbody = el("tbody");
    for (const row of byDay) {
      tbody.appendChild(
        el("tr", {}, [
          el("td", { text: String(row.day || "—") }),
          el("td", { text: String(row.unique_visitors ?? 0) }),
          el("td", { text: String(row.unique_anon ?? 0) }),
          el("td", { text: String(row.unique_registered ?? 0) }),
          el("td", { text: String(row.hits ?? 0) }),
        ]),
      );
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    root.appendChild(wrap);
  }

  const recent = Array.isArray(data.recent_anon) ? data.recent_anon : [];
  if (recent.length) {
    root.appendChild(el("h3", { className: "section-title", text: "Anónimos recientes" }));
    const wrap = el("div", { className: "admin-table-wrap" });
    const table = el("table", { className: "admin-table" });
    table.appendChild(
      el("thead", {}, [
        el("tr", {}, [
          el("th", { text: "Huella" }),
          el("th", { text: "Dispositivo" }),
          el("th", { text: "Día" }),
          el("th", { text: "Hits" }),
          el("th", { text: "Última" }),
        ]),
      ]),
    );
    const tbody = el("tbody");
    for (const row of recent) {
      tbody.appendChild(
        el("tr", {}, [
          el("td", { text: String(row.visitor_hash_prefix || "—") }),
          el("td", { text: String(row.device_summary || "—") }),
          el("td", { text: String(row.day || "—") }),
          el("td", { text: String(row.hit_count ?? 0) }),
          el("td", { text: formatAdminDate(row.last_seen_at) }),
        ]),
      );
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    root.appendChild(wrap);
  }
}

/**
 * @param {"users"|"subs"} mode
 */
function renderAdminUsersTable(mode) {
  const root = document.getElementById(mode === "subs" ? "admin-tab-subs" : "admin-tab-users");
  if (!root) return;
  clearNode(root);
  let rows = adminState.users || [];
  if (mode === "subs") {
    rows = rows.filter((u) => u.sub_status || u.trial_used);
  }
  root.appendChild(
    el("p", {
      className: "meta",
      text:
        mode === "subs"
          ? `Cuentas con prueba o suscripción (${rows.length}). Reactivar = +30 días tras comprobar Ueno. Renovar prueba = +15 días (no aplica a pago activo).`
          : `Registrados: ${adminState.totalUsers} (mostrando ${adminState.users.length}).`,
    }),
  );

  if (mode === "users") {
    const hasTesteo = rows.some((u) => isTesteoAdminUser(u));
    root.appendChild(
      el("div", { className: "admin-row-actions", style: "margin:0.75rem 0;gap:0.5rem;flex-wrap:wrap;" }, [
        el("span", {
          className: "meta",
          text: hasTesteo
            ? "Cuenta de prueba testeo@example.invalid"
            : "Cuenta de prueba (se crea al reiniciar si aún no existe)",
        }),
        el("button", {
          type: "button",
          className: "ghost",
          text: "Reset testeo",
          disabled: adminState.testeoResetBusy,
          title:
            "Restablece contraseña a testeo, limpia lista/recibos/push/welcome y arranca prueba fresca de 30 días.",
          onclick: () => void adminResetTesteo(),
        }),
      ]),
    );
  }

  if (!rows.length) {
    root.appendChild(el("p", { className: "meta", text: "Nada para mostrar." }));
    return;
  }
  const wrap = el("div", { className: "admin-table-wrap" });
  const table = el("table", { className: "admin-table" });
  const headCells =
    mode === "subs"
      ? [
          el("th", { text: "Correo" }),
          el("th", { text: "Estado" }),
          el("th", { text: "Inicio" }),
          el("th", { text: "Fin" }),
          el("th", { text: "Alertas" }),
          el("th", { text: "Acciones" }),
        ]
      : [
          el("th", { text: "Correo" }),
          el("th", { text: "Alta" }),
          el("th", { text: "Último acceso" }),
          el("th", { text: "Lista" }),
          el("th", { text: "Plan" }),
          el("th", { text: "Push" }),
        ];
  table.appendChild(el("thead", {}, [el("tr", {}, headCells)]));
  const tbody = el("tbody");
  for (const u of rows) {
    const emailKids = [
      el("div", { className: "admin-user-email", text: u.email || "(sin correo)" }),
    ];
    if (isTesteoAdminUser(u)) {
      emailKids.push(
        el("div", { className: "meta", text: "cuenta de prueba" }),
        el("button", {
          type: "button",
          className: "ghost",
          text: "Reset testeo",
          disabled: adminState.testeoResetBusy,
          title:
            "Restablece contraseña a testeo, limpia lista/recibos/push/welcome y arranca prueba fresca de 30 días.",
          onclick: () => void adminResetTesteo(),
        }),
      );
    }
    const emailCell = el("td", {}, emailKids);
    if (mode === "subs") {
      const start = u.trial_started_at || u.last_paid_at;
      const end = u.sub_status === "trialing" ? u.trial_ends_at : u.current_period_end;
      const extendOk = canAdminExtendTrial(u);
      const actions = el("div", { className: "admin-row-actions" }, [
        el("button", {
          type: "button",
          className: "ghost",
          text: "Reactivar",
          disabled: adminState.subBusy,
          onclick: () => void adminSubscriptionAction(u, "activate"),
        }),
        el("button", {
          type: "button",
          className: "ghost",
          text: "Renovar prueba +15 días",
          disabled: adminState.subBusy || !extendOk,
          title: extendOk
            ? "Extiende o renueva la prueba gratuita 15 días (reactiva alertas)."
            : "Suscripción de pago activa — no se puede renovar la prueba.",
          onclick: () => void adminSubscriptionAction(u, "extend_trial"),
        }),
        el("button", {
          type: "button",
          className: "ghost",
          text: "Desactivar",
          disabled: adminState.subBusy,
          onclick: () => void adminSubscriptionAction(u, "deactivate"),
        }),
      ]);
      tbody.appendChild(
        el("tr", {}, [
          emailCell,
          el("td", {}, [subStatusBadge(u.sub_status)]),
          el("td", { text: formatAdminDate(start) }),
          el("td", { text: formatAdminDate(end) }),
          el("td", {
            text: u.alerts_enabled == null ? "—" : u.alerts_enabled ? "sí" : "no",
          }),
          el("td", {}, [actions]),
        ]),
      );
    } else {
      tbody.appendChild(
        el("tr", {}, [
          emailCell,
          el("td", { text: formatAdminDate(u.created_at) }),
          el("td", { text: formatAdminDate(u.last_sign_in_at) }),
          el("td", { text: String(u.list_item_count ?? 0) }),
          el("td", {}, [subStatusBadge(u.sub_status)]),
          el("td", {}, [
            el("button", {
              type: "button",
              className: "ghost admin-push-btn",
              text: "Push prueba",
              disabled: adminState.pushBusy || Number(u.push_device_count) < 1,
              title:
                Number(u.push_device_count) < 1
                  ? "Este usuario no tiene dispositivos push registrados."
                  : `Enviar a ${u.push_device_count} dispositivo(s).`,
              onclick: () => void adminPushTest({ scope: "user", user: u }),
            }),
          ]),
        ]),
      );
    }
  }
  table.appendChild(tbody);
  wrap.appendChild(table);
  root.appendChild(wrap);
}

/**
 * Wipe allowlisted testeo account: password → testeo, clean slate, fresh trial.
 */
async function adminResetTesteo() {
  if (adminState.testeoResetBusy) return;
  const ok = window.confirm(
    "¿Reiniciar la cuenta de prueba testeo@example.invalid?\n" +
      "Se restablecerá a testeo la contraseña.\n" +
      "También limpia: lista, preferencias de alerta, outbox, push, facturas (si hay),\n" +
      "welcome_seen, y arranca una prueba fresca de 30 días.\n" +
      "No afecta a otros usuarios.",
  );
  if (!ok) return;
  adminState.testeoResetBusy = true;
  renderAdminPanels();
  setAdminStatus("Reiniciando cuenta de prueba…");
  try {
    const result = await apiAuth("/api/admin/testeo/reset", { method: "POST" });
    const created = result?.created ? " (creada)" : "";
    setAdminStatus(
      `Cuenta testeo reiniciada${created}. user_id=${result?.user_id || "—"}. Prueba hasta ${formatAdminDate(result?.trial_ends_at)}.`,
    );
    await loadAdminData(true);
  } catch (e) {
    setAdminStatus(e?.message || "No se pudo reiniciar la cuenta de prueba.");
  } finally {
    adminState.testeoResetBusy = false;
    renderAdminPanels();
  }
}

function renderAdminPanels() {
  if (adminState.tab === "activity") renderAdminActivity();
  else if (adminState.tab === "users") renderAdminUsersTable("users");
  else renderAdminUsersTable("subs");
}

/**
 * Wipe all app_presence rows so Admin activity counters return to 0.
 */
async function adminResetActivity() {
  if (adminState.activityResetBusy) return;
  const ok = window.confirm(
    "¿Reiniciar toda la actividad?\nSe borra el historial de presencia (hits, anónimos y con sesión). No se puede deshacer.\nNo afecta usuarios, suscripciones, push ni precios.",
  );
  if (!ok) return;
  adminState.activityResetBusy = true;
  renderAdminPanels();
  setAdminStatus("Reiniciando actividad…");
  try {
    const result = await apiAuth("/api/admin/activity/reset", { method: "POST" });
    const deleted = Number(result?.deleted) || 0;
    setAdminStatus(
      `Actividad reiniciada: ${deleted} registro${deleted === 1 ? "" : "s"} eliminado${deleted === 1 ? "" : "s"}.`,
    );
    await loadAdminData(true);
  } catch (e) {
    setAdminStatus(e?.message || "No se pudo reiniciar la actividad.");
  } finally {
    adminState.activityResetBusy = false;
    renderAdminPanels();
  }
}

async function loadAdminData(force = false) {
  if (!isAdminSession()) return;
  if (adminState.loading) return;
  if (adminState.loaded && !force) {
    renderAdminPanels();
    return;
  }
  adminState.loading = true;
  setAdminStatus("Cargando…");
  try {
    const [activity, usersPayload] = await Promise.all([
      apiAuth("/api/admin/activity?days=14"),
      apiAuth("/api/admin/users"),
    ]);
    adminState.activity = activity;
    adminState.users = Array.isArray(usersPayload?.users) ? usersPayload.users : [];
    adminState.totalUsers = Number(usersPayload?.total_users) || adminState.users.length;
    adminState.loaded = true;
    setAdminStatus("");
    renderAdminPanels();
  } catch (e) {
    setAdminStatus(e?.message || "No se pudo cargar el panel admin.");
  } finally {
    adminState.loading = false;
  }
}

/**
 * @param {any} user
 * @param {"activate"|"deactivate"|"extend_trial"} action
 */
async function adminSubscriptionAction(user, action) {
  if (adminState.subBusy) return;
  const email = user?.email || user?.id || "usuario";
  const days = action === "extend_trial" ? 15 : 30;
  let confirmMsg = "";
  if (action === "activate") {
    confirmMsg = `¿Reactivar alertas para ${email}?\nSe marca activa por ${days} días (tras verificar el comprobante Ueno).`;
  } else if (action === "extend_trial") {
    if (!canAdminExtendTrial(user)) {
      setAdminStatus("No se puede renovar la prueba: suscripción de pago activa.");
      return;
    }
    confirmMsg = `¿Renovar la prueba gratuita de ${email} por ${days} días más?\nSi aún está en prueba, se suman ${days} días al vencimiento; si venció, arranca desde ahora. Se reactivan las alertas.`;
  } else {
    confirmMsg = `¿Desactivar la suscripción de ${email}?\nQuedará vencida y sin alertas.`;
  }
  if (!window.confirm(confirmMsg)) return;
  adminState.subBusy = true;
  renderAdminPanels();
  const pendingLabel =
    action === "activate"
      ? "Reactivando…"
      : action === "extend_trial"
        ? "Renovando prueba…"
        : "Desactivando…";
  setAdminStatus(pendingLabel);
  try {
    const body =
      action === "extend_trial"
        ? { user_id: user.id, action: "extend_trial" }
        : { user_id: user.id, action, days };
    await apiAuth("/api/admin/subscription", {
      method: "POST",
      body: JSON.stringify(body),
    });
    const doneLabel =
      action === "activate"
        ? "Suscripción reactivada."
        : action === "extend_trial"
          ? "Prueba renovada (+15 días)."
          : "Suscripción desactivada.";
    setAdminStatus(doneLabel);
    await loadAdminData(true);
  } catch (e) {
    setAdminStatus(e?.message || "No se pudo actualizar.");
  } finally {
    adminState.subBusy = false;
    renderAdminPanels();
  }
}

function formatAdminPushResult(result) {
  const attempted = Number(result?.devices_attempted) || 0;
  const sent = Number(result?.sent) || 0;
  const failed = Number(result?.failed) || 0;
  const cleaned = Number(result?.cleaned_expired) || 0;
  const targets = Number(result?.targets) || 0;
  let message = `Push: ${sent}/${attempted} dispositivos enviados · ${targets} usuario(s).`;
  if (failed) message += ` Fallidos: ${failed}.`;
  if (cleaned) message += ` Suscripciones vencidas limpiadas: ${cleaned}.`;
  return message;
}

/** Broadcast scope chosen in Admin Web Push ("all" | "subscribers"). */
function adminBroadcastScope() {
  const checked = document.querySelector('input[name="admin-push-scope"]:checked');
  return checked?.value === "subscribers" ? "subscribers" : "all";
}

/** True when a user row counts as an active paid subscriber (valid period). */
function isActiveSubscriberRow(u) {
  if (u?.sub_status !== "active") return false;
  const end = Date.parse(u?.current_period_end || 0);
  return Number.isFinite(end) && end > Date.now();
}

/** Optional custom title/body from Admin Web Push fields (omit empty → API defaults). */
function adminPushCustomPayload() {
  const title = String(adminDom.pushTitle?.value || "").trim().slice(0, 80);
  const body = String(adminDom.pushBody?.value || "").trim().slice(0, 180);
  /** @type {{ title?: string, body?: string }} */
  const out = {};
  if (title) out.title = title;
  if (body) out.body = body;
  return out;
}

/**
 * @param {{ scope: "user"|"all"|"subscribers", user?: any }} options
 */
async function adminPushTest(options) {
  if (adminState.pushBusy) return;
  const scope = options?.scope;
  const target = options?.user;
  const custom = adminPushCustomPayload();
  if (scope === "all" || scope === "subscribers") {
    const withPush = adminState.users.filter((u) => Number(u.push_device_count) > 0);
    const reach =
      scope === "subscribers" ? withPush.filter((u) => isActiveSubscriberRow(u)) : withPush;
    const scopeLabel =
      scope === "subscribers"
        ? `solo suscriptores activos (${reach.length} usuario(s) con dispositivos)`
        : `todos con dispositivo (${reach.length} usuario(s))`;
    const customNote =
      custom.title || custom.body
        ? "\nUsará el título/mensaje personalizado de arriba."
        : "\nUsará el texto por defecto (campos vacíos).";
    const ok = window.confirm(
      `¿Enviar una prueba push?\nAlcance: ${scopeLabel}.${customNote}`,
    );
    if (!ok) return;
  }
  adminState.pushBusy = true;
  if (adminDom.pushAll) {
    adminDom.pushAll.disabled = true;
    adminDom.pushAll.setAttribute("aria-busy", "true");
  }
  renderAdminPanels();
  setAdminStatus(
    scope === "all"
      ? "Enviando push a todos…"
      : scope === "subscribers"
        ? "Enviando push a suscriptores activos…"
        : `Enviando push a ${target?.email || "usuario"}…`,
  );
  try {
    const payload =
      scope === "user"
        ? { scope: "user", user_id: target?.id, email: target?.email, ...custom }
        : { scope, ...custom };
    const result = await apiAuth("/api/admin/push-test", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    setAdminStatus(formatAdminPushResult(result));
  } catch (e) {
    setAdminStatus(e?.message || "No se pudo enviar la prueba push.");
  } finally {
    adminState.pushBusy = false;
    if (adminDom.pushAll) {
      adminDom.pushAll.disabled = false;
      adminDom.pushAll.setAttribute("aria-busy", "false");
    }
    renderAdminPanels();
  }
}

/* ——— Admin «Segundo plano»: server-side background market refresh ———
 * POST start sets a KV flag; the Worker's 15-min cron chunk-processes today's
 * pending products until done and then pushes a Web Push to the admin. The
 * tab can be closed — this panel only starts/cancels and reads the state.
 */

function syncMercadoBgButtons(state) {
  const active = state && (state.status === "pending" || state.status === "running");
  if (adminDom.refreshBgCancel) adminDom.refreshBgCancel.hidden = !active;
  if (adminDom.refreshBg) adminDom.refreshBg.disabled = Boolean(active);
}

function renderMercadoBgState(state) {
  const out = adminDom.bgStatus;
  syncMercadoBgButtons(state);
  if (!out) return;
  if (!state) {
    out.hidden = true;
    out.textContent = "";
    return;
  }
  let text = "";
  if (state.status === "pending") {
    text = `Segundo plano en cola: ${state.pending} producto(s) pendientes de hoy. El servidor avanza cada 15 min; te llega un push al terminar.`;
  } else if (state.status === "running") {
    text = `Segundo plano en curso: ${state.done} procesado(s) · ${state.pending} pendiente(s) · último avance ${formatAdminDate(state.last_tick_at)}.`;
  } else if (state.status === "done") {
    const fails = state.failed ? ` · ${state.failed} sin ofertas` : "";
    text = `Última corrida en segundo plano: ${state.ok} actualizado(s)${fails} (${formatAdminDate(state.finished_at)}).`;
  } else if (state.status === "cancelled") {
    text = `Segundo plano cancelado (${formatAdminDate(state.finished_at)}).`;
  } else if (state.status === "error") {
    text = `Segundo plano con error: ${state.error || "desconocido"}. Podés iniciarlo de nuevo.`;
  }
  out.textContent = text;
  out.hidden = !text;
}

async function refreshMercadoBgStatus() {
  if (!isAdminSession()) return;
  try {
    const data = await apiAuth("/api/admin/mercado-refresh-bg");
    renderMercadoBgState(data?.state || null);
  } catch {
    /* status readout is best-effort */
  }
}

async function startMercadoBgRefresh() {
  if (!isAdminSession()) return;
  if (adminDom.refreshBg) adminDom.refreshBg.disabled = true;
  setAdminStatus("Iniciando actualización en segundo plano…");
  try {
    const data = await apiAuth("/api/admin/mercado-refresh-bg", {
      method: "POST",
      body: JSON.stringify({ action: "start" }),
    });
    const st = data?.state || null;
    renderMercadoBgState(st);
    setAdminStatus(
      st?.status === "done"
        ? "Todo al día: no hay productos pendientes de hoy."
        : `Segundo plano iniciado: ${st?.pending ?? 0} producto(s) pendientes. Podés cerrar la pestaña; te llega un push al terminar.`,
    );
  } catch (e) {
    if (adminDom.refreshBg) adminDom.refreshBg.disabled = false;
    setAdminStatus(e?.message || "No se pudo iniciar el segundo plano.");
  }
}

async function cancelMercadoBgRefresh() {
  if (!isAdminSession()) return;
  try {
    const data = await apiAuth("/api/admin/mercado-refresh-bg", {
      method: "POST",
      body: JSON.stringify({ action: "cancel" }),
    });
    renderMercadoBgState(data?.state || null);
    setAdminStatus("Segundo plano cancelado.");
  } catch (e) {
    setAdminStatus(e?.message || "No se pudo cancelar el segundo plano.");
  }
}

export function openAdminPanelIfNeeded() {
  syncAdminChrome(mylistState.session);
  if (!isAdminSession()) return;
  selectAdminTab(adminState.tab);
  void loadAdminData(false);
  void refreshMercadoBgStatus();
}

export function initAdminPanelUi(deps = {}) {
  adminHooks = {
    onMercadoRefresh:
      typeof deps.onMercadoRefresh === "function" ? deps.onMercadoRefresh : undefined,
    onMercadoStop: typeof deps.onMercadoStop === "function" ? deps.onMercadoStop : undefined,
  };
  bindAdminDom();
  document.querySelectorAll(".admin-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.getAttribute("data-admin-tab");
      if (tab === "activity" || tab === "users" || tab === "subs") {
        selectAdminTab(tab);
      }
    });
  });
  document.getElementById("nav-admin")?.addEventListener("click", () => {
    // data-view=account already handled; scroll to panel after paint.
    requestAnimationFrame(() => {
      document.getElementById("admin-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
  adminDom.statsRefresh?.addEventListener("click", () => {
    if (!isAdminSession()) return;
    adminHooks.onMercadoRefresh?.();
  });
  adminDom.refreshStop?.addEventListener("click", () => {
    adminHooks.onMercadoStop?.();
  });
  adminDom.refreshBg?.addEventListener("click", () => {
    if (!isAdminSession()) return;
    void startMercadoBgRefresh();
  });
  adminDom.refreshBgCancel?.addEventListener("click", () => {
    if (!isAdminSession()) return;
    void cancelMercadoBgRefresh();
  });
  adminDom.pushAll?.addEventListener("click", () => {
    if (!isAdminSession()) return;
    void adminPushTest({ scope: adminBroadcastScope() });
  });
}
