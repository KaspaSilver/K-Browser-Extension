// K iOS 345a03c3..1756bbed (2026-12-03 and 04), the wallet's part, as K-Desktop 48c3a4f..08d6602 ported
// it: K is always dark; Settings > Account has Switch Account; no percentage from nothing and the live
// 24 h change on the Wallet's price card; Buy kUSDT with Debit Card from Send kUSDT; Portfolio entries
// from an address carry their transaction ID, a second portfolio imports them too, the whole history
// is read, and Moved rows aren't offered; the charts' currency opens Compare Against; address menus
// and New Address open in the panel; Receive hands out only an address known to be unused; pay links
// are on share.kdigitalfreedom.app. (Swap's sale From: tools/test-ios-5d9bb760-swap.mjs.)
// Run: node tools/test-ios-7d1617b9-wallet.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { importedNote, settledNote, isPricePending, PRICE_PENDING_NOTE } from "../src/portfolio-currency.js";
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
  assert.doesNotMatch(settings, /"Theme"/);
});

check("no percentage from nothing; the Wallet's price card takes the live 24 h figure on 1D (M20, L19)", () => {
  const core = read("src/portfolio-core.js");
  assert.match(core, /if \(!Number\.isFinite\(first\) \|\| !Number\.isFinite\(last\) \|\| !\(first > 0\)\) return null;/);
  assert.match(core, /if \(!base \|\| !\(base\[1\] > 0\)\) return null;/);
  assert.match(core, /if \(!txs\.length\) return \[\];\n\s+const points = valueHistory\(txs, prices\);/, "nothing bought: no flat line of zeros");
  assert.match(read("src/portfolio-price-card.js"), /changePercent: ready \? \(market\.rangeDays === 1 \? market\.price\?\.change24h : null\) \?\? core\.rangeChange\(points\)\?\.percent/);
});

check("Send kUSDT with none held offers Buy kUSDT with Debit Card on mainnet", () => {
  const screens = read("src/kusdt-screens.js");
  assert.match(screens, /\$\{IS_TESTNET \? "" : `<button type="button" class="ios-capsule with-icon kusdt-from-card" id="kusdt-from-card">\$\{CARD_ICON\}<span>Buy kUSDT with Debit Card<\/span><\/button>`\}/);
  assert.match(screens, /box\.querySelector\("#kusdt-from-card"\)\?\.addEventListener\("click", \(\) => \{ import\("\.\/buy-kaspa\.js"\)\.then\(\(m\) => m\.openDebitCardBuy\(\)\)/);
});

check("an entry from an address has its transaction ID as its note, the price marker after it while pending", () => {
  assert.equal(importedNote(TXID, false), TXID);
  assert.equal(importedNote(TXID, true), `${TXID} · ${PRICE_PENDING_NOTE}`);
  assert.equal(importedNote(null, true), PRICE_PENDING_NOTE);
  assert.equal(isPricePending(`${TXID} · ${PRICE_PENDING_NOTE}`), true);
  assert.equal(isPricePending(PRICE_PENDING_NOTE), true);
  assert.equal(isPricePending("Price unavailable — set manually"), true, "the older marker");
  assert.equal(isPricePending(TXID), false);
  assert.equal(settledNote(`${TXID} · ${PRICE_PENDING_NOTE}`), TXID, "priced: the marker goes, the ID stays");
  assert.equal(settledNote(PRICE_PENDING_NOTE), null);
  assert.equal(settledNote("bought at the meetup"), "bought at the meetup");
  const core = read("src/portfolio-core.js");
  assert.match(core, /notes: importedNote\(c\.txId, !priced\), portfolioId: portfolio\.id,/);
  assert.match(core, /tx\.notes = settledNote\(tx\.notes\);/);
  // ones imported before get it once per account, where the note is empty or still the marker
  assert.match(core, /if \(!tx\.sourceAddress \|\| !\/\^\[0-9a-f\]\{64\}\$\/i\.test\(String\(tx\.sourceTxId \|\| ""\)\) \|\| settledNote\(tx\.notes\)\) continue;/);
  assert.match(core, /await setLocal\(txidNotesKey\(accountId\), true\);/);
  // Add to Portfolio from a transaction starts with its ID; the row shows it cut in the middle
  const portfolio = read("src/portfolio.js");
  assert.match(portfolio, /notes: \/\^\[0-9a-f\]\{64\}\$\/i\.test\(String\(opts\.txid \|\| ""\)\) \? String\(opts\.txid\) : "",/);
  assert.match(portfolio, /\$\{id\.slice\(0, 10\)\}…\$\{id\.slice\(-10\)\}\$\{notes\.slice\(id\.length\)\}/);
  assert.match(portfolio, /notes: core\.settledNote\(existing\?\.notes\) \|\| "",/);
});

check("Add Kaspa Address: a second portfolio imports it too, the whole history, nothing impossible (M20, L18, L19)", () => {
  const core = read("src/portfolio-core.js");
  // and a CSV-restored row with no address (audit 2026-12-05 P6)
  assert.match(core, /for \(const t of scopedTransactions\(startedIn\)\) if \(t\.sourceTxId && \(t\.sourceAddress === address \|\| !t\.sourceAddress\)\) existing\.add\(t\.sourceTxId\);/);
  assert.match(core, /const IMPORT_MAX_TRANSACTIONS = 10_000;\nconst IMPORT_PAGE_SIZE = 200;/);
  assert.match(core, /return \{ transactions: all\.slice\(0, IMPORT_MAX_TRANSACTIONS\), complete: all\.length < IMPORT_MAX_TRANSACTIONS \};/);
  assert.match(core, /if \(!direction \|\| direction\.amountSompi > IMPOSSIBLE_SOMPI\) continue;/);
  assert.match(core, /try \{ amount = BigInt\(output\.amount \|\| 0\); \} catch \{ return null; \}/);
  assert.doesNotMatch(core, /limit=50&/);
});

check("Moved (all of it to your own addresses) isn't offered to Portfolio (M16)", () => {
  assert.match(read("src/manage.js"), /\}, \.\.\.\(tx\.direction && !tx\.moved \? \[\{\n\s+title: "Add to Portfolio",/);
  assert.match(read("src/cold.js"), /\.\.\.\(tx\.direction && !tx\.moved \? \[\{\n\s+title: "Add to Portfolio"/);
});

check("the charts: the currency beside the number opens Compare Against; the gear and its sheet are gone", () => {
  const screens = read("src/portfolio-screens.js");
  assert.doesNotMatch(screens, /pf-gear|showCompareSheet|data-pair=/);
  assert.match(screens, /id="pf-compare" aria-label="Compare Against"/);
  assert.match(screens, /bindActionPanel\(\$\("#pf-compare"\), \{\n\s+label: "Compare Against", below: true,/);
  assert.match(screens, /\{ title: currencyName\(\), icon: btc \? PAIR_ICONS\.bitcoin : PAIR_ICONS\.banknote, checked: !market\.flipped, action: \(\) => \{ onPick\(\); core\.showChartIn\(null\); \} \},/);
  assert.match(screens, /\.\.\.\["voo", "gold", "silver"\]\.map/);
  const core = read("src/portfolio-core.js");
  assert.match(core, /store\.chartPair = CHART_PAIRS\[pair\] \? pair : "bitcoin";/, "always one to flip to");
  assert.match(core, /export async function showChartIn\(pair\) \{/);
  assert.doesNotMatch(core, /export async function setChartPair/);
});

check("address menus and New Address open in the panel beside them (K iOS e36493c5)", () => {
  const manage = read("src/manage.js");
  assert.match(manage, /return rows\.map\(\(row\) => \(\{ title: row\.label, hint: row\.subtitle \|\| "", icon: row\.icon, action: row\.onClick, disabled: Boolean\(row\.disabled\), tint: row\.danger \? "danger" : row\.tint \|\| null \}\)\);/);
  assert.match(manage, /openActionPanel\(anchor, \{ label, align, below: "auto", items: \(\) => panelItems\(rows\) \}\);/);
  assert.match(manage, /showMenuPanel\(anchor, \{\n\s+label: "Address Actions",/);
  assert.match(manage, /showMenuPanel\(\$\("#new-address"\), \{\n\s+label: "New Address",/);
  assert.match(read("src/cold.js"), /showMenuPanel\(\$\("#new-address"\), \{\n\s+label: "New Address",/);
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
