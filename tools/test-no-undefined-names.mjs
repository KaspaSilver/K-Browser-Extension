// Every name the extension's own code uses is declared somewhere in its file or is a browser global.
// A leftover name only fails when that line runs: Compound UTXOs threw "chunked is not defined" in every
// build from 774e2b5 to 5dca1e9, and nothing else noticed. Names are matched per file, not per scope.
// Run: node tools/test-no-undefined-names.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parseAst } from "rolldown/parseAst";

const GLOBALS = new Set(("globalThis window document location navigator history self chrome browser console fetch caches crypto performance screen indexedDB localStorage sessionStorage " +
  "setTimeout clearTimeout setInterval clearInterval requestAnimationFrame cancelAnimationFrame queueMicrotask structuredClone atob btoa getComputedStyle matchMedia getSelection close " +
  "URL URLSearchParams Blob File FileReader FormData Headers Request Response AbortController AbortSignal TextEncoder TextDecoder Image ImageData Path2D OffscreenCanvas createImageBitmap BarcodeDetector DOMParser XMLSerializer Event CustomEvent EventTarget KeyboardEvent MutationObserver ResizeObserver IntersectionObserver BroadcastChannel MessageChannel Worker WebSocket SharedArrayBuffer Notification CSS Node Element HTMLElement HTMLInputElement HTMLCanvasElement HTMLImageElement DOMException ClipboardItem " +
  "Object Array Map Set WeakMap WeakSet WeakRef Promise Proxy Reflect Symbol String Number Boolean BigInt Math Date JSON RegExp Error TypeError RangeError SyntaxError AggregateError Intl Function ArrayBuffer DataView Uint8Array Uint8ClampedArray Uint16Array Uint32Array Int32Array Float64Array BigUint64Array WebAssembly " +
  "undefined NaN Infinity isNaN isFinite parseInt parseFloat encodeURIComponent decodeURIComponent encodeURI decodeURI arguments __K_BUILD__").split(" "));

function undefinedNames(code, file) {
  const declared = new Set();
  const used = new Map();
  const bind = (node) => {
    if (!node) return;
    if (node.type === "Identifier") declared.add(node.name);
    else if (node.type === "ObjectPattern") node.properties.forEach((p) => bind(p.type === "RestElement" ? p.argument : p.value));
    else if (node.type === "ArrayPattern") node.elements.forEach(bind);
    else if (node.type === "AssignmentPattern") bind(node.left);
    else if (node.type === "RestElement") bind(node.argument);
  };
  const walk = (node, parent, key) => {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "VariableDeclarator") bind(node.id);
    if (/Function/.test(node.type) && node.params) { bind(node.id); (Array.isArray(node.params) ? node.params : node.params.items || []).forEach(bind); }
    if (/^Class/.test(node.type)) bind(node.id);
    if (node.type === "CatchClause") bind(node.param);
    if (/^Import.*Specifier$/.test(node.type)) { bind(node.local); return; }
    if (/^Export.*Specifier$/.test(node.type)) return;
    if (node.type === "Identifier") {
      const property = (parent?.type === "MemberExpression" && key === "property" && !parent.computed)
        || (key === "key" && !parent.computed) || /^(Labeled|Break|Continue)Statement$/.test(parent?.type) || parent?.type === "MetaProperty";
      if (!property && !used.has(node.name)) used.set(node.name, node.start);
      return;
    }
    for (const [name, child] of Object.entries(node)) {
      if (Array.isArray(child)) child.forEach((c) => walk(c, node, name));
      else if (child && typeof child === "object") walk(child, node, name);
    }
  };
  walk(parseAst(code), null, null);
  return [...used].filter(([name]) => !declared.has(name) && !GLOBALS.has(name))
    .map(([name, at]) => `${file}:${code.slice(0, at).split("\n").length} ${name}`);
}

assert.deepEqual(undefinedNames("const a = 1; export function f({ b }) { return a + b + c; }", "x.js"), ["x.js:1 c"]);
const dir = new URL("../src/", import.meta.url);
const missing = readdirSync(dir).filter((name) => name.endsWith(".js")).flatMap((name) => undefinedNames(readFileSync(new URL(name, dir), "utf8"), name));
assert.deepEqual(missing, []);
console.log("ok - every name used in src/ is declared or a browser global");
