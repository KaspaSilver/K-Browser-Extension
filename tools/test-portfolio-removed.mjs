// Portfolio left the extension (owner, 2026-12-13: "it doesn't need it"). Notifications took its place
// in the dock, Contacts its square on the Wallet; the Wallet's Kaspa Price card and its chart stay, in
// src/price-*.js and src/wallet-price-card.js. While a backup is owed, a reminder that can only be put
// off shows when the Wallet opens. The real price card on a small page (tools/mini-dom.mjs); nothing
// reaches a network.
// Run: node tools/test-portfolio-removed.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { installPage, stubModules, settle, makeEvent } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
const page = installPage();
const DAY = 86_400_000;
const now = Date.now();
const points = [0, 1, 2, 3].map((i) => [now - (3 - i) * DAY / 4, 0.1 + i * 0.01]);
const world = { pending: true, funded: false, opened: 0 };
stubModules(root, {
  "src/account-backup.js": {
    keepRest: true,
    backupBannerHtml: () => "",
  },
  "shared/engine/prices.js": {
    keepRest: true,
    fetchKasPrice: async () => ({ price: 0.13, change24h: 4, fetchedAt: now }), peekKasPrice: () => ({ price: 0.13, change24h: 4, fetchedAt: now }),
    fetchKasPriceHistory: async () => points, peekKasPriceHistory: () => ({ points, fetchedAt: now }), fetchKasMarketStats: async () => null,
  },
});
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const app = page.document.getElementById("app");
const clean = (el) => el.textContent.replace(/\s+/g, " ").trim();
const click = async (el) => { el.dispatchEvent(makeEvent("click")); await settle(); };

const card = await import("../src/wallet-price-card.js");
const dock = await import("../src/dock.js");
const format = await import("../src/price-format.js");

await check("no Portfolio: its files, tab, square, Add to Portfolio and ledger are gone", () => {
  const src = readdirSync(new URL("src/", root));
  for (const gone of ["portfolio.js", "portfolio-core.js", "portfolio-currency.js", "portfolio-swap-keys.js", "swap-portfolio.js", "csv-text.js", "portfolio.css",
    "portfolio-charts.js", "portfolio-ui.js", "portfolio-screens.js", "portfolio-price-card.js"]) assert.ok(!src.includes(gone), gone);
  for (const file of src.filter((f) => /\.(js|css)$/.test(f))) {
    const text = read(`src/${file}`);
    assert.doesNotMatch(text, /from "\.\/portfolio|import\("\.\/portfolio|Add to Portfolio"|showAddToPortfolio|data-swap-add-portfolio|selectTab\("portfolio"\)/, file);
  }
  const popup = read("src/popup.js");
  assert.doesNotMatch(popup, /id: "portfolio"|portfoliosWorthText|registerTab\("portfolio"/);
  assert.doesNotMatch(read("src/manage.js"), /title: "Add to Portfolio"|chartPieFill/);
});

await check("the dock: Notifications | Wallet | Usernames | Settings; Notifications is a tab of its own", () => {
  const text = read("src/dock.js");
  assert.match(text, /const TABS = \[\["notifications", "Notifications"\], \["profile", "Wallet"\], \["kachat", "Usernames"\], \["settings", "Settings"\]\];/);
  assert.match(text, /if \(screen === "notifications"\) return "notifications";/);
  const popup = read("src/popup.js");
  assert.match(popup, /dock\.registerTab\("notifications", \(\) => openBell\(\)\);/);
  assert.doesNotMatch(popup, /bellButtonHtml|#bell"|\$\("#bell"\)/, "no bell on the Wallet's toolbar");
  // the unread dot is the Notifications tab's; the Wallet keeps its expired-name dot
  assert.match(popup, /dock\.setBadge\("notifications", bell\.unreadCount\(\) > 0\);\n\s+dock\.setBadge\("profile", expiredNames\.count > 0\);/);
  const bell = read("src/bell.js");
  assert.match(bell, /export async function showBellPage\(/);
  assert.match(bell, /tabTopHtml\("Notifications", \{ rightHtml: '<button class="bar-text" id="bell-clear">Clear All<\/button>' \}\)/);
  assert.match(bell, /if \(unreadCount\(\) > 0\) markAllSeen\(\);/, "seen while it shows, without painting forever");
  assert.doesNotMatch(bell, /export function showBell\(|bellButtonHtml/);
  // what a row opens comes back to Notifications
  assert.match(popup, /showManageAddress\(\{ address: main, onBack: back,/);
});

await check("the Wallet: Contacts is the square beside Your Usernames, with its count; no Contacts row", () => {
  const popup = read("src/popup.js");
  assert.match(popup, /<div class="wallet-squares">\n\s+\$\{squareHtml\(\{ id: "address-book", title: "Contacts", icon: addressBook\.CONTACTS_ICON, detail: String\(addressBook\.addressBookEntries\(\)\.length\) \}\)\}\n\s+\$\{squareHtml\(\{ id: "domains", title: "Your Usernames"/);
  assert.doesNotMatch(popup, /class="glass nav-row" id="address-book"/);
  assert.match(popup, /addressBook\.onAddressBookChange\(\(\) => \{\n\s+const detail = document\.querySelector\("#address-book \.wallet-square-detail"\);/);
});

await check("the Wallet's price card stays: the price, its move, the chart with Back to the Wallet", async () => {
  let back = 0;
  app.innerHTML = card.walletPriceCardHtml();
  app.dataset.screen = "home";
  card.bindWalletPriceCard({ onBack: () => { back += 1; } });
  await settle(5);
  const el = page.document.getElementById("wallet-price");
  assert.match(clean(el), /Kaspa Price.*\$0\.13/);
  // on 1D the live 24 h figure, not the line's, which can be behind it (K iOS 345a03c3 M20)
  assert.match(clean(el), /↑ 4\.00% 24h/);
  assert.ok(el.querySelector(".trend-line"));
  await click(el.querySelector("button"));
  await settle(5);
  assert.equal(app.dataset.screen, "wallet-price");
  assert.equal(dock.currentTab(), "profile", "the Wallet tab's screen");
  assert.equal(clean(app.querySelector("#back")), "Wallet");
  assert.match(clean(app), /KAS Price/);
  assert.match(clean(app), /Converter/);
  await click(app.querySelector("#back"));
  assert.equal(back, 1);
  // on testnet the converter still says KAS (market data)
  assert.match(read("src/ui.js"), /const KEEPS_KAS = new Set\(\["wallet-price"\]\);/);
});

await check("the price pipeline: a spot fetch per currency, a pair's figures only while it's the one asked for", () => {
  const core = read("src/price-core.js");
  assert.match(core, /const spotFetching = new Map\(\);/);
  assert.match(core, /const result = await spotFetching\.get\(cur\);\n\s+if \(epoch !== market\.epoch \|\| cur !== store\.currency\) return;/);
  assert.match(core, /if \(epoch !== market\.epoch \|\| unitKey\(alternateUnit\(\) \|\| \{\}\) !== unitKey\(unit\)\) return;\n\s+if \(points\.length\) market\.altCache\[key\] = points;/);
  assert.doesNotMatch(core, /scopedTransactions|importCsv|importAddress|startPriceBackfill|store\.data|kachat\.portfolios\./, "no ledger left in it");
});

await check("money as the price shows it: zero-decimal currencies follow K; nothing reads -0 or +$0.00", () => {
  const { ZERO_DECIMAL_CURRENCIES, fiatDecimalsFor, moneyText, bitcoinText, priceText, compactMoneyText, displayedFiat, roundedForDisplay, percentFixed } = format;
  assert.deepEqual([...ZERO_DECIMAL_CURRENCIES].sort(), ["idr", "jpy", "krw"]);
  assert.equal(fiatDecimalsFor("JPY"), 0);
  assert.equal(moneyText(1234.56, "jpy", "¥"), "¥" + (1235).toLocaleString(), "whole yen");
  assert.equal(moneyText(-0.004, "usd", "$"), "$0.00");
  assert.equal(moneyText(-2, "krw", "₩"), "-₩2");
  assert.equal(bitcoinText(-1e-15), "₿0.000000000000");
  assert.equal(priceText(15.234, "jpy", "¥"), "¥15.23", "two under 100");
  assert.equal(priceText(-0.000001, "usd", "$"), "$0.00000");
  assert.equal(compactMoneyText(512.4, "jpy", "¥"), "¥512");
  assert.equal(displayedFiat(-0.004, "usd"), 0);
  assert.equal(Object.is(roundedForDisplay(-0.0001, 2), 0), true, "no negative zero");
  assert.equal(percentFixed(-0.04), "0.0");
});

await check("the backup reminder: while it's owed, Back Up Now or Not Now - never Don't Show Again", async () => {
  const backup = await import("../src/account-backup.js");
  const { BACKUP_REMINDER, remindBackup, setBackupContext, backupStatus } = backup;
  assert.equal(BACKUP_REMINDER.title, "Back Up Your Account");
  const address = "kaspa:qowedbackup";
  setBackupContext({ accountId: "a1", address, hasFunds: false });
  backupStatus.forget(address);
  assert.equal(remindBackup({ onClose: () => {} }), false, "nothing owed: nothing shown");
  backupStatus.markPending(address);
  assert.equal(remindBackup({ onClose: () => {} }), true);
  await settle();
  const panel = page.document.querySelector(".action-panel");
  assert.ok(panel, "the panel shows");
  const rows = [...panel.querySelectorAll(".action-row")].map(clean);
  assert.deepEqual(rows, ["Back Up Now", "Not Now"]);
  assert.doesNotMatch(clean(panel), /Don't Show Again|Never/);
  backupStatus.forget(address);
  const popup = read("src/popup.js");
  // once a popup per account, from the Wallet, never over a panel or another screen
  assert.match(popup, /if \(remindBackup\(\{ onClose: showHome \}\)\) backupReminded\.add\(id\);/);
  assert.match(popup, /refreshHome\(\);\n\s+scheduleBackupReminder\(\);/);
  assert.ok(!existsSync(new URL("src/starter-tips.js", root)), "the starter tip stays gone");
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
