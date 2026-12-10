// K iOS 5.5.1 (74cfd3d8, 217f59ed, 289a5fed, 22ddf6e1; K-Desktop 87c1bc7, 9ee1160, 3cd1f9d):
// Portfolio's two charts get their row of time frame buttons back; Wallet's eye hides the top bar's
// balance, Assets' worth and Portfolio's value, never Kaspa's price; sending to yourself is allowed
// except a quantum-protected address paying itself; Usernames' search key is Done.
// Run: node tools/test-ios-5.5.1.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, {});
const home = await import("../src/wallet-home.js");
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

await check("the eye: dots for every amount while it hides them, nothing stays nothing, kept on this device", () => {
  localStorage.removeItem("kachat.wallet.valuesHidden");
  assert.equal(home.walletValuesHidden(), false);
  assert.equal(home.walletMasked("$12.34"), "$12.34");
  assert.match(home.walletEyeHtml(), /aria-label="Hide amounts"/);
  home.setWalletValuesHidden(true);
  assert.equal(localStorage.getItem("kachat.wallet.valuesHidden"), "1");
  assert.equal(home.walletMasked("$12.34"), home.WALLET_MASKED);
  assert.equal(home.walletMasked("--"), home.WALLET_MASKED);
  assert.equal(home.walletMasked(""), "");
  assert.match(home.walletEyeHtml(), /aria-label="Show amounts"[^>]*aria-pressed="true"/);
  home.setWalletValuesHidden(false);
  assert.equal(home.walletValuesHidden(), false);
});

await check("the Wallet masks its balance, Assets' worth and the Portfolio square, never the price card", () => {
  const popup = read("src/popup.js");
  assert.match(popup, /\$\{walletValuesHidden\(\) \? WALLET_MASKED : `/);
  assert.match(popup, /const assetsWorth = \(s\) => walletMasked\(assetsWorthText\(/);
  assert.match(popup, /detail: walletMasked\(portfoliosWorthText\(s\.account\.id\)\)/);
  assert.match(popup, /worthText: walletMasked \}\);/);
  assert.match(popup, /\$\{walletEyeHtml\(\)\}\s*\$\{bell\.bellButtonHtml\(\)\}/);
  assert.match(popup, /\$\("#wallet-eye"\)\.onclick = \(\) => \{ setWalletValuesHidden\(!walletValuesHidden\(\)\); paintHome\(\); \};/);
  const card = read("src/portfolio-price-card.js");
  assert.match(card, /worthEl\.textContent = worthText\(portfoliosWorthText\(\)\)/);
  assert.doesNotMatch(card, /walletMasked|WALLET_MASKED/);
});

await check("Usernames' search key is Done: it searches as you type, Enter only closes the keyboard", () => {
  const market = read("src/market.js");
  assert.match(market, /enterkeyhint="done"/);
  assert.match(market, /if \(event\.key === "Enter"\) \{ event\.preventDefault\(\); field\.blur\(\); \}/);
});

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
