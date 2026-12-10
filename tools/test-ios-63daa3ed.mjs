// K iOS 63daa3ed (K-Desktop 43b153e): Light is back beside Dark (Settings > Appearance > Theme: System,
// Light or Dark); Buy/Sell History is the clock at the Wallet's top left; Received notices name the
// address; the Get a Username starter tip. Kaspa Hub, Covenants, bots, chats and the Welcome Guide
// aren't in the extension.
// Run: node tools/test-ios-63daa3ed.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, {});
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// a computer that prefers dark, then light
let prefersLight = false;
const listeners = [];
globalThis.matchMedia = () => ({ get matches() { return prefersLight; }, addEventListener: (_, fn) => listeners.push(fn) });
const theme = await import("../src/theme.js");
const tips = await import("../src/starter-tips.js");

await check("Theme: System follows the computer, Light and Dark hold; kept on this device", () => {
  localStorage.setItem("kachat.theme", "nonsense");
  assert.equal(theme.themePreference(), "system");
  theme.applyTheme();
  assert.equal(document.documentElement.dataset.theme, "dark");
  prefersLight = true;
  for (const fn of listeners) fn();
  assert.equal(document.documentElement.dataset.theme, "light", "System repaints when the computer switches");
  theme.setThemePreference("dark");
  assert.equal(localStorage.getItem("kachat.theme"), "dark");
  assert.equal(document.documentElement.dataset.theme, "dark");
  for (const fn of listeners) fn();
  assert.equal(document.documentElement.dataset.theme, "dark", "a chosen theme doesn't follow the computer");
  theme.setThemePreference("light");
  assert.equal(theme.effectiveTheme(), "light");
  assert.equal(theme.themeLabel(), "Light");
  assert.deepEqual(theme.THEMES.map(([, name]) => name), ["System", "Light", "Dark"]);
  theme.setThemePreference("system");
});

await check("Light's palette: K's light accent, white cards, the sign-in page's light version, QR pages white", () => {
  const css = read("src/theme-light.css");
  assert.match(css, /:root\[data-theme="light"\] \{\s*color-scheme: light;/);
  assert.match(css, /--kaspa: #0e8c80;/);
  assert.match(css, /--onboard-bg: #f6fbfa;/);
  assert.match(css, /:root\[data-theme="light"\] body\.onboarding \{/);
  assert.match(css, /:root\[data-theme="light"\] \.wallet-square \{[^}]*#ffffff;/);
  assert.match(css, /:root\[data-theme="light"\] #app\[data-screen="qr"\] \.navbar \{ background: #ffffff; \}/);
  // every faint white line in the stylesheets is a variable Light turns to faint black
  for (const file of ["styles.css", "send-steps.css", "kachat-steps.css", "portfolio.css"]) {
    assert.doesNotMatch(read(`src/${file}`).replace(/--w\d\d: rgba\(255, 255, 255, \.\d+\);/g, ""), /rgba\(255, ?255, ?255, ?\.(05|06|08|1|12|14|15|18|2)\)/, file);
  }
  for (const name of ["w05", "w06", "w08", "w10", "w12", "w14", "w15", "w18", "w20"]) assert.match(css, new RegExp(`--${name}: rgba\\(0, 0, 0, \\.\\d+\\)`), name);
  assert.match(read("src/popup.js"), /^import "\.\/theme\.js";/m);
});

await check("Settings > Appearance: Theme first, its own page", () => {
  const settings = read("src/settings.js");
  assert.match(settings, /\$\{rowHtml\("theme", "", "Theme", themeLabel\(\)\)\}/);
  assert.match(settings, /\$\("#theme"\)\.onclick = \(\) => showThemePicker\(/);
  assert.match(settings, /setThemePreference\(row\.dataset\.themeChoice\);/);
});

await check("Wallet: Buy/Sell History is the clock at the top left, no square", () => {
  const popup = read("src/popup.js");
  assert.match(popup, /<div class="toolbar-left">\s*\$\{connectionDot\(s\.connection\)\}\s*<button class="icon" id="swap-history" aria-label="Buy\/Sell History"/);
  assert.match(popup, /\$\("#swap-history"\)\.onclick = \(\) => import\("\.\/swaps\.js"\)\.then\(\(m\) => m\.showSwap\(\{ start: "history"/);
  assert.doesNotMatch(popup, /title: "Buy\/Sell History", icon:/);
});

await check("Received notices: the address in the title, nothing under it", () => {
  const bell = read("src/bell.js");
  assert.match(bell, /title: `Received \$\{formatKas\(sompi\)\} \$\{KAS_UNIT\} on \$\{shortAddress\(address\)\}`,\s*body: "",/);
  assert.match(bell, /title: `Balance increased by \$\{formatKas\(left\)\} \$\{KAS_UNIT\} on \$\{shortAddress\(address\)\}`,\s*body: "",/);
  assert.doesNotMatch(bell, /Your address/);
});

const memory = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
const deps = (over = {}) => ({
  account: () => "Acc1", held: () => false, screenIsFree: () => true,
  lacksUsername: async () => true, ask: async () => "later", claimUsername: () => {}, ...over,
});

await check("the username tip: once in 20 hours, Don't Show Again per account, Claim goes to Usernames", async () => {
  const storage = memory();
  let now = 1_000_000_000_000;
  const opts = { settleMs: 0, storage, now: () => now };
  const asked = [];
  assert.deepEqual(await tips.runStarterTips(deps({ ask: async (tip) => { asked.push(tip.title); return "later"; } }), opts), ["username"]);
  assert.deepEqual(asked, ["Get a Username"]);
  assert.deepEqual(await tips.runStarterTips(deps(), opts), [], "not again within 20 hours");
  now += 20 * 60 * 60 * 1000 + 1;
  assert.deepEqual(await tips.runStarterTips(deps({ ask: async () => "never" }), opts), ["username"]);
  now += 48 * 60 * 60 * 1000;
  assert.deepEqual(await tips.runStarterTips(deps(), opts), [], "Don't Show Again holds");
  assert.deepEqual(await tips.runStarterTips(deps({ account: () => "Acc2" }), opts), ["username"], "another account still gets it");
  now += 48 * 60 * 60 * 1000;
  let claimed = false;
  await tips.runStarterTips(deps({ account: () => "Acc3", ask: async () => "claim", claimUsername: () => { claimed = true; } }), opts);
  assert.equal(claimed, true);
  assert.deepEqual(tips.USERNAME_TIP.choices.map((c) => c.title), ["Claim a Username", "Don't Show Again", "Not Now"]);
});

await check("the username tip asks nothing when held, unknown, owned, busy, or the account changed", async () => {
  const opts = () => ({ settleMs: 0, storage: memory(), now: () => 1 });
  assert.deepEqual(await tips.runStarterTips(deps({ held: () => true }), opts()), [], "the popup the account was made in");
  assert.deepEqual(await tips.runStarterTips(deps({ lacksUsername: async () => false }), opts()), [], "owns one, or not known");
  assert.deepEqual(await tips.runStarterTips(deps({ screenIsFree: () => false }), opts()), [], "a panel or sheet is up");
  assert.deepEqual(await tips.runStarterTips(deps({ account: () => "" }), opts()), [], "locked");
  let n = 0;
  assert.deepEqual(await tips.runStarterTips(deps({ account: () => (n++ ? "Other" : "Acc1") }), opts()), [], "switched while reading");
});

await check("the popup: one tip per popup, only from the Wallet showing, a complete names read; repaints wait for a panel", () => {
  const popup = read("src/popup.js");
  assert.match(popup, /held: accountMadeThisLaunch,/);
  assert.match(popup, /if \(Number\.isInteger\(mine\.ownedNameCount\)\) return mine\.ownedNameCount === 0 && !\(mine\.kachatCount > 0\);/);
  assert.match(popup, /s\.ownedNameCount = every\.length;/);
  assert.match(popup, /if \(actionPanelIsOpen\(\)\) \{ homeRepaintOwed = state; return; \}/);
  assert.match(read("src/onboarding.js"), /accountMadeHere = true;/);
  assert.match(read("src/action-panel.js"), /for \(const hook of closedHooks\) \{ try \{ hook\(\); \}/);
});

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
