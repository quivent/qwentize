// dom.js — tiny dependency-free hyperscript + icon helpers. FROZEN public API
// (`el`, `icon`, `clear`, `frag`, `on`). Foundation-owned; do not edit.
//
// el(tag, props?, ...children)
//   tag:   'div' | 'div.class.class' | 'button#id.class'
//   props: { class, id, text, html?, dataset:{}, style:{}, aria:{}, on:{click}, ...attrs }
//          - `text` sets textContent (safe). `html` sets innerHTML (use only for
//            trusted/sanitized strings — model output must use `text`).
//   children: nodes | strings | arrays | null/false (ignored)

export function el(tag, props, ...children) {
  let tagName = "div", id = null;
  const classes = [];
  // parse 'tag#id.a.b'
  const m = String(tag).match(/^([a-zA-Z0-9-]+)?(#[^.]+)?(.*)$/);
  if (m) {
    if (m[1]) tagName = m[1];
    if (m[2]) id = m[2].slice(1);
    if (m[3]) for (const c of m[3].split(".").filter(Boolean)) classes.push(c);
  }
  const node = document.createElementNS(
    tagName === "svg" || tagName === "path" || tagName === "g" || tagName === "circle" ||
    tagName === "rect" || tagName === "line" || tagName === "polyline" || tagName === "polygon" ||
    tagName === "use" || tagName === "defs" || tagName === "linearGradient" || tagName === "stop" ||
    tagName === "text" || tagName === "ellipse"
      ? "http://www.w3.org/2000/svg"
      : "http://www.w3.org/1999/xhtml",
    tagName
  );
  if (id) node.id = id;
  if (props && typeof props === "object" && !(props instanceof Node) && !Array.isArray(props)) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") { for (const c of String(v).split(" ").filter(Boolean)) classes.push(c); }
      else if (k === "text") node.textContent = v;
      else if (k === "html") node.innerHTML = v;
      else if (k === "style" && typeof v === "object") Object.assign(node.style, v);
      else if (k === "dataset" && typeof v === "object") for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      else if (k === "aria" && typeof v === "object") for (const [ak, av] of Object.entries(v)) node.setAttribute("aria-" + ak, av);
      else if (k === "on" && typeof v === "object") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      else if (k === "ref" && typeof v === "function") v(node);
      else if (k in node && k !== "list" && tagName !== "svg") { try { node[k] = v; } catch { node.setAttribute(k, v); } }
      else node.setAttribute(k, v === true ? "" : v);
    }
  } else if (props != null) {
    children.unshift(props);
  }
  for (const c of classes) node.classList.add(c);
  appendAll(node, children);
  return node;
}

function appendAll(node, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function frag(...children) {
  const f = document.createDocumentFragment();
  appendAll(f, children);
  return f;
}

export function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

export function on(node, ev, fn, opts) { node.addEventListener(ev, fn, opts); return () => node.removeEventListener(ev, fn, opts); }

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";

// icon(id, {size, class, title}) — references the sprite in assets/icons.svg.
// Agent 3 owns the sprite and the canonical id list; missing ids render a
// neutral gold dot so layout never breaks.
export function icon(id, props = {}) {
  const size = props.size || 20;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", props.title ? "false" : "true");
  if (props.title) { svg.setAttribute("role", "img"); svg.setAttribute("aria-label", props.title); }
  if (props.class) for (const c of props.class.split(" ").filter(Boolean)) svg.classList.add(c);
  svg.classList.add("icon");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttributeNS(XLINK, "xlink:href", "assets/icons.svg#i-" + id);
  use.setAttribute("href", "assets/icons.svg#i-" + id);
  svg.appendChild(use);
  return svg;
}
