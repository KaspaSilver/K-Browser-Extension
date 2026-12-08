// K iOS 5cea3c5d, 3ec67648, e15d1503, 1e8a5e22 and bf7867f7 (the 2026-12-06 and 2026-12-07 audits), the
// wallet's part the extension has: Used / Unused only on an empty address; Choose an Address asks the
// chain whether a quantum address has spent; Assets says where it leads; Trestly's card permit is
// capped only by the order the page is on; one 24-hour figure for the portfolio cards and the Value card; the KAS
// price against another pair falls back to its series' newest point. Gifts, gift requests, chats,
// Posts and rooms stay out.
// Run: node tools/test-ios-bf7867f7-wallet.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";
import { ownAddressSpendingRows } from "../src/own-address-rows.js";

const root = new URL("..", import.meta.url);
// portfolio-core and manage load the popup's screen modules: a page, and CSS as nothing
installPage();
stubModules(root, {});
const { todayChangeOf } = await import("../src/portfolio-core.js");
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const HOUR = 3_600_000;

await check("one 24-hour figure: the value shown now against the point at least 24 hours ago", () => {
  const now = 1_000 * HOUR;
  const points = [[now - 30 * HOUR, 80], [now - 24.5 * HOUR, 100], [now - 2 * HOUR, 150]];
  // the series' last point when there's no live value
  assert.deepEqual(todayChangeOf(points, { now }), { amount: 50, percent: 50 });
  // the live value when there is one: the cards and the Value card agree with the number shown
  assert.deepEqual(todayChangeOf(points, { now, currentValue: 120 }), { amount: 20, percent: 20 });
  // nothing 24 hours back, or nothing near it (an old saved copy): no figure
  assert.equal(todayChangeOf([[now - 3 * HOUR, 100], [now, 120]], { now }), null);
  assert.equal(todayChangeOf([[now - 40 * HOUR, 100], [now - 30 * HOUR, 120]], { now }), null);
  // from nothing there is no percentage
  assert.equal(todayChangeOf([[now - 25 * HOUR, 0], [now, 5]], { now }), null);
});

await check("the Value card at 1D shows the cards' figure; the chart's pair price falls back to its series", () => {
  const portfolio = read("src/portfolio.js");
  assert.match(portfolio, /changePercent: \(market\.rangeDays === 1 \? core\.todayChangeFor\(core\.activeId\(\)\)\?\.percent : null\) \?\? core\.rangeChange\(points\)\?\.percent \?\? null,/);
  const core = read("src/portfolio-core.js");
  assert.match(core, /const currentValue = market\.price\?\.price != null \? summaryFor\(portfolioId\)\.currentValue : null;/);
  const fn = core.slice(core.indexOf("export function chartCurrentPrice"), core.indexOf("export function flipChart"));
  assert.match(fn, /if \(market\.altPrice != null\) return market\.altPrice;/);
  assert.match(fn, /return series\?\.length \? series\[series\.length - 1\]\[1\] : null;/);
});

await check("Used / Unused only on an empty address: Choose an Address and every address card", async () => {
  const steps = read("src/send-steps.js");
  // the rule itself, run from its source (send-steps.js loads the wallet and CSS)
  const body = steps.slice(steps.indexOf("export function showsUsedTag"), steps.indexOf("function usedTagHtml"));
  const showsUsedTag = new Function(`${body.replace("export ", "")}; return showsUsedTag;`)();
  assert.equal(showsUsedTag(0n), true);
  assert.equal(showsUsedTag(5n), false);
  // a balance that couldn't be read says neither (1e8a5e22, audit 2026-12-06 L2)
  assert.equal(showsUsedTag(null), false);
  assert.equal((steps.match(/showsUsedTag\(r\.balanceSompi\) \? usedTagHtml\(/g) || []).length, 3);
  const manage = read("src/manage.js");
  assert.match(manage, /const usage = holds \? "" : used === true/);
  assert.match(manage, /holds: state\.chatting\.balance > 0n,/);
  assert.match(manage, /holds: row\.balanceSompi > 0n,/);
  assert.match(read("src/kusdt-screens.js"), /holds: h\.units > 0n,/);
  // the card itself
  const { managedAddressCardHtml } = await import("../src/manage.js");
  const card = (holds, used = true) => managedAddressCardHtml({ attrs: "", name: "x", amountHtml: "1", used, holds, buttons: [] });
  assert.match(card(false), /ac-usage used">Used/);
  assert.match(card(false, false), /ac-usage unused">Unused/);
  assert.doesNotMatch(card(true), /ac-usage/);
});

await check("Choose an Address asks the chain about each quantum row still read as protected, 4 at a time", () => {
  const steps = read("src/send-steps.js");
  const fn = steps.slice(steps.indexOf("const checkQuantum = async"), steps.indexOf("/** Paints `chatting`"));
  assert.match(fn, /r\.quantum && !r\.spent/);
  assert.match(fn, /await wallet\.quantumSpentState\(r\.address, accountId\)/);
  assert.match(fn, /if \(!alive\(\) \|\| spent !== true\) continue;/);
  assert.match(fn, /ownAddressQuantumTagHtml\(\{ quantum: true, spent: true,/);
  assert.match(fn, /Math\.min\(4, toCheck\.length\)/);
  assert.match(steps, /<span data-quantum="\$\{esc\(r\.key\)\}">\$\{r\.quantumTag \|\| ""\}<\/span>/);
  assert.match(steps, /void checkQuantum\(spendingList\.accountId \?\? view\.activeAccountId\)/);
  assert.match(read("src/send-steps.css"), /\.ss-source-copy \[data-quantum\] \{ display: contents; \}/);
  // the rows carry what the check needs
  const [row] = ownAddressSpendingRows([{ index: 0, address: "kaspa:q", label: "#0", balanceSompi: 0n, quantum: true, spent: false }]);
  assert.equal(row.quantum, true);
  assert.equal(row.spent, false);
  assert.match(row.quantumTag, /Quantum Protected/);
});

await check("Wallet's Assets row says where a tap leads", () => {
  assert.match(read("src/wallet-home.js"), /<span class="wallet-balance-row-name">Assets<\/span><span class="assets-hint">Tap to Manage Addresses<\/span>/);
  assert.match(read("src/wallet-home.css"), /\.assets-hint \{/);
});

await check("Trestly's card permit is capped only by the order the page reported last", () => {
  const bg = read("src/background.js");
  assert.match(bg, /const session = sessions\[tabId\]\?\.page;/);
  assert.match(bg, /all\[tabId\] = \{ \.\.\.current, page: session \};/);
  assert.match(bg, /all\[tabId\] = \{ session, page: session, paid:/);
  assert.match(bg, /if \(signed\?\.result != null\) await forgetCardPage\(tabId\);/);
  assert.match(bg, /all\[tabId\] = \{ \.\.\.all\[tabId\], page: null \};/);
});

await check("from K-Desktop's engine: kUSDT refuses coins of another account", () => {
  const transfer = read("shared/engine/kusdt-transfer.js");
  assert.match(transfer, /otherAccount: "This address doesn't belong to the account that's open now\. Nothing was sent\.",/);
  assert.match(transfer, /if \(!picked\.every\(\(coin\) => isPlainStateOf\(coin\.state, senderKey\)\)\) throw fail\("otherAccount"\);/);
});

console.log(`\nK iOS bf7867f7 wallet: ${passed} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.error(`FAIL ${f}\n`); process.exit(1); }
