// Portfolio entries carry their currency, as K does it (K iOS e0ecf6ec; K-Desktop 14489c5, caf31b5,
// 53c3faa, 15a8b34, tools/test-portfolio-mixed-currency.mjs / test-audit-2026-11-29-wallet.mjs 7-9):
// old rows stamped once; each row shown, edited, saved and exported in its own currency; totals that
// would add two currencies show "—" with "Some entries are in another currency."; zero-decimal
// currencies; no "-0" or "+$0.00" after rounding; row ids are UUIDs; a swap's prefill priced by date.
// The pure half (src/portfolio-currency.js) evaluated, the screens checked in their source.
// Run: node tools/test-ios-portfolio-currency.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PRICE_PENDING_NOTE, MIXED_CURRENCY_NOTE, APP_CURRENCY_CODES, ZERO_DECIMAL_CURRENCIES, fiatDecimalsFor, roundedForDisplay,
  displayedFiat, percentFixed, portfolioFiatCurrency, rowCurrencyOf, fiatIsIn, fiatCurrencyMismatch, feeFiatMismatch,
  stampFiatCurrency, uuidForRowId, rowIdOf, newUuid, UUID_RE, computeSummary, computeRealizedPL, computeFeeSummary,
  csvHeaderCurrency, csvExportText, moneyText, priceText, compactMoneyText, bitcoinText,
} from "../src/portfolio-currency.js";
import { portfolioPrefill } from "../shared/ui/swap-quote.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const core = read("src/portfolio-core.js");
const home = read("src/portfolio.js");
const screens = read("src/portfolio-screens.js");
const settings = read("src/settings.js");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const YEAR = new Date().getFullYear();
const at = (month) => new Date(YEAR, month, 1).getTime();
const sompi = (kas) => String(Math.round(kas * 1e8));
const buy = (kas, fiat, cur, extra = {}) => ({ id: `b${kas}${cur}`, type: "buy", amountSompi: sompi(kas), fiatValue: fiat, fiatCurrency: cur, timestamp: at(0), notes: null, ...extra });
const sell = (kas, fiat, cur, extra = {}) => ({ id: `s${kas}${cur}`, type: "sell", amountSompi: sompi(kas), fiatValue: fiat, fiatCurrency: cur, timestamp: at(1), notes: null, ...extra });

check("a priced buy or sell in another currency is a mismatch; transfers, pending and unstamped rows aren't", () => {
  assert.equal(fiatCurrencyMismatch([buy(1, 1, "usd"), sell(1, 1, "usd")], "usd"), false);
  assert.equal(fiatCurrencyMismatch([buy(1, 1, "usd"), buy(2, 1, "eur")], "usd"), true);
  assert.equal(fiatCurrencyMismatch([sell(1, 1, "eur")], "usd"), true, "a sell too");
  assert.equal(fiatCurrencyMismatch([{ ...buy(1, 1, "eur"), type: "transfer" }], "usd"), false, "a transfer is counted nowhere");
  assert.equal(fiatCurrencyMismatch([buy(1, 0, "eur", { notes: PRICE_PENDING_NOTE })], "usd"), false, "still loading");
  assert.equal(fiatCurrencyMismatch([{ ...buy(1, 1, "usd"), fiatCurrency: undefined }], "eur"), false, "unstamped: only for a moment");
  assert.equal(fiatCurrencyMismatch([buy(1, 1, "EUR")], "eur"), false, "codes compare in any case");
  assert.equal(fiatIsIn({ fiatCurrency: "eur" }, "usd"), false);
  assert.equal(feeFiatMismatch({ fiatValue: 0.1, fiatCurrency: "eur" }, "usd"), true);
  assert.equal(feeFiatMismatch({ fiatValue: null }, "usd"), false, "an unpriced fee has no currency yet");
  assert.equal(portfolioFiatCurrency("<b>"), null);
  assert.equal(rowCurrencyOf({}, "jpy"), "jpy");
  assert.equal(rowCurrencyOf({ fiatCurrency: "EUR" }, "jpy"), "eur");
});

check("old rows and priced fees are stamped once with the app currency", () => {
  const portfolios = [{ transactions: [{ fiatValue: 5 }, { fiatValue: 1, fiatCurrency: "eur" }] }];
  const fees = [{ fiatValue: 1 }, { fiatValue: null }];
  assert.equal(stampFiatCurrency(portfolios, fees, "jpy"), true);
  assert.deepEqual(portfolios[0].transactions.map((t) => t.fiatCurrency), ["jpy", "eur"]);
  assert.deepEqual(fees.map((f) => f.fiatCurrency), ["jpy", undefined]);
  assert.equal(stampFiatCurrency(portfolios, fees, "usd"), false, "once");
  assert.match(core, /if \(stampFiatCurrency\(store\.data\.portfolios, store\.fees, currency\)\) \{\n\s+await save\(\);\n\s+await saveFees\(\);/, "on load");
  assert.match(core, /tx\.fiatCurrency = cur; \/\/ priced in the app's currency/, "the backfill");
  assert.match(core, /fee\.fiatCurrency = cur;/);
});

check("the summary adds values as they are and flags a mixed ledger; Holdings and Current Value stay", () => {
  const same = computeSummary([buy(10, 1, "usd"), sell(4, 2, "usd")], 0.5, "usd");
  assert.equal(same.fiatCurrencyMismatch, false);
  assert.equal(same.totalInvested, 1);
  const mixed = computeSummary([buy(10, 1, "usd"), buy(10, 100, "jpy")], 0.5, "usd");
  assert.equal(mixed.fiatCurrencyMismatch, true);
  assert.equal(mixed.totalInvested, 101, "never converted");
  assert.equal(mixed.holdingsKas, 20);
  assert.equal(mixed.currentValue, 10);
  assert.equal(computeSummary([buy(10, 100, "jpy")], 15, "jpy").fiatCurrencyMismatch, false);
});

check("this year's realized P&L and the fees total flag a mixed ledger", () => {
  const pl = computeRealizedPL([buy(10, 1, "eur"), sell(5, 3, "usd")], YEAR, "usd");
  assert.equal(pl.fiatCurrencyMismatch, true);
  assert.equal(pl.pendingPriceCount, 0, "another currency isn't 'still loading'");
  assert.equal(pl.sellCount, 1);
  const fees = [
    { portfolioId: "p", amountSompi: "1000", fiatValue: 0.1, fiatCurrency: "usd" },
    { portfolioId: "p", amountSompi: "1000", fiatValue: 0.2, fiatCurrency: "eur" },
    { portfolioId: "p", amountSompi: "1000", fiatValue: null },
  ];
  const summary = computeFeeSummary(fees, "p", "usd");
  assert.equal(summary.fiatCurrencyMismatch, true);
  assert.equal(summary.unpricedCount, 1);
  assert.equal(computeFeeSummary(fees.slice(0, 1), "p", "usd").fiatCurrencyMismatch, false);
});

check("the screens show \"—\" with the note for mixed totals; rows and the editor in their own currency", () => {
  assert.equal(MIXED_CURRENCY_NOTE, "Some entries are in another currency.");
  assert.match(home, /const mixed = pl\.fiatCurrencyMismatch && pl\.sellCount > 0;\n\s+if \(mixed\) notes\.push\(core\.MIXED_CURRENCY_NOTE\);/);
  assert.match(home, /fees\.fiatCurrencyMismatch \? core\.MIXED_CURRENCY_DASH : core\.currency\(fees\.totalFiat\)/);
  assert.match(home, /core\.rowMoney\(tx\)/, "a row in its own currency");
  assert.match(home, /const editCurrency = existing \? core\.rowCurrency\(existing\) : store\.currency;/);
  assert.match(home, /fiatValue: v\.total \?\? 0, fiatCurrency: editCurrency,/);
  assert.match(home, /core\.currencySymbol\(editCurrency\)/);
  assert.match(screens, /row\("Total Invested", mixed \? dash : money\(s\.totalInvested\)\)/);
  assert.match(screens, /s\.totalPL == null \|\| mixed \|\| pending > 0\n\s+\? row\("Total P&L", "—"\)/);
  assert.match(screens, /row\("Avg\. Buy Price", mixed \? dash : core\.price\(s\.averageBuyPrice\)\)/);
  assert.match(screens, /row\("Current Value", money\(s\.currentValue\)\)/, "Current Value still shows");
  assert.match(core, /fiatCurrency: portfolioFiatCurrency\(fiatCurrency\) \|\| rowCurrencyOf\(previous, store\.currency\)/, "an edit keeps the row's currency");
});

check("zero-decimal currencies follow K; nothing reads -0 or +$0.00 after rounding", () => {
  assert.deepEqual([...ZERO_DECIMAL_CURRENCIES].sort(), ["idr", "jpy", "krw"]);
  assert.equal(fiatDecimalsFor("JPY"), 0);
  assert.equal(fiatDecimalsFor("usd"), 2);
  assert.equal(moneyText(1234.56, "jpy", "¥"), "¥" + (1235).toLocaleString(), "whole yen");
  assert.equal(moneyText(1234.5, "usd", "$"), "$" + (1234.5).toLocaleString(undefined, { minimumFractionDigits: 2 }));
  assert.equal(moneyText(-0.004, "usd", "$"), "$0.00");
  assert.equal(moneyText(-0.4, "krw", "₩"), "₩0");
  assert.equal(moneyText(-2, "krw", "₩"), "-₩2");
  assert.equal(bitcoinText(-0.000000001).startsWith("-"), true, "a sliver keeps its digits");
  assert.equal(bitcoinText(-1e-15), "₿0.000000000000");
  assert.equal(priceText(15.234, "jpy", "¥"), "¥15.23", "two under 100");
  assert.equal(priceText(1234.5, "jpy", "¥"), "¥1235");
  assert.equal(priceText(-0.000001, "usd", "$"), "$0.00000");
  assert.equal(compactMoneyText(512.4, "jpy", "¥"), "¥512");
  assert.equal(compactMoneyText(-0.001, "usd", "$"), "$0.00");
  assert.equal(displayedFiat(-0.004, "usd"), 0, "neither a gain nor a loss");
  assert.equal(displayedFiat(0.4, "jpy"), 0);
  assert.equal(Object.is(roundedForDisplay(-0.0001, 2), 0), true, "no negative zero");
  assert.equal(percentFixed(-0.04), "0.0");
  assert.match(home, /const shown = core\.displayed\(pl\.amount\);\n\s+const value = hidden \? core\.MASKED : mixed \? core\.MIXED_CURRENCY_DASH : `\$\{shown > 0 \? "\+" : ""\}/);
  assert.match(screens, /core\.percentFixed\(s\.totalPLPercent, 1\)/);
});

check("the CSV names its currency and each row carries its own; an import reads it back", () => {
  const rows = [{ type: "buy", amountSompi: "200000000", fiatValue: 9, fiatCurrency: "eur", timestamp: 0, notes: null }];
  const csv = csvExportText(rows, "Long Term", "usd");
  assert.match(csv.split("\n")[0], /Price \(EUR\),Amount,Total value \(EUR\),Fee,Fee Currency,Notes,Portfolio,Currency$/);
  assert.match(csv, /"KAS","buy","4\.5","2\.0","9\.0","0\.00","EUR","","Long Term","EUR"/);
  const mixed = csvExportText([...rows, { type: "sell", amountSompi: "100000000", fiatValue: 3, timestamp: 1000, notes: "=x" }], "A", "jpy");
  assert.match(mixed.split("\n")[0], /Total value \(JPY\)/, "rows in two currencies: the app's in the header");
  assert.match(mixed, /"0\.00","JPY","'=x","A","JPY"/, "a row without one in the app's; notes defused");
  assert.equal(csvHeaderCurrency(["Date (UTC+0:00)", "Total value (EUR)"]), "eur");
  assert.equal(csvHeaderCurrency(["Total value (XYZ)"]), null, "only the app's currencies");
  assert.deepEqual(APP_CURRENCY_CODES, [...settings.matchAll(/\["[^"]+", "([a-z]{3})"\]/g)].map((m) => m[1]), "the same list as Settings");
  assert.match(core, /const fileCurrency = csvHeaderCurrency\(headerFields, isAppCurrency\) \|\| store\.currency;/);
  assert.match(core, /if \(f\.length > 7 && String\(f\[7\]\)\.trim\(\)\.toLowerCase\(\) === fiatCurrency\) \{/, "a fee folds in only in the row's own currency");
  assert.match(core, /nameColumn !== 8 && currencyColumn !== 8/);
  assert.match(core, /const row = \{ type, amountSompi, fiatValue: total, fiatCurrency, timestamp, notes: kept, portfolioId: portfolio\.id \};/);
});

check("row ids are UUIDs (others get a stable one) and escaped", () => {
  assert.match(newUuid(), UUID_RE);
  assert.match(newUuid(), /^[0-9A-F-]+$/, "uppercase, as iOS writes them");
  const odd = '"><img src=x onerror=alert(1)>';
  assert.match(uuidForRowId(odd), /^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
  assert.equal(uuidForRowId(odd), uuidForRowId(odd), "stable");
  assert.equal(rowIdOf("11111111-1111-4111-8111-111111111111"), "11111111-1111-4111-8111-111111111111");
  assert.equal(rowIdOf("1712345678-0.5"), uuidForRowId("1712345678-0.5"));
  assert.match(core, /t\.id = rowIdOf\(t\.id\);/);
  assert.match(home, /data-tx="\$\{esc\(tx\.id\)\}"/);
  assert.match(home, /data-delete="\$\{esc\(tx\.id\)\}"/);
});

check("Add to Portfolio from a swap: dollars as US dollars, another coin priced by its date", () => {
  const dollar = portfolioPrefill({ id: "x", fromTicker: "usdttrc20", toTicker: "kas", fromAmount: "12.5", toAmount: "100", createdAt: 5 });
  assert.equal(dollar.fiatCurrency, "usd");
  assert.equal(dollar.fiatValue, 12.5);
  const coin = portfolioPrefill({ id: "y", fromTicker: "btc", toTicker: "kas", fromAmount: "0.001", toAmount: "100", createdAt: 5 });
  assert.equal(coin.fiatCurrency, null);
  assert.equal(coin.fiatValue, 0);
  assert.match(core, /fiatCurrency = undefined, pricePending = fiatCurrency === null,/, "the prefill's null asks for the backfill");
  assert.match(core, /fiatValue: pricePending \? 0 : Number\(fiatValue\) \|\| 0,\n\s+fiatCurrency: \(!pricePending && portfolioFiatCurrency\(fiatCurrency\)\) \|\| store\.currency,/);
  assert.match(core, /notes: importedNote\(notes, pricePending\)/);
  assert.match(core, /if \(pricePending\) startPriceBackfillIfNeeded\(\);/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`portfolio currency: ${passed} passed`);
