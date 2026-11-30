// The release audit before the Chrome Web Store (2026-11-30): a lone bottom button keeps its colour
// and Back Up Account's buttons stay in the popup; Trestly's pool deposit right after its swap waits
// for the node to drop the swap's coins; a regular-address connection can't send or sign; approvals
// are capped across sites and arm after 1 s; the unused kaspa.ws permission is gone; the paste hint
// names Ctrl+V too.
// Run: node tools/test-release-audit-2026-11-30.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { APPROVE_ARM_MS } from "../src/site-rules.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const css = read("src/styles.css");
const backupCss = read("src/account-backup.css");
const swap = read("src/swap-kusdt.js");
const background = read("src/background.js");
const manifest = JSON.parse(read("public/manifest.json"));

check("a screen's lone bottom button keeps its own colour; a wrapper gets the page colour", () => {
  assert.match(css, /\.screen > \.spacer \+ \* \{ position: sticky; bottom: 0; z-index: 2; \}/);
  assert.match(css, /\.screen > \.spacer \+ :not\(button\) \{ background: var\(--bg\);/);
  assert.match(css, /\.screen > \.spacer \+ button \{ bottom: 18px; box-shadow:/);
  assert.doesNotMatch(css, /\.screen > \.spacer \+ \* \{[^}]*background/);
});

check("Back Up Account is as tall as the popup, so its buttons are never below the fold", () => {
  assert.match(backupCss, /#app:has\(> \.backup-screen\) \{ flex: none; height: calc\(600px - var\(--dock-h, 0px\)\); min-height: 0; \}/);
});

check("Buy/Sell's agreements keep Continue in view", () => {
  assert.match(css, /\.panel-body \.swap-agreements > button\.big \{ position: sticky;|\.panel-body button\.big:last-child, \.panel-body \.swap-agreements > button\.big \{ position: sticky;/);
});

check("a trade waits for the node to drop coins a send or trade just spent before refusing them", () => {
  assert.match(swap, /export const HELD_WAIT_MS = 20_000;/);
  assert.match(swap, /for \(let waited = 0; coinsInUseReason\(keys\) && waited < HELD_WAIT_MS; waited \+= HELD_POLL_MS\) \{/);
  assert.match(swap, /keys = await wallet\.outpointsAt\(address\);\n\s+\}\n\s+return keys;/);
});

check("a regular-address connection is refused sends and signatures before anything opens", () => {
  assert.match(background, /case "sendKaspa": \{\n\s+if \(!connection\) return unauthorized\(\);\n\s+if \(Number\.isInteger\(connection\.spendingIndex\)\) return regularAddressOnly\(\);/);
  assert.match(background, /case "signMessage": \{\n\s+if \(!connection\) return unauthorized\(\);\n\s+if \(Number\.isInteger\(connection\.spendingIndex\)\) return regularAddressOnly\(\);/);
});

check("approvals are capped across every site", () => {
  assert.match(background, /const MAX_PENDING_APPROVALS = 3;/);
  assert.match(background, /if \(approvals\.size >= MAX_PENDING_APPROVALS\) return \{ error: \{ code: -32002,/);
});

check("Connect / Sign / Approve arm after a full second on screen", () => {
  assert.equal(APPROVE_ARM_MS, 1000);
});

check("no host permission the code doesn't use: kaspa.ws is only the SDK's DNS seeders", () => {
  assert.ok(!manifest.host_permissions.includes("https://*.kaspa.ws/*"));
  for (const host of ["https://*.kaspa.stream/*", "https://*.kaspa.red/*", "https://*.kaspa.green/*", "https://*.kaspa.blue/*"]) {
    assert.ok(manifest.host_permissions.includes(host), host);
  }
});

check("Paste can read the clipboard: clipboardRead is asked for at install (owner: \"Always allowed\")", () => {
  assert.ok(manifest.permissions.includes("clipboardRead"));
  assert.match(read("STORE_LISTING.md"), /- `clipboardRead` - the Paste buttons/);
});

check("the paste fallback names Ctrl+V as well as ⌘V", () => {
  for (const file of ["src/send.js", "src/kusdt-screens.js", "src/cold-send.js", "src/kachat-live.js", "src/address-book.js"]) {
    const text = read(file);
    assert.doesNotMatch(text, /paste with ⌘V instead/, file);
    assert.match(text, /paste with ⌘V or Ctrl\+V instead/, file);
  }
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
