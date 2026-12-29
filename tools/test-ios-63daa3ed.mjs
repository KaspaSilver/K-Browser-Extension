// K iOS 63daa3ed (K-Desktop 43b153e): Light is back beside Dark (Settings > Appearance > Theme: System,
// Light or Dark); Buy/Sell History is the clock at the Wallet's top left; Received notices name the
// address. Its Get a Username starter tip came out again (owner, 2026-12-13). Kaspa Hub, Covenants, bots, chats and the Welcome Guide
// aren't in the extension.
// Run: node tools/test-ios-63daa3ed.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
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
  for (const file of ["styles.css", "send-steps.css", "kachat-steps.css", "price.css"]) {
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
  assert.match(popup, /<div class="toolbar-left">\s*\$\{hasTrades \? `<button class="icon" id="swap-history" aria-label="Buy\/Sell History"/);
  assert.match(popup, /historyButton\.onclick = \(\) => import\("\.\/swaps\.js"\)\.then\(\(m\) => m\.showSwap\(\{ start: "history"/);
  assert.doesNotMatch(popup, /title: "Buy\/Sell History", icon:/);
});

await check("Received notices: the address in the title, nothing under it", () => {
  const bell = read("src/bell.js");
  assert.match(bell, /title: `Received \$\{formatKas\(sompi\)\} \$\{KAS_UNIT\} on \$\{shortAddress\(address\)\}`,\s*body: "",/);
  assert.match(bell, /title: `Balance increased by \$\{formatKas\(left\)\} \$\{KAS_UNIT\} on \$\{shortAddress\(address\)\}`,\s*body: "",/);
  assert.doesNotMatch(bell, /Your address/);
});

await check("no starter tip (owner, 2026-12-13: no iOS-style pop-ups in the extension); repaints still wait for a panel", () => {
  const popup = read("src/popup.js");
  assert.ok(!existsSync(new URL("src/starter-tips.js", root)), "starter-tips.js is gone");
  assert.doesNotMatch(popup, /starter-tips|runStarterTips|scheduleStarterTips|ownedNameCount|Get a Username/);
  assert.doesNotMatch(read("src/onboarding.js"), /accountMadeHere|accountMadeThisLaunch/);
  // what the tip kept still goes with a deleted account
  assert.match(read("src/account-scope.js"), /kachat_tip_never_username_\$\{id\}/);
  assert.match(popup, /if \(actionPanelIsOpen\(\)\) \{ homeRepaintOwed = state; return; \}/);
  assert.match(read("src/action-panel.js"), /for \(const hook of closedHooks\) \{ try \{ hook\(\); \}/);
});

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
