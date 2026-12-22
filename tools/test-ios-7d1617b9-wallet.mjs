// K iOS 345a03c3..1756bbed (2026-12-03 and 04), the wallet's part, as K-Desktop 48c3a4f..08d6602 ported
// it: K is always dark; Settings > Account has Switch Account; no percentage from nothing and the live
// 24 h change on the Wallet's price card; Buy kUSDT with Debit Card from Send kUSDT. (The Portfolio
// checks went with Portfolio, 2026-12-13.) The price chart's currency opens Compare Against; address menus
// and New Address open in the panel; Receive hands out only an address known to be unused; pay links
// are on share.kdigitalfreedom.app. (Swap's sale From: tools/test-ios-5d9bb760-swap.mjs.)
// Run: node tools/test-ios-7d1617b9-wallet.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { parsePaymentRequestLink, PAYMENT_REQUEST_HOST, cleanPaymentMemo } from "../shared/engine/payment-request.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const TXID = "ab".repeat(32);

check("K is always dark: no light colours anywhere, the page says dark", () => {
  for (const file of readdirSync(new URL("src/", root)).filter((f) => f.endsWith(".css"))) {
    assert.doesNotMatch(read(`src/${file}`), /prefers-color-scheme/, file);
  }
  assert.match(read("src/styles.css"), /:root \{[^}]*color-scheme: dark;/);
});

check("Settings > Account has Switch Account, the accounts screen Log Out goes to", () => {
  const settings = read("src/settings.js");
  assert.match(settings, /\$\{onSwitch \? `<div class="glass list">\$\{rowHtml\("switch-account", PEOPLE_ICON, "Switch Account"\)\}<\/div>` : ""\}/);
  assert.match(settings, /on\("account", \(\) => showAccountPage\(\{ onBack: back, onDelete, onSwitch: onLogOut \}\)\);/);
  // Theme is back (K iOS 63daa3ed): checked in test-ios-63daa3ed.mjs
});

check("no percentage from nothing; the Wallet's price card takes the live 24 h figure on 1D (M20, L19)", () => {
  const core = read("src/price-core.js");
  assert.match(core, /if \(!Number\.isFinite\(first\) \|\| !Number\.isFinite\(last\) \|\| !\(first > 0\)\) return null;/);
  assert.match(read("src/wallet-price-card.js"), /changePercent: ready \? \(market\.rangeDays === 1 \? market\.price\?\.change24h : null\) \?\? core\.rangeChange\(points\)\?\.percent/);
});

check("Send kUSDT with none held offers Buy kUSDT with Debit Card on mainnet", () => {
  const screens = read("src/kusdt-screens.js");
  assert.match(screens, /\$\{IS_TESTNET \? "" : `<button type="button" class="ios-capsule with-icon kusdt-from-card" id="kusdt-from-card">\$\{CARD_ICON\}<span>Buy kUSDT with Debit Card<\/span><\/button>`\}/);
  assert.match(screens, /box\.querySelector\("#kusdt-from-card"\)\?\.addEventListener\("click", \(\) => \{ import\("\.\/buy-kaspa\.js"\)\.then\(\(m\) => m\.openDebitCardBuy\(\)\)/);
});

check("the price chart: the currency beside the number opens Compare Against; the gear and its sheet are gone", () => {
  const screens = read("src/price-screen.js");
  assert.doesNotMatch(screens, /pf-gear|showCompareSheet|data-pair=/);
  assert.match(screens, /id="pf-compare" aria-label="Compare Against"/);
  assert.match(screens, /bindActionPanel\(\$\("#pf-compare"\), \{\n\s+label: "Compare Against", below: true,/);
  assert.match(screens, /\{ title: currencyName\(\), icon: btc \? PAIR_ICONS\.bitcoin : PAIR_ICONS\.banknote, checked: !market\.flipped, action: \(\) => \{ onPick\(\); core\.showChartIn\(null\); \} \},/);
  assert.match(screens, /\.\.\.\["voo", "gold", "silver"\]\.map/);
  const core = read("src/price-core.js");
  assert.match(core, /store\.chartPair = CHART_PAIRS\[pair\] \? pair : "bitcoin";/, "always one to flip to");
  assert.match(core, /export async function showChartIn\(pair\) \{/);
  assert.doesNotMatch(core, /export async function setChartPair/);
});

check("address menus and New Address open in the panel beside them (K iOS e36493c5)", () => {
  const manage = read("src/manage.js");
  assert.match(manage, /return rows\.map\(\(row\) => \(\{ title: row\.label, hint: row\.subtitle \|\| "", icon: row\.icon, action: row\.onClick, disabled: Boolean\(row\.disabled\), tint: row\.danger \? "danger" : row\.tint \|\| null \}\)\);/);
  assert.match(manage, /openActionPanel\(anchor, \{ label, align, below: "auto", items: \(\) => panelItems\(rows\) \}\);/);
  assert.match(manage, /showMenuPanel\(anchor, \{\n\s+label: "Address Actions",/);
  assert.match(manage, /openActionPanel\(\$\("#new-address"\), \{\n\s+label: "Address Actions",/);
  const panel = read("src/action-panel.js");
  assert.match(panel, /export function openActionPanel\(button, config\) \{/);
  assert.match(panel, /if \(!middle && below === "auto"\) \{ const r = button\.getBoundingClientRect\(\); below = r\.top \+ r\.height \/ 2 < window\.innerHeight \/ 2; \}/);
});

check("Receive keeps last time's address unless it's known used (K iOS f5def5c8 undid 1756bbed's known-unused-only)", () => {
  assert.match(read("src/wallet.js"), /if \(address && \(await addressUsedOrFunded\(address\)\) !== true\) \{\n\s+if \(!\(await stillActive\(\)\)\) return null;\n\s+if \(reveal\) await revealWaitingSlot/);
});

check("pay links K hands out are on share.kdigitalfreedom.app; kachat.app ones still open; a memo stays on one line", () => {
  assert.equal(PAYMENT_REQUEST_HOST, "share.kdigitalfreedom.app");
  const address = "kaspa:qqu4esq4aw8n06dscadan6mx0y98w09wzpts6curehp4pwz0vdtc2wv0cxzsy";
  for (const host of ["share.kdigitalfreedom.app", "kachat.app", "www.kachat.app"]) {
    assert.ok(parsePaymentRequestLink(`https://${host}/pay/${address}?amount=1`), host);
  }
  assert.equal(parsePaymentRequestLink(`https://share.kdigitalfreedom.app.evil.com/pay/${address}?amount=1`), null);
  assert.equal(cleanPaymentMemo("one two three"), "one two three");
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
