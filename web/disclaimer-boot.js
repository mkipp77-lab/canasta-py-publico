/**
 * Early disclaimer gate boot + login / Mi lista URL paint.
 * 1) Sync in <head>: set html.disclaimer-accepted | html.disclaimer-pending
 *    before first paint (returning users skip the gate flash).
 * 2) Sync again after #disclaimerGate: hydrate the gate logo only when pending
 *    so accepted visitors do not download it.
 * 3) When `?view=login` or logged-out `?view=mylist`, mark html.boot-login so
 *    Inicio never paints first. Logged-in `?view=mylist` uses html.boot-mylist.
 * Keep DISCLAIMER_ACCEPT_VERSION in sync with web/app.js.
 */
(function () {
  var KEY = "canastapy_disclaimer_accepted";
  var VERSION = 1;
  var LOGO_SRC = "/img/canasta-py-logo-720.webp?v=6";

  function parseAccepted(raw) {
    if (!raw) return false;
    try {
      var parsed = JSON.parse(raw);
      return Boolean(
        parsed &&
          Number(parsed.v) === VERSION &&
          typeof parsed.at === "string" &&
          parsed.at
      );
    } catch (err) {
      return false;
    }
  }

  function fromCookie() {
    var parts = String(document.cookie || "").split(";");
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      var idx = part.indexOf("=");
      if (idx < 0) continue;
      if (part.slice(0, idx).trim() !== KEY) continue;
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch (err) {
        return null;
      }
    }
    return null;
  }

  function hasAccepted() {
    try {
      if (parseAccepted(localStorage.getItem(KEY))) return true;
    } catch (err) {
      /* private mode */
    }
    return parseAccepted(fromCookie());
  }

  function urlView() {
    try {
      return new URLSearchParams(window.location.search).get("view") || "";
    } catch (err) {
      return "";
    }
  }

  function hasAuthHint() {
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf("sb-") !== 0 || k.indexOf("auth-token") < 0) continue;
        var raw = localStorage.getItem(k);
        if (raw && raw.indexOf("access_token") >= 0) return true;
      }
    } catch (err) {
      /* private mode */
    }
    return false;
  }

  function isMobileShell() {
    try {
      if (window.matchMedia("(max-width: 720px)").matches) return true;
      if (window.matchMedia("(pointer: coarse) and (max-width: 900px)").matches) return true;
    } catch (err) {}
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  }

  function paintAuthEntryEarly() {
    var view = urlView();
    var root = document.documentElement;
    var body = document.body;
    var authHint = hasAuthHint();
    var mobile = isMobileShell();
    var mobileGate = mobile && !authHint;
    var wantLogin =
      view === "login" || (view === "mylist" && !authHint) || (mobileGate && view !== "mylist");

    if (body && mobile) body.classList.add("mobile-shell");
    if (body && authHint) body.classList.add("session-logged");

    // Mobile requires login: paint the gate before first content flash.
    if (!wantLogin && view !== "mylist") return;

    if (wantLogin) {
      root.classList.add("boot-login");
      root.classList.remove("boot-mylist");
      if (mobileGate) root.classList.add("boot-mobile-gate");
    } else {
      root.classList.add("boot-mylist");
      root.classList.remove("boot-login");
      root.classList.remove("boot-mobile-gate");
    }

    if (!body) return;

    var home = document.getElementById("view-home");
    var login = document.getElementById("view-login");
    var mylist = document.getElementById("view-mylist");
    if (home) home.hidden = true;

    if (wantLogin) {
      if (login) login.hidden = false;
      if (mylist) mylist.hidden = true;
    } else {
      if (login) login.hidden = true;
      if (mylist) mylist.hidden = false;
      var panel = document.getElementById("mylist-panel");
      var restoring = document.getElementById("mylist-restoring");
      if (restoring) restoring.hidden = true;
      if (panel) panel.hidden = false;
    }

    var navBtns = document.querySelectorAll(".nav-btn[data-view]");
    for (var n = 0; n < navBtns.length; n++) {
      var btn = navBtns[n];
      var target = wantLogin && mobileGate ? "home" : "mylist";
      if (btn.getAttribute("data-view") === target) {
        btn.setAttribute("aria-current", "page");
      } else {
        btn.removeAttribute("aria-current");
      }
    }
  }

  var accepted = hasAccepted();
  var root = document.documentElement;
  root.classList.remove(accepted ? "disclaimer-pending" : "disclaimer-accepted");
  root.classList.add(accepted ? "disclaimer-accepted" : "disclaimer-pending");

  var view = urlView();
  var authHint = hasAuthHint();
  if (view === "login" || (view === "mylist" && !authHint) || (isMobileShell() && !authHint)) {
    root.classList.add("boot-login");
    if (isMobileShell() && !authHint) root.classList.add("boot-mobile-gate");
  } else if (view === "mylist") {
    root.classList.add("boot-mylist");
  }
  paintAuthEntryEarly();

  var gate = document.getElementById("disclaimerGate");
  if (!gate) return;

  if (accepted) {
    gate.hidden = true;
    gate.setAttribute("aria-hidden", "true");
    if (document.body) {
      document.body.classList.remove(
        "disclaimer-gate-open",
        "disclaimer-gate-reading",
      );
      document.body.style.overflow = "";
    }
    root.classList.remove("disclaimer-reading");
    root.style.overflow = "";
    return;
  }

  gate.hidden = false;
  gate.setAttribute("aria-hidden", "false");
  if (document.body) document.body.classList.add("disclaimer-gate-open");

  var img = document.getElementById("disclaimerGateLogo");
  if (img && !img.getAttribute("src")) {
    img.setAttribute("src", LOGO_SRC);
    img.setAttribute("srcset", LOGO_SRC + " 720w");
    img.setAttribute("sizes", "160px");
    try {
      img.fetchPriority = "high";
    } catch (err) {
      /* older browsers */
    }
  }
})();
