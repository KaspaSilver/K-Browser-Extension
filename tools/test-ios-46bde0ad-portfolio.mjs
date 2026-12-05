// Portfolio as K iOS 5213b7a2, 46bde0ad and a512e744 have it (K-Desktop 76e344e, 032e31d): the last
// portfolio can be deleted and none is seeded again; with none the + and Add to Portfolio ask for one
// first; a swap is found in a portfolio under its swap key or its Kaspa transactions; Import Address
// leaves out a swap already held; Kaspa's price is the Wallet's, Value is the whole width. The real
// screens on a small page (tools/mini-dom.mjs); nothing reaches a network.
// Run: node tools/test-ios-46bde0ad-portfolio.mjs
import assert from "node:assert/strict";
import { installPage, stubModules, settle, makeEvent } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
const page = installPage();
const MAIN = "kaspa:qchatting";
const DAY = 86_400_000;
const now = Date.now();
const TRADE = "cd".repeat(32);
const DEPOSIT = "ef".repeat(32);
const points = [0, 1, 2, 3].map((i) => [now - (3 - i) * DAY / 4, 0.1 + i * 0.01]);
const world = { account: "a1", dayPrice: 0.05, transactions: [] };

stubModules(root, {
  "src/vault.js": { readAccounts: async () => ({ activeAccountId: world.account, accounts: [{ id: world.account }] }) },
  "src/wallet.js": { cachedAddresses: async () => ({ main: MAIN }), formatKas: String },
  "src/account-backup.js": { backupBannerHtml: () => "" },
  "src/camera.js": {}, "src/names.js": { looksLikeName: () => false },
  "shared/engine/qr.js": { drawKaspaQr: async () => {} },
  "shared/engine/prices.js": {
    keepRest: true,
    fetchKasPrice: async () => ({ price: 0.13, change24h: 4, fetchedAt: now }), peekKasPrice: () => ({ price: 0.13, change24h: 4, fetchedAt: now }),
    fetchKasPriceHistory: async () => points, peekKasPriceHistory: () => ({ points, fetchedAt: now }), fetchKasMarketStats: async () => null,
    resolveDailyPrices: async (days) => Object.fromEntries(days.map((d) => [d, world.dayPrice])), resolveDailyPriceSingle: async () => world.dayPrice,
  },
});
globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (/offset=0/.test(String(url)) ? world.transactions : []), text: async () => "" });

const core = await import("../src/portfolio-core.js");
const portfolio = await import("../src/portfolio.js");
const card = await import("../src/portfolio-price-card.js");
const dock = await import("../src/dock.js");
const { trendPoints } = await import("../src/trend-card.js");
const KEYS = await import("../src/portfolio-swap-keys.js");
const HISTORY = await import("../src/swap-history.js");
dock.enableDock(true);
dock.registerTab("portfolio", () => portfolio.showPortfolio());

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
  for (const el of page.document.querySelectorAll(".panel-backdrop, .action-layer")) el.remove();
  await settle();
}
const app = page.document.getElementById("app");
const saved = async (id = world.account) => (await page.chrome.storage.local.get(`kachat.portfolios.${id}`))[`kachat.portfolios.${id}`];
const panel = () => page.document.querySelectorAll(".pf-panel").at(-1);
const choices = () => page.document.querySelectorAll(".action-row");
const clean = (el) => el.textContent.replace(/\s+/g, " ").trim();
const click = async (el) => { assert.ok(el, "it's there"); assert.equal(el.disabled, false); el.click(); await settle(); };
const type = async (el, value) => { el.value = value; el.dispatchEvent(makeEvent("input")); await settle(); };

await check("a wallet that never had a list gets Portfolio 1; its last one can be deleted, and none is seeded again", async () => {
  await portfolio.showPortfolio();
  assert.deepEqual(core.portfolios().map((p) => p.name), ["Portfolio 1"]);
  // the gear's choices in the panel beside it, Delete asking in the middle (K iOS 4b37172c)
  await click(app.querySelector("[data-gear]"));
  assert.deepEqual(choices().map(clean), ["Rename", "Delete 'Portfolio 1'"], "nothing to reorder");
  await click(choices()[1]);
  assert.deepEqual(choices().map(clean), ["Delete Portfolio", "Cancel"]);
  assert.match(clean(page.document.querySelector(".action-panel-head")), /Delete 'Portfolio 1'\?.*'Portfolio 1' and its transactions will be deleted\. This can't be undone\./);
  await click(choices()[0]);
  await settle(3);
  assert.deepEqual((await saved()).portfolios, []);
  assert.equal(core.activePortfolio(), null);
  // loaded again as another account and back: the empty list is read, not seeded
  world.account = "a2";
  await core.loadStore();
  assert.deepEqual(core.portfolios().map((p) => p.name), ["Portfolio 1"], "another account's own first list");
  world.account = "a1";
  await core.loadStore();
  assert.deepEqual(core.portfolios(), []);
  await portfolio.showPortfolio();
  assert.match(clean(app), /No Transactions Yet/);
  assert.equal(app.querySelector(".pf-pcard"), null);
});

await check("with none, the + asks to create one first, then its choices open on it", async () => {
  app.querySelector("#pf-actions").click();
  await settle();
  assert.equal(choices().length, 0);
  assert.match(clean(panel()), /Create a Portfolio.*You don't have a portfolio yet\. Create one to add transactions to it\./);
  const name = panel().querySelector("#pf-new-name");
  assert.equal(name.value, "Portfolio 1");
  await type(name, "Long Term");
  await click(panel().querySelector('[data-bar="trailing"]'));
  await settle(5);
  assert.deepEqual(core.portfolios().map((p) => p.name), ["Long Term"]);
  assert.deepEqual(choices().map(clean), ["Add Transaction", "Add Kaspa Address", "Import CSV", "Export CSV"]);
});

await check("a CSV import with none still makes one, named by the file; nothing imported leaves none", async () => {
  await core.deletePortfolio(core.activeId());
  assert.equal((await core.importCsv("a,b\n1,2\n")).count, 0);
  assert.deepEqual(core.portfolios(), []);
  assert.equal(core.activeId(), null);
  const csv = 'Date (UTC+0:00),Token,Type,Price (USD),Amount,Total value (USD),Fee,Fee Currency,Notes,Portfolio\n"2026-01-02 03:04:05","KAS","buy","0.1","100","10","","","","Savings"\n';
  const result = await core.importCsv(csv);
  assert.deepEqual([result.count, result.portfolioNames], [1, ["Savings"]]);
  assert.deepEqual(core.portfolios().map((p) => [p.name, p.transactions.length]), [["Savings", 1]]);
});

await check("a swap's keys: its swap key, a Trestly trade's txid, the deposit K paid", () => {
  const history = [
    { id: TRADE, provider: "trestly", kasSendTxId: TRADE },
    { id: "cn1", kasSendTxId: DEPOSIT },
    { id: "cn2", kasSendTxId: "sent" },
  ];
  assert.deepEqual(KEYS.swapPortfolioKeys(history[0]), [`changenow:${TRADE}`, TRADE]);
  assert.deepEqual(KEYS.swapPortfolioKeys(history[1]), ["changenow:cn1", DEPOSIT]);
  assert.deepEqual(KEYS.swapPortfolioKeys(history[2]), ["changenow:cn2"], "not a txid");
  assert.equal(KEYS.swapHeldUnderKeys(history[1], new Set([DEPOSIT])), true);
  assert.equal(KEYS.swapHeldUnderKeys(history[1], new Set()), false);
  assert.deepEqual(KEYS.portfolioKeysForKaspaTxId(DEPOSIT, history), [`changenow:${DEPOSIT}`, "changenow:cn1"]);
  assert.deepEqual([...KEYS.kaspaTxIdsHeldAsSwaps(new Set(["changenow:cn1"]), history)], [DEPOSIT]);
});

await check("Import Address leaves out a swap the portfolio holds already (W2)", async () => {
  HISTORY.updateSwapHistory(MAIN, () => [{ id: "cn1", kasSendTxId: DEPOSIT, createdAt: 1 }]);
  await core.addTransaction({ type: "sell", amountKas: 5, fiatValue: 1, timestamp: now, sourceTxId: "changenow:cn1" });
  const address = `kaspa:${"q".repeat(61)}`;
  const tx = (id, out) => ({ transaction_id: id, block_time: now, is_accepted: true, inputs: [{ previous_outpoint_address: address, previous_outpoint_amount: "600000000" }], outputs: [{ script_public_key_address: out, amount: "500000000" }] });
  world.transactions = [tx(DEPOSIT, "kaspa:changenow"), tx("12".repeat(32), "kaspa:someone")];
  await portfolio.showPortfolio();
  await click(app.querySelector("#pf-actions"));
  await click(choices().find((c) => clean(c) === "Add Kaspa Address"));
  // your own address is a button on this screen, not a choice of its own (K 1de489f0)
  await click(panel().querySelector("#pf-addr-chatting"));
  assert.equal(panel().querySelector("#pf-addr").value, MAIN);
  assert.equal(panel().querySelector("#pf-addr-own").hidden, true);
  await type(panel().querySelector("#pf-addr"), address);
  await click(panel().querySelector('[data-bar="trailing"]'));
  await settle(20);
  const rows = core.scopedTransactions();
  assert.equal(rows.filter((r) => r.sourceTxId === DEPOSIT).length, 0, "not counted twice");
  assert.equal(rows.filter((r) => r.sourceTxId === "12".repeat(32)).length, 1);
  assert.equal(core.feeSummary().count, 2, "its network fee still counts");
});

await check("Add to Portfolio flags a transaction held as the swap it was part of; a swap brings its own price", async () => {
  await portfolio.showAddToPortfolio({ txid: DEPOSIT, direction: "out", amountSompi: 500_000_000n, time: now, sourceAddress: MAIN });
  assert.match(clean(panel()), /Savings\s*Already added/);
  panel().closest(".panel-backdrop").remove();
  let added = null;
  const swap = { id: "cn9", fromTicker: "usdt", fromNetwork: "trx", toTicker: "kas", fromAmount: "20", toAmount: "400", payoutAddress: "kaspa:qfresh", status: "finished", createdAt: now };
  await portfolio.showAddSwapToPortfolio(swap, { onAdded: (p) => { added = p; } });
  await click(panel().querySelector("[data-choose]"));
  assert.match(clean(panel()), /Transaction Details.*Swap.*cn9/);
  assert.equal(panel().querySelector("#pf-atp-amount").value, "400.00");
  assert.equal(panel().querySelector("#pf-atp-price").value, "0.05");
  await click(panel().querySelector('[data-bar="trailing"]'));
  await settle(5);
  const row = core.scopedTransactions().find((t) => t.sourceTxId === "changenow:cn9");
  assert.deepEqual([row.type, row.amountSompi, row.fiatValue, row.fiatCurrency, row.notes, row.sourceAddress], ["buy", "40000000000", 20, "usd", "ChangeNOW swap cn9", "kaspa:qfresh"]);
  assert.equal(added.name, "Savings");
});

await check("Add to Portfolio with none: its first step creates one", async () => {
  await core.deletePortfolio(core.activeId());
  await portfolio.showAddSwapToPortfolio({ id: "cn10", fromTicker: "btc", toTicker: "kas", fromAmount: "0.001", toAmount: "100", createdAt: now });
  assert.match(clean(panel()), /Create a Portfolio/);
  await type(panel().querySelector("#pf-atp-name"), " ");
  assert.equal(panel().querySelector("#pf-atp-create").disabled, true);
  await type(panel().querySelector("#pf-atp-name"), "Swaps");
  await click(panel().querySelector("#pf-atp-create"));
  await settle(5);
  assert.equal(panel().querySelector("#pf-atp-price").value, "0.05", "the day's price, for a coin that isn't dollars");
  await click(panel().querySelector('[data-bar="trailing"]'));
  await settle(5);
  assert.deepEqual(core.portfolios().map((p) => [p.name, p.transactions.length]), [["Swaps", 1]]);
});

await check("Portfolio's page: Value the whole width with its line, no price card", async () => {
  await portfolio.showPortfolio();
  assert.equal(app.querySelector("#pf-open-price"), null);
  const value = app.querySelector("#pf-open-value");
  assert.match(clean(value), /^Value\$13\.00|^Value \$13\.00/);
  assert.ok(value.querySelector(".trend-line") || /Not enough history/.test(clean(value)));
  await click(value);
  assert.equal(app.dataset.screen, "portfolio:value");
  await click(app.querySelector("#back"));
  assert.equal(app.dataset.screen, "portfolio:home");
  assert.deepEqual(trendPoints([[0, 5], [10, 5]], 100, 60), [[0, 30], [100, 30]], "a flat line through the middle");
  assert.deepEqual(trendPoints([[0, 1], [10, 2]], 100, 60), [[0, 58], [100, 2]]);
});

await check("the Wallet's price card: the price, its move, the chart with Back to the Wallet; the portfolios' worth", async () => {
  let back = 0;
  app.innerHTML = `${card.walletPriceCardHtml()}<span id="worth"></span>`;
  app.dataset.screen = "home";
  const worth = page.document.getElementById("worth");
  card.bindWalletPriceCard({ onBack: () => { back += 1; }, worthEl: worth });
  await settle(5);
  const el = page.document.getElementById("wallet-price");
  assert.match(clean(el), /Kaspa Price.*\$0\.13/);
  // on 1D the live 24 h figure, not the line's, which can be behind it (K iOS 345a03c3 M20)
  assert.match(clean(el), /↑ 4\.00% 24h/);
  assert.ok(el.querySelector(".trend-line"));
  assert.equal(worth.textContent, "$13.00");
  assert.equal(card.portfoliosWorthText(), "$13.00");
  assert.equal(card.portfoliosWorthText("another account"), "");
  await core.setValuesHidden(true);
  assert.equal(worth.textContent, core.MASKED);
  await core.setValuesHidden(false);
  await click(el.querySelector("button"));
  await settle(5);
  assert.equal(app.dataset.screen, "wallet-price");
  assert.equal(dock.currentTab(), "profile", "the Wallet tab's screen, not Portfolio's");
  assert.equal(page.document.getElementById("dock").hidden, false);
  assert.equal(clean(app.querySelector("#back")), "Wallet");
  await click(app.querySelector("#back"));
  assert.equal(back, 1);
  await core.deletePortfolio(core.activeId());
  assert.equal(card.portfoliosWorthText(), "", "no portfolio");
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
process.exit(0);
