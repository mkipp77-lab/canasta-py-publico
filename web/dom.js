/**
 * Shared DOM helpers — no API data via innerHTML.
 */

/** @param {ParentNode|null|undefined} node */
export function clearNode(node) {
  if (!node) return;
  while (node.firstChild) node.removeChild(node.firstChild);
}

/**
 * @param {string} tag
 * @param {Record<string, unknown>} [props]
 * @param {Array<Node|string|null|undefined>} [children]
 * @returns {HTMLElement}
 */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "text") node.textContent = /** @type {string} */ (v);
    else if (k === "className") node.className = /** @type {string} */ (v);
    else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), /** @type {EventListener} */ (v));
    } else if (k === "disabled" || k === "hidden" || k === "checked" || k === "readonly") {
      // Boolean attrs: presence alone enables them. Never set disabled="false".
      node[k === "readonly" ? "readOnly" : k] = Boolean(v);
    } else if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child == null) continue;
    node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}
