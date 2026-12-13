/**
 * One-time legal disclaimer gate (versioned acceptance).
 */

import { isLoggedIn } from "./mylist.js?v=29";
import { maybeShowWelcome, welcomeState } from "./alertsUi.js?v=1";

/**
 * Legal disclaimer gate version. Bump when `#view-disclaimer` text changes so
 * returning visitors are re-prompted to accept the updated descargo.
 * Keep in sync with `web/disclaimer-boot.js`.
 * Stored value shape: `{ v: number, at: ISO string }` under DISCLAIMER_STORAGE_KEY.
 */
const DISCLAIMER_ACCEPT_VERSION = 1;
const DISCLAIMER_STORAGE_KEY = "canastapy_disclaimer_accepted";

/** @type {{ open: boolean, reading: boolean }} */
const disclaimerGateState = { open: false, reading: false };

/** @type {any} */
let els;
/** @type {(name: string, opts?: object) => void} */
let showView;
/** @type {() => boolean} */
let preferLoginFromUrl;
/** @type {() => boolean} */
let hasPersistedAuthHint;
/** @type {() => string} */
let getView;
/** @type {() => boolean} */
let getPendingMyListOpen;
/** @type {() => void} */
let onAccepted;

export function isDisclaimerOpen() {
  return Boolean(disclaimerGateState.open);
}

/**
 * @param {Record<string, any>} deps
 * @returns {boolean}
 */
export function bootDisclaimerGate(deps) {
  els = deps.els;
  showView = deps.showView;
  preferLoginFromUrl = deps.preferLoginFromUrl;
  hasPersistedAuthHint = deps.hasPersistedAuthHint;
  getView = deps.getView;
  getPendingMyListOpen = deps.getPendingMyListOpen;
  onAccepted = deps.onAccepted;
  return initDisclaimerGate();
}

function parseDisclaimerAcceptance(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || Number(parsed.v) !== DISCLAIMER_ACCEPT_VERSION) return null;
    if (typeof parsed.at !== "string" || !parsed.at) return null;
    return { v: DISCLAIMER_ACCEPT_VERSION, at: parsed.at };
  } catch {
    return null;
  }
}

function readCookieValue(name) {
  const parts = String(document.cookie || "").split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (key !== name) continue;
    return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

/** @returns {boolean} */
export function hasAcceptedDisclaimer() {
  try {
    const fromLs = parseDisclaimerAcceptance(localStorage.getItem(DISCLAIMER_STORAGE_KEY));
    if (fromLs) return true;
  } catch {
    /* private mode / blocked storage */
  }
  return Boolean(parseDisclaimerAcceptance(readCookieValue(DISCLAIMER_STORAGE_KEY)));
}

function persistDisclaimerAcceptance() {
  const payload = JSON.stringify({
    v: DISCLAIMER_ACCEPT_VERSION,
    at: new Date().toISOString(),
  });
  try {
    localStorage.setItem(DISCLAIMER_STORAGE_KEY, payload);
  } catch {
    /* fall through to cookie */
  }
  try {
    document.cookie = `${DISCLAIMER_STORAGE_KEY}=${encodeURIComponent(payload)}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    /* ignore */
  }
}

function setDisclaimerShellInert(active) {
  const nodes = [
    document.querySelector(".top"),
    document.querySelector(".foot"),
    document.querySelector(".support-fab"),
    document.querySelector(".coffee-fab"),
    document.getElementById("supportOverlay"),
    document.getElementById("chartOverlay"),
  ];
  for (const [key, node] of Object.entries(els.views)) {
    if (!node) continue;
    if (active && key === "disclaimer") {
      node.inert = false;
      continue;
    }
    nodes.push(node);
  }
  for (const node of nodes) {
    if (!node) continue;
    node.inert = active;
  }
}

function trapDisclaimerFocus(ev) {
  if (!disclaimerGateState.open) return;
  if (ev.key !== "Tab") return;
  const gate = document.getElementById("disclaimerGate");
  const panel = gate?.querySelector(".disclaimer-gate-panel");
  if (!panel) return;
  const focusable = [
    ...panel.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ),
  ].filter((el) => !el.hasAttribute("disabled") && el.offsetParent !== null);
  if (!focusable.length) {
    ev.preventDefault();
    panel.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (ev.shiftKey && document.activeElement === first) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault();
    first.focus();
  }
}

export function openDisclaimerGate() {
  const gate = document.getElementById("disclaimerGate");
  const acceptBtn = document.getElementById("disclaimerGateAccept");
  if (!gate) return;
  disclaimerGateState.open = true;
  disclaimerGateState.reading = false;
  gate.hidden = false;
  gate.classList.remove("reading");
  gate.setAttribute("aria-hidden", "false");
  document.documentElement.classList.add("disclaimer-pending");
  document.documentElement.classList.remove("disclaimer-accepted");
  document.body.classList.add("disclaimer-gate-open");
  document.body.classList.remove("disclaimer-gate-reading");
  setDisclaimerShellInert(false);
  requestAnimationFrame(() => acceptBtn?.focus({ preventScroll: true }));
}

function enterDisclaimerReadingMode() {
  const gate = document.getElementById("disclaimerGate");
  const acceptBtn = document.getElementById("disclaimerGateAccept");
  const view = document.getElementById("view-disclaimer");
  if (!gate) return;
  disclaimerGateState.reading = true;
  gate.classList.add("reading");
  document.body.classList.remove("disclaimer-gate-open");
  document.body.classList.add("disclaimer-gate-reading");
  document.documentElement.classList.add("disclaimer-reading");
  // Clear any inline lock from other modals; scroll lives inside #view-disclaimer.
  document.body.style.overflow = "hidden";
  document.documentElement.style.overflow = "hidden";
  setDisclaimerShellInert(true);
  showView("disclaimer");
  requestAnimationFrame(() => {
    if (view) {
      view.hidden = false;
      view.scrollTop = 0;
    }
    acceptBtn?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "auto" });
  });
}

export function closeDisclaimerGate() {
  const gate = document.getElementById("disclaimerGate");
  disclaimerGateState.open = false;
  disclaimerGateState.reading = false;
  document.body.classList.remove("disclaimer-gate-open", "disclaimer-gate-reading");
  document.documentElement.classList.remove("disclaimer-pending", "disclaimer-reading");
  document.documentElement.classList.add("disclaimer-accepted");
  document.body.style.overflow = "";
  document.documentElement.style.overflow = "";
  setDisclaimerShellInert(false);
  if (gate) {
    gate.classList.remove("reading");
    gate.hidden = true;
    gate.setAttribute("aria-hidden", "true");
  }
}

export function acceptDisclaimerGate() {
  persistDisclaimerAcceptance();
  closeDisclaimerGate();
  if (welcomeState.pendingAutoShow) {
    welcomeState.pendingAutoShow = false;
    maybeShowWelcome();
  }
  // If the user already opened login / Mi lista under the gate, don't yank them home.
  if (getView() === "login" || getView() === "mylist" || getPendingMyListOpen() || preferLoginFromUrl()) {
    if (isLoggedIn() || hasPersistedAuthHint()) showView("mylist", { force: true });
    else showView("login", { force: true });
  } else if (getView() === "disclaimer") {
    showView("home", { force: true, leaveMyList: true });
  }
  onAccepted?.();
}

/** Prefetch Cloudflare Turnstile so login does not hitch on first open. */
function scheduleWarmTurnstile() {
  if (hasPersistedAuthHint() || isLoggedIn()) return;
  const warm = () => {
    void warmTurnstile();
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(warm, { timeout: 2500 });
  } else {
    window.setTimeout(warm, 900);
  }
}

/**
 * Blocking one-time descargo gate. Returns true when the app may boot normally.
 * Gate visibility is primed by disclaimer-boot.js + CSS before app.js loads.
 * @returns {boolean}
 */
export function initDisclaimerGate() {
  if (hasAcceptedDisclaimer()) {
    document.documentElement.classList.add("disclaimer-accepted");
    document.documentElement.classList.remove(
      "disclaimer-pending",
      "disclaimer-reading",
    );
    document.body.classList.remove(
      "disclaimer-gate-open",
      "disclaimer-gate-reading",
    );
    document.body.style.overflow = "";
    document.documentElement.style.overflow = "";
    const gate = document.getElementById("disclaimerGate");
    if (gate) {
      gate.hidden = true;
      gate.classList.remove("reading");
      gate.setAttribute("aria-hidden", "true");
    }
    return true;
  }
  const gate = document.getElementById("disclaimerGate");
  const acceptBtn = document.getElementById("disclaimerGateAccept");
  const readBtn = document.getElementById("disclaimerGateReadFull");
  if (!gate || !acceptBtn) return true;

  openDisclaimerGate();

  acceptBtn.addEventListener("click", () => acceptDisclaimerGate());
  readBtn?.addEventListener("click", () => enterDisclaimerReadingMode());

  document.addEventListener("keydown", (ev) => {
    if (!disclaimerGateState.open) return;
    if (ev.key === "Escape") {
      // Cannot dismiss without accepting.
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    trapDisclaimerFocus(ev);
  });

  // Block nav while the gate is pending (reading mode uses inert; still harden clicks).
  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener(
      "click",
      (ev) => {
        if (!disclaimerGateState.open) return;
        const view = btn.getAttribute("data-view");
        if (disclaimerGateState.reading && view === "disclaimer") return;
        if (disclaimerGateState.reading && (view === "home" || view === "about")) {
          // Stay on full descargo until Aceptar; ignore chrome nav.
          ev.preventDefault();
          ev.stopImmediatePropagation();
          showView("disclaimer");
          return;
        }
        if (!disclaimerGateState.reading) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      },
      true
    );
  });

  return false;
}
