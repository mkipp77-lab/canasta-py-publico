/**
 * Load self-hosted Lato/Mulish without blocking first paint.
 * system-ui is the CSS fallback until fonts arrive (Lato: optional; Mulish: swap).
 */
const FONT_CSS = "/fonts/fonts.css?v=1";

const link = document.createElement("link");
link.rel = "stylesheet";
link.href = FONT_CSS;
document.head.appendChild(link);
