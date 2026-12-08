import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

// Builds the KaPay browser extension into dist - a folder that loads as-is
// with "Load unpacked" in chrome://extensions (Chrome, Brave, Edge, Opera, Arc).
//
//   npm run build      one build
//   npm run watch      rebuild on every save (then press reload on the extension card)
//
// shared/ holds the desktop app's engine and the Kaspa WASM (see shared/README.md). public/ (manifest.json, icons) is copied
// verbatim to the root of dist.
const here = (path) => fileURLToPath(new URL(path, import.meta.url));

// The build number K shows beside its version ("K 5.4 (166)", as K-Desktop's): the commits in this
// repo when it's built, so each update counts one up (src/version.js). 0 when git can't tell.
function buildNumber() {
  try { return Number(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: here("."), encoding: "utf8" }).trim()) || 0; } catch { return 0; }
}

export default defineConfig({
  root: here("."),
  define: { __K_BUILD__: JSON.stringify(buildNumber()) },
  base: "./",
  publicDir: here("public"),
  // Same reason as the desktop config: the Kaspa SDK's wasm-bindgen glue checks class NAMES,
  // and a minifier that renames classes breaks every object handed across (`new Resolver()`,
  // PrivateKey casts when signing).
  oxc: { keepNames: true },
  build: {
    outDir: here("dist"),
    emptyOutDir: true,
    target: "es2022",
    // Extension pages cannot run inline scripts (CSP), and Chromium 116+ has native modulepreload.
    modulePreload: { polyfill: false },
    // The Kaspa WASM is ~12 MB; this is expected, not a warning worth reading on every build.
    chunkSizeWarningLimit: 16_000,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: {
        popup: here("popup.html"),
        // the background worker's offscreen page: the clipboard clear and Trestly's balance reads
        offscreen: here("offscreen.html"),
        background: here("src/background.js"),
      },
      output: {
        keepNames: true,
        // The manifest names the worker by path, so it keeps a fixed name.
        entryFileNames: (chunk) => (chunk.name === "background" ? "background.js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
