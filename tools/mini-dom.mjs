// Just enough of a page to run a popup screen's real code under node: elements from innerHTML, simple
// selectors, bubbling events, inputs. No layout, no styles. And stubModules(): the modules a screen
// calls (the wallet, the vault, Trestly's worker) replaced by what a test gives it, with the same
// exported names as the real file, so a renamed export fails here too.
// Used by tools/test-ios-5d9bb760-swap.mjs and tools/test-ios-46bde0ad-portfolio.mjs.
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";

const VOID = new Set(["img", "input", "br", "hr", "path", "circle", "rect", "stop", "line", "polyline"]);
const decode = (t) => t.replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d)))
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const encode = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const camel = (t) => t.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
const kebab = (t) => t.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

const observers = new Set();
let queued = false;
function mutated() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; for (const o of [...observers]) o.callback([]); });
}

class MiniNode {
  parentNode = null;
  childNodes = [];
  get parentElement() { return this.parentNode instanceof MiniElement ? this.parentNode : null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === globalThis.document?.documentElement; }
  remove() { if (!this.parentNode) return; this.parentNode.childNodes = this.parentNode.childNodes.filter((n) => n !== this); this.parentNode = null; mutated(); }
  contains(other) { for (let n = other; n; n = n.parentNode) if (n === this) return true; return false; }
}
class MiniText extends MiniNode { constructor(text) { super(); this.data = text; } get textContent() { return this.data; } }

const listenersOf = (target) => (target.listeners ??= []);
const eventTarget = {
  addEventListener(type, fn, capture = false) { listenersOf(this).push({ type, fn, capture: capture === true || capture?.capture === true }); },
  removeEventListener(type, fn, capture = false) { this.listeners = listenersOf(this).filter((l) => !(l.type === type && l.fn === fn && l.capture === (capture === true))); },
};

export class MiniElement extends MiniNode {
  constructor(tag) { super(); this.tagName = tag.toUpperCase(); this.attrs = new Map(); this.style = { setProperty() {} }; this.scrollTop = 0; }
  // attributes
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  removeAttribute(n) { this.attrs.delete(n); }
  hasAttribute(n) { return this.attrs.has(n); }
  get dataset() {
    const el = this;
    return new Proxy({}, {
      get: (t, k) => el.getAttribute(`data-${kebab(String(k))}`) ?? undefined,
      set: (t, k, v) => { el.setAttribute(`data-${kebab(String(k))}`, v); return true; },
      has: (t, k) => el.hasAttribute(`data-${kebab(String(k))}`),
    });
  }
  get id() { return this.getAttribute("id") || ""; }
  set id(v) { this.setAttribute("id", v); }
  get className() { return this.getAttribute("class") || ""; }
  set className(v) { this.setAttribute("class", v); }
  get classList() {
    const el = this;
    const list = () => new Set(el.className.split(/\s+/).filter(Boolean));
    const save = (s) => { el.className = [...s].join(" "); };
    return {
      contains: (c) => list().has(c),
      add: (...c) => { const s = list(); c.forEach((x) => s.add(x)); save(s); },
      remove: (...c) => { const s = list(); c.forEach((x) => s.delete(x)); save(s); },
      toggle: (c, on) => { const s = list(); const want = on ?? !s.has(c); if (want) s.add(c); else s.delete(c); save(s); return want; },
    };
  }
  get disabled() { return this.hasAttribute("disabled"); }
  set disabled(on) { if (on) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get hidden() { return this.hasAttribute("hidden"); }
  set hidden(on) { if (on) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get readOnly() { return this.hasAttribute("readonly"); }
  // tree
  get children() { return this.childNodes.filter((n) => n instanceof MiniElement); }
  get firstElementChild() { return this.children[0] || null; }
  get lastElementChild() { return this.children.at(-1) || null; }
  appendChild(node) { node.remove?.(); node.parentNode = this; this.childNodes.push(node); mutated(); return node; }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
  insertAdjacentHTML(where, html) { for (const n of parse(html)) { n.parentNode = this; if (where === "afterbegin") this.childNodes.unshift(n); else this.childNodes.push(n); } mutated(); }
  get innerHTML() { return this.childNodes.map(serialize).join(""); }
  set innerHTML(html) { for (const n of this.childNodes) n.parentNode = null; this.childNodes = parse(html); for (const n of this.childNodes) n.parentNode = this; mutated(); }
  get outerHTML() { return serialize(this); }
  set outerHTML(html) {
    const parent = this.parentNode;
    const at = parent.childNodes.indexOf(this);
    const next = parse(html);
    for (const n of next) n.parentNode = parent;
    parent.childNodes.splice(at, 1, ...next);
    this.parentNode = null;
    mutated();
  }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(t) { this.childNodes = t === "" ? [] : [new MiniText(String(t))]; for (const n of this.childNodes) n.parentNode = this; }
  // selectors
  matches(selector) { return selector.split(",").some((s) => matchesChain(this, s.trim())); }
  closest(selector) { for (let n = this; n instanceof MiniElement; n = n.parentNode) if (n.matches(selector)) return n; return null; }
  querySelectorAll(selector) { const out = []; const walk = (n) => { for (const c of n.children) { if (c.matches(selector)) out.push(c); walk(c); } }; walk(this); return out; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  // what screens call without a layout
  focus() { globalThis.document.activeElement = this; }
  blur() {}
  select() {}
  setSelectionRange() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  getContext() { return null; }
  get clientWidth() { return 0; }
  get scrollWidth() { return 0; }
  dispatchEvent(event) { return dispatch(this, event); }
  click() { if (!this.disabled) dispatch(this, makeEvent("click")); }
}
Object.assign(MiniElement.prototype, eventTarget);
export class MiniInput extends MiniElement {
  get value() { return this.typed ?? this.getAttribute("value") ?? ""; }
  set value(v) { this.typed = String(v); }
  get checked() { return this.ticked ?? this.hasAttribute("checked"); }
  set checked(on) { this.ticked = Boolean(on); }
  get selectionStart() { return this.value.length; }
}

function matchesChain(el, selector) {
  const parts = selector.split(/\s+(?![^\[]*\])/).filter((p) => p !== ">");
  if (!matchesOne(el, parts.pop())) return false;
  let n = el.parentNode;
  while (parts.length) {
    const want = parts.pop();
    while (n instanceof MiniElement && !matchesOne(n, want)) n = n.parentNode;
    if (!(n instanceof MiniElement)) return false;
    n = n.parentNode;
  }
  return true;
}
function matchesOne(el, simple) {
  for (const [token] of simple.matchAll(/:not\([^)]*\)|:disabled|[#.]?[\w-]+|\[[^\]]*\]|\*/g)) {
    if (token === "*") continue;
    if (token === ":disabled") { if (!el.disabled) return false; continue; }
    if (token.startsWith(":not(")) { if (matchesOne(el, token.slice(5, -1))) return false; continue; }
    if (token[0] === "#") { if (el.id !== token.slice(1)) return false; } else if (token[0] === ".") { if (!el.classList.contains(token.slice(1))) return false; } else if (token[0] === "[") {
      const m = /^\[([\w-]+)(?:([\^$*]?)="?([^"\]]*)"?)?\]$/.exec(token);
      const value = el.getAttribute(m[1]);
      if (value === null) return false;
      if (m[3] !== undefined && !(m[2] === "^" ? value.startsWith(m[3]) : value === m[3])) return false;
    } else if (el.tagName !== token.toUpperCase()) return false;
  }
  return true;
}

function serialize(n) {
  if (!(n instanceof MiniElement)) return encode(n.data);
  const tag = n.tagName.toLowerCase();
  return `<${tag}${[...n.attrs].map(([k, v]) => ` ${k}="${encode(v)}"`).join("")}>${VOID.has(tag) ? "" : `${n.innerHTML}</${tag}>`}`;
}
function parse(html) {
  const root = new MiniElement("root");
  let at = root;
  const re = /<!--[\s\S]*?-->|<\/([\w-]+)\s*>|<([\w-]+)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  for (const m of String(html).matchAll(re)) {
    if (m[1]) { let n = at; while (n !== root && n.tagName !== m[1].toUpperCase()) n = n.parentNode; if (n !== root) at = n.parentNode; } else if (m[2]) {
      const tag = m[2].toLowerCase();
      const el = ["input", "textarea", "select"].includes(tag) ? new MiniInput(tag) : new MiniElement(tag);
      for (const a of m[3].matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) el.attrs.set(a[1].toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? ""));
      el.parentNode = at;
      at.childNodes.push(el);
      if (!VOID.has(tag) && !m[4]) at = el;
    } else if (m[5]) { const t = new MiniText(decode(m[5])); t.parentNode = at; at.childNodes.push(t); if (at.tagName === "TEXTAREA") at.typed = t.data; }
  }
  for (const n of root.childNodes) n.parentNode = null;
  return root.childNodes;
}

export function makeEvent(type, init = {}) {
  return { type, button: 0, ...init, defaultPrevented: false, stopped: false, now: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; this.now = true; } };
}
function dispatch(target, event) {
  event.target = target;
  const path = [];
  for (let n = target; n; n = n.parentNode) path.push(n);
  path.push(globalThis.document, globalThis.window);
  const run = (node, capture) => {
    event.currentTarget = node;
    for (const l of [...listenersOf(node)]) { if (l.type !== event.type || l.capture !== capture) continue; l.fn.call(node, event); if (event.now) return; }
    if (!capture) node[`on${event.type}`]?.call(node, event);
  };
  for (const node of [...path].reverse()) { run(node, true); if (event.stopped) return !event.defaultPrevented; }
  for (const node of path) { run(node, false); if (event.stopped) return !event.defaultPrevented; }
  return !event.defaultPrevented;
}

/** The page: a document with `bodyHtml` in it, localStorage and an extension's storage, all in memory. */
export function installPage(bodyHtml = '<main id="shell"><div id="app"></div></main><nav id="dock"></nav><div id="toast"></div>') {
  const html = new MiniElement("html");
  const body = new MiniElement("body");
  html.appendChild(body);
  const document = {
    ...eventTarget, documentElement: html, body, activeElement: body, hidden: false, title: "",
    createElement: (tag) => (["input", "textarea"].includes(tag) ? new MiniInput(tag) : new MiniElement(tag)),
    querySelector: (s) => html.querySelector(s), querySelectorAll: (s) => html.querySelectorAll(s),
    getElementById: (id) => html.querySelector(`#${id}`),
  };
  const local = new Map();
  const localStorage = {
    full: false,
    getItem: (k) => (local.has(k) ? local.get(k) : null),
    setItem(k, v) { if (this.full) throw new Error("QuotaExceededError"); local.set(k, String(v)); },
    removeItem: (k) => { local.delete(k); }, clear: () => local.clear(), key: (i) => [...local.keys()][i], get length() { return local.size; },
  };
  const area = () => {
    const data = new Map();
    return {
      data,
      get: async (key) => (data.has(key) ? { [key]: structuredClone(data.get(key)) } : {}),
      set: async (patch) => { for (const [k, v] of Object.entries(patch)) data.set(k, structuredClone(v)); },
      remove: async (keys) => { for (const k of [].concat(keys)) data.delete(k); },
    };
  };
  const tabs = [];
  const chrome = {
    runtime: { id: "test", getURL: (p) => p, sendMessage: async () => {} },
    storage: { local: area(), session: area(), onChanged: { addListener() {} } },
    permissions: { contains: async () => true, request: async () => true },
    tabs: { create: async (t) => { tabs.push(t.url); } },
  };
  const window = Object.assign(globalThis.window ?? {}, eventTarget, { innerWidth: 400, innerHeight: 600 });
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  for (const [name, value] of Object.entries({
    window, document, localStorage, chrome, Element: MiniElement, HTMLElement: MiniElement, HTMLInputElement: MiniInput,
    location: { search: "", pathname: "/popup.html", href: "" }, CSS: { escape: (t) => t },
    MutationObserver: class { constructor(callback) { this.callback = callback; } observe() { observers.add(this); } disconnect() { observers.delete(this); } },
    ResizeObserver: class { observe() {} disconnect() {} },
    getComputedStyle: () => ({ fontSize: "16px" }), matchMedia: () => ({ matches: false, addEventListener() {} }),
  })) define(name, value);
  body.innerHTML = bodyHtml;
  return { document, body, window, localStorage, chrome, tabs };
}

/** `stubs`: { "src/wallet.js": { name: value } }. Each such file is loaded as a module with its real
 *  exported names; one not given is a function that answers undefined, or the real one with
 *  `keepRest: true`. CSS files load as nothing. */
export function stubModules(root, stubs) {
  globalThis.__stubs = stubs;
  const files = new Map(Object.keys(stubs).map((path) => [new URL(path, root).href, path]));
  registerHooks({
    load(url, context, next) {
      if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
      const path = files.get(url);
      if (!path) return next(url, context);
      const source = readFileSync(new URL(url), "utf8");
      const names = new Set([...source.matchAll(/^export (?:async )?(?:function\*?|const|let|class) (\w+)/gm)].map((m) => m[1]));
      for (const m of source.matchAll(/^export \{([^}]*)\}/gm)) for (const part of m[1].split(",")) { const name = part.trim().split(/\s+as\s+/).pop(); if (name) names.add(name); }
      const { keepRest = false, ...given } = stubs[path];
      const unknown = Object.keys(given).filter((name) => !names.has(name));
      if (unknown.length) throw new Error(`${path} doesn't export ${unknown.join(", ")}`);
      const at = `globalThis.__stubs[${JSON.stringify(path)}]`;
      if (keepRest) {
        const lines = [...names].map((n) => `export const ${n} = ${n in given ? `${at}.${n}` : `real.${n}`};`);
        return { format: "module", source: `import * as real from ${JSON.stringify(`${url}?real`)};\n${lines.join("\n")}`, shortCircuit: true };
      }
      const lines = [...names].map((n) => `export const ${n} = typeof ${at}.${n} === "function" || !(${JSON.stringify(n)} in ${at}) ? (...a) => ${at}.${n}?.(...a) : ${at}.${n};`);
      return { format: "module", source: lines.join("\n"), shortCircuit: true };
    },
  });
}

/** Lets promises and due timers run. */
export const settle = (ms = 0) => new Promise((resolve) => { setTimeout(resolve, ms); });
