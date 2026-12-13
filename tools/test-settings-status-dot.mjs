// Owner, 2026-12-10: the connection's dot and the backup banner are on Settings only; the dot is graded
// by a timed check of the node - green answered within a second, yellow slower, not synced or still
// connecting, red no node.
// Run: node tools/test-settings-status-dot.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, {});
const read = (path) => readFileSync(new URL(path, root), "utf8");
const dock = await import("../src/dock.js");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

await check("a tab's toolbar has no dot and no banner unless asked; Settings asks for both", () => {
  dock.resetStatus();
  assert.doesNotMatch(dock.tabTopHtml("Portfolio"), /tab-dot/);
  assert.match(dock.tabTopHtml("Settings", { statusDot: true }), /id="tab-dot" aria-label="Connecting"[^>]*><span class="dot busy">/);
  assert.match(read("src/settings.js"), /tabTopHtml\("Settings", \{ statusDot: true, backupBanner: true \}\)/);
  assert.match(read("src/dock.js"), /\$\{backupBanner \? backupBannerHtml\(\) : ""\}/);
});

await check("the dot takes the check's grade: green, yellow, red", () => {
  document.body.innerHTML = dock.tabTopHtml("Settings", { statusDot: true });
  const dot = () => document.querySelector("#tab-dot .dot").className;
  dock.paintStatusDot({ state: "good", latencyMs: 120, url: "wss://node" });
  assert.equal(dot(), "dot ok");
  dock.paintStatusDot({ state: "slow", latencyMs: 2400, url: "wss://node" });
  assert.equal(dot(), "dot busy");
  assert.equal(document.getElementById("tab-dot").getAttribute("aria-label"), "Slow connection");
  dock.paintStatusDot({ state: "bad", latencyMs: null, url: "" });
  assert.equal(dot(), "dot bad");
  // drawn again, it keeps the last grade
  assert.match(dock.tabTopHtml("Settings", { statusDot: true }), /<span class="dot bad">/);
  dock.resetStatus();
  assert.match(dock.tabTopHtml("Settings", { statusDot: true }), /<span class="dot busy">/);
});

await check("the check: one server-info round trip timed; a second or more, or unsynced, is slow", () => {
  const wallet = read("src/wallet.js");
  assert.match(wallet, /export const SLOW_NODE_MS = 1000;/);
  assert.match(wallet, /const state = info\?\.isSynced === false \|\| latencyMs >= SLOW_NODE_MS \? "slow" : "good";/);
  assert.match(wallet, /if \(!node\) return \{ state: "bad", latencyMs: null, url: "" \};/);
  const settings = read("src/settings.js");
  assert.match(settings, /const CONNECTION_CHECK_MS = 20_000;/);
  assert.match(settings, /bindTabTop\(\{ onDot: checkConnection \}\); watchConnection\(\);/);
});

await check("the Wallet and Usernames show neither the dot nor the backup banner", () => {
  const popup = read("src/popup.js");
  assert.doesNotMatch(popup, /connectionDot|backupBannerHtml|id="dot"/);
  assert.doesNotMatch(read("src/market.js"), /backupBannerHtml/);
  assert.doesNotMatch(read("src/bell.js"), /statusDot|backupBanner/, "nor Notifications");
});

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
