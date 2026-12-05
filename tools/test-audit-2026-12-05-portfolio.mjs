// Audit 2026-12-05, Portfolio (P1-P9, P11, P12): change to your own addresses isn't a sale; one spot
// fetch per currency; days the price API can't reach are given up for the page's life; Total P&L
// waits for every price; Add to Portfolio without a price goes in pending; a CSV restore brings the
// transaction ID back; a slow pair can't land under another's label; a QR's capitals are fine; a
// typed value is never priced over; a CSV row replaces only the same transaction; the Wallet's
// Portfolio square counts an address's row once.
// Run: node tools/test-audit-2026-12-05-portfolio.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { csvRowMatcher } from "../src/csv-text.js";
import {
  computeSummary, isRowPricePending, txIdFromNote, pendingPriceNote, uniqueAcrossPortfolios, importedNote, settledNote, PRICE_PENDING_NOTE,
} from "../src/portfolio-currency.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const core = read("src/portfolio-core.js");
const home = read("src/portfolio.js");
const TXID = "ab".repeat(32);
const ME = "kaspa:qme";
const CHANGE = "kaspa:qchange";
const SHOP = "kaspa:qshop";
const OTHER = "kaspa:qother";

// directionFor needs nothing but BigInt: taken out of the module, which needs the browser
const directionFor = (() => {
  const start = core.indexOf("function directionFor(");
  const end = core.indexOf("\n}\n", start);
  assert.ok(start >= 0 && end > start, "directionFor is in portfolio-core.js");
  return new Function(`return (${core.slice(start, end + 2)})`)();
})();
const sent = (...outputs) => ({
  inputs: [{ previous_outpoint_address: ME }],
  outputs: outputs.map(([to, amount]) => ({ script_public_key_address: to, amount: String(amount) })),
});
const own = (address) => address === CHANGE;

check("P1: change to another of your own addresses isn't the sale", () => {
  // 5 KAS to the shop, 1 KAS of change to a fresh quantum slot: the 5 is the sale (the old rule took
  // the smaller output, the change)
  assert.deepEqual(directionFor(sent([SHOP, 500_000_000n], [CHANGE, 100_000_000n]), ME, own), { isOutgoing: true, amountSompi: 500_000_000n });
  assert.deepEqual(directionFor(sent([SHOP, 500_000_000n], [CHANGE, 100_000_000n]), ME), { isOutgoing: true, amountSompi: 100_000_000n }, "without the predicate: the old smallest output");
  // a send that empties the source into your own address: a move, not a sell
  assert.equal(directionFor(sent([CHANGE, 900_000_000n]), ME, own), null);
  // several outputs to others: still the smallest of them
  assert.deepEqual(directionFor(sent([SHOP, 500_000_000n], [OTHER, 200_000_000n], [CHANGE, 1n]), ME, own), { isOutgoing: true, amountSompi: 200_000_000n });
  // change back to the address itself still isn't someone else
  assert.deepEqual(directionFor(sent([SHOP, 500_000_000n], [ME, 1n]), ME, own), { isOutgoing: true, amountSompi: 500_000_000n });
  // received: everything paid to us, whatever else went to our own addresses
  assert.deepEqual(directionFor({ inputs: [{ previous_outpoint_address: OTHER }], outputs: [{ script_public_key_address: ME, amount: "7" }, { script_public_key_address: CHANGE, amount: "3" }] }, ME, own), { isOutgoing: false, amountSompi: 7n });
});

check("P1: Add Kaspa Address passes this account's own addresses (chatting + every saved spending one)", () => {
  assert.match(core, /export async function importAddress\(addressInput, onProgress = \(\) => \{\}, \{ swapHistory = \[\], isOwnAddress = null \} = \{\}\)/);
  assert.match(core, /const direction = directionFor\(tx, address, ownAddress\);/);
  assert.match(home, /const own = new Set\(\[cached\?\.main, \.\.\.Object\.values\(cached\?\.spending \|\| \{\}\)\]\.filter\(Boolean\)\.map\(\(a\) => String\(a\)\.toLowerCase\(\)\)\);/);
  assert.match(home, /\{ swapHistory: await accountSwapHistory\(\), isOwnAddress: await accountOwnAddress\(\) \}/);
});

check("P2: the spot fetch in flight is per currency, and an answer for another currency is dropped", () => {
  assert.match(core, /const spotFetching = new Map\(\);/);
  assert.match(core, /if \(!spotFetching\.has\(cur\)\) \{\n\s+spotFetching\.set\(cur, fetchKasPrice\(\{ currency: cur, force: true \}\)\.finally\(\(\) => \{ spotFetching\.delete\(cur\); \}\)\);/);
  assert.match(core, /const result = await spotFetching\.get\(cur\);\n\s+if \(epoch !== market\.epoch \|\| cur !== store\.currency\) return;/);
});

check("P3: days a whole run couldn't price are given up for the page's life, and don't restart it", () => {
  assert.match(core, /const givenUpDays = new Set\(\);/);
  assert.match(core, /if \(isRowPricePending\(t\) && !givenUp\(t\)\) rows\.push\(t\);/);
  assert.match(core, /const pendingFees = \(\) => store\.fees\.filter\(\(f\) => f\.fiatValue == null && !givenUp\(f\)\);/);
  assert.match(core, /if \(backfillRunning \|\| !store\.loaded \|\| !hasPending\(\)\) return;/, "nothing but given-up days: no new run");
  assert.match(core, /if \(passes === delays\.length && backfillRunning === token && store\.accountId === accountId && firstDays\?\.currency === store\.currency\) \{/, "only after every pass ran");
  assert.match(core, /for \(const day of firstDays\.days\) if \(still\.has\(day\)\) givenUpDays\.add\(`\$\{firstDays\.currency\}:\$\{day\}`\);/);
});

check("P4: Total P&L is a dash with a note while rows wait for a price", () => {
  const rows = [
    { type: "buy", amountSompi: "100000000", fiatValue: 10, fiatCurrency: "usd", timestamp: 1, notes: null },
    { type: "buy", amountSompi: "100000000", fiatValue: 0, fiatCurrency: "usd", timestamp: 2, notes: importedNote(TXID, true) },
    { type: "sell", amountSompi: "10000000", fiatValue: 0, fiatCurrency: "usd", timestamp: 3, notes: PRICE_PENDING_NOTE },
    { type: "transfer", amountSompi: "1", fiatValue: 0, fiatCurrency: "usd", timestamp: 4, notes: PRICE_PENDING_NOTE },
  ];
  assert.equal(computeSummary(rows, 1, "usd").pendingPriceCount, 2, "buys and sells, not transfers");
  assert.equal(computeSummary(rows.slice(0, 1), 1, "usd").pendingPriceCount, 0);
  assert.equal(pendingPriceNote(1), "1 entry is still waiting for a price.");
  assert.equal(pendingPriceNote(3), "3 entries are still waiting for a price.");
  const screens = read("src/portfolio-screens.js");
  assert.match(screens, /const pending = s\.pendingPriceCount \|\| 0;/);
  assert.match(screens, /s\.totalPL == null \|\| mixed \|\| pending > 0\n\s+\? row\("Total P&L", "—"\)/);
  assert.match(screens, /\$\{pending > 0 \? `<div class="pf-stat-row"><span class="muted pf-caption">\$\{esc\(core\.pendingPriceNote\(pending\)\)\}<\/span><\/div>` : ""\}/);
});

check("P5: Add to Portfolio with no price known goes in pending, a transaction as well as a swap", () => {
  assert.match(home, /pricePending: s\.type !== "transfer" && pricePer\(\) == null,/);
  assert.doesNotMatch(home, /pricePending: candidate\.isSwap/);
  // the note it gets: the transaction ID, then the marker, which goes once it's priced
  assert.equal(importedNote(TXID, true), `${TXID} · ${PRICE_PENDING_NOTE}`);
  assert.equal(settledNote(importedNote(TXID, true)), TXID);
});

check("P6: a CSV restore takes the transaction ID back from the note; Add Kaspa Address then skips it", () => {
  assert.equal(txIdFromNote(TXID), TXID);
  assert.equal(txIdFromNote(`${TXID} · ${PRICE_PENDING_NOTE}`), TXID);
  assert.equal(txIdFromNote(TXID.toUpperCase()), TXID);
  assert.equal(txIdFromNote(`${TXID}0`), null, "longer than a transaction ID");
  assert.equal(txIdFromNote("bought at the meetup"), null);
  assert.equal(txIdFromNote(null), null);
  assert.match(core, /const noteTxId = txIdFromNote\(kept\);\n\s+if \(noteTxId\) row\.sourceTxId = noteTxId;/);
  assert.match(core, /if \(t\.sourceTxId && \(t\.sourceAddress === address \|\| !t\.sourceAddress\)\) existing\.add\(t\.sourceTxId\);/);
});

check("P7: the pair's figures land only while that pair is still the one asked for", () => {
  assert.match(core, /if \(epoch !== market\.epoch \|\| unitKey\(alternateUnit\(\) \|\| \{\}\) !== unitKey\(unit\)\) return;\n\s+if \(points\.length\) market\.altCache\[key\] = points;/);
});

check("P8: an address in capitals (from a QR) is lowercased before it's checked", () => {
  assert.match(core, /const address = String\(addressInput \|\| ""\)\.trim\(\)\.toLowerCase\(\);\n\s+if \(!\/\^kaspa\(test\)\?:\[a-z0-9\]\{50,90\}\$\/\.test\(address\)\)/);
});

check("P9: a row with a value isn't priced over; a CSV row with a value loses the marker", () => {
  assert.equal(isRowPricePending({ notes: PRICE_PENDING_NOTE, fiatValue: 0 }), true);
  assert.equal(isRowPricePending({ notes: PRICE_PENDING_NOTE, fiatValue: 12.5 }), false);
  assert.equal(isRowPricePending({ notes: TXID, fiatValue: 0 }), false);
  assert.match(core, /const kept = total > 0 && isPricePending\(notes\) \? settledNote\(notes\) : notes;/);
});

check("P11: a CSV row replaces only a row of the same second, type and amount", () => {
  const rows = [
    { portfolioId: "p", timestamp: 1_700_000_000_400, type: "buy", amountSompi: "100000000" },
    { portfolioId: "p", timestamp: 1_700_000_000_700, type: "sell", amountSompi: "250000000" },
  ];
  const take = csvRowMatcher(rows);
  assert.equal(take("p", 1_700_000_000_000, { type: "sell", amountSompi: "100000000" }), -1, "same second, another transaction");
  assert.equal(take("p", 1_700_000_000_000, { type: "sell", amountSompi: "250000000" }), 1);
  assert.equal(take("p", 1_700_000_000_000, { type: "sell", amountSompi: "250000000" }), -1, "each once");
  assert.equal(take("p", 1_700_000_000_000, { type: "buy", amountSompi: "100000001" }), 0, "a sompi out, as the KAS figure reads back");
  // without the row: on the second alone, as before
  assert.equal(csvRowMatcher(rows)("p", 1_700_000_000_000), 0);
  assert.match(core, /const existing = matchIn\(portfolio, timestamp, \{ type, amountSompi \}\);/);
});

check("P12: the Wallet's Portfolio square counts a row from an address once across portfolios", () => {
  const imported = { sourceAddress: ME, sourceTxId: TXID, type: "buy", amountSompi: "100000000", fiatValue: 5, timestamp: 1 };
  const typed = { type: "buy", amountSompi: "200000000", fiatValue: 9, timestamp: 2 };
  const portfolios = [
    { transactions: [imported, typed] },
    { transactions: [{ ...imported, portfolioId: "b" }, { ...typed }] },
  ];
  const union = uniqueAcrossPortfolios(portfolios);
  assert.equal(union.length, 3, "the address's row once, each typed row");
  assert.equal(computeSummary(union, 2, "usd").currentValue, 10);
  // a sell of the same transaction is another row
  assert.equal(uniqueAcrossPortfolios([{ transactions: [imported, { ...imported, type: "sell" }] }]).length, 2);
  assert.match(core, /computeSummary\(uniqueAcrossPortfolios\(store\.data\.portfolios\), market\.price\?\.price \?\? null, store\.currency\)\.currentValue/);
  assert.match(read("src/portfolio-price-card.js"), /return core\.currency\(core\.allPortfoliosValue\(\) \?\? 0\);/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\naudit 2026-12-05 portfolio: ${passed} passed`);
