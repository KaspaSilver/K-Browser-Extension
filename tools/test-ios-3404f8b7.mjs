// K iOS 3404f8b7 (K-Desktop 2ddf65d), the December 29 audit's fixes the extension has too: Usernames says it's connecting, or
// why it can't, with Try Again, never "Coming soon"; Request Payment never spins for good; Delete Account says kUSDT isn't in
// its total; a name's "sold" row waits for a read that answers. Run: node tools/test-ios-3404f8b7.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules, settle } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
const FRESH = `kaspa:q${"f".repeat(60)}`;
const MAIN = `kaspa:q${"m".repeat(60)}`;
let active = "a1", freshAnswer = null, prepareAnswer = null, historyAnswer = null;
let owned = [];
const looked = [], rows = [], changes = [];
const registry = {
  manifest: { params: {} }, graceMs: 0,
  prepare: () => prepareAnswer(), refresh: async () => {}, refreshIfStale: async () => {}, onChange: (fn) => changes.push(fn),
  listings: async () => [], lapsed: async () => [], inGrace: async () => [], activity: async () => [], offersFor: async () => [],
  claimLookup: async (name) => { looked.push(name); return { kind: "free", gap: {} }; },
  history: async (name) => historyAnswer(name),
};
const actions = {
  myKey: "k", myAddress: MAIN, pending: [], openRegistrations: [], virtualDaa: 0n, subscribe: () => () => {}, resume: () => {},
  isOwnKey: () => true, ownNamesAndOffers: async () => ({ names: owned, offers: [] }),
};
const runtime = { registry, actions, engine: { address: MAIN } };
stubModules(root, {
  "src/wallet.js": {
    price: async () => null, formatFiat: () => "", cachedAddresses: async () => ({ main: MAIN }), nextFreshSpendingAddress: () => freshAnswer(),
    formatKas: (sompi) => String(Number(sompi) / 1e8),
  },
  "src/vault.js": { readAccounts: async () => ({ activeAccountId: active, accounts: [] }) },
  "src/bell.js": { record: (row) => rows.push(row) },
  "src/kachat-names.js": {
    kachatLaunched: true, kachatLive: true, kachatNames: async () => runtime, kachatRegistry: () => registry, kachatBoundAddress: () => MAIN,
  },
});
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const app = () => document.querySelector("#app") || document.body;

await check("Usernames: a spinner while it connects, then why it can't with Try Again, then the names; never Coming soon", async () => {
  const { showKachatMarket } = await import("../src/market.js");
  const { hub } = await import("../src/kachat-live.js");
  let fail, answer;
  prepareAnswer = () => new Promise((resolve, reject) => { fail = reject; answer = resolve; });
  showKachatMarket({ search: "kaspa" });
  await settle();
  assert.doesNotMatch(app().textContent, /Coming soon|Registration isn't open yet/);
  assert.match(app().textContent, /Checking…/, "a typed name says it's checking");
  assert.ok(document.querySelector("#km-sections .spinner"));
  fail(new Error("The registry can't be reached."));
  await settle();
  assert.match(document.querySelector("#km-status").textContent, /can't be reached/);
  assert.match(document.querySelector("#search-result").textContent, /can't be reached/);
  assert.doesNotMatch(app().textContent, /Coming soon|Registration isn't open yet/);
  assert.equal(document.querySelector("#km-sections .spinner"), null);
  const again = () => document.querySelector("[data-hub-retry]");
  assert.equal(again().textContent, "Try Again");
  // it fails once more: back to Try Again
  again().click(); await settle();
  assert.equal(again().textContent, "Checking…");
  fail(new Error("The registry can't be reached.")); await settle();
  assert.equal(again().textContent, "Try Again");
  again().click(); await settle();
  answer(); await settle(400);
  assert.equal(hub.isLive, true); assert.equal(hub.retrying, false);
  assert.equal(again(), null);
  assert.deepEqual(looked, ["kaspa"], "what was typed meanwhile is looked up, once");
  assert.match(document.querySelector("#search-result").textContent, /Available/);
  assert.match(document.querySelector("#km-sections").textContent, /No names are listed right now/);
  // up, but its lists and a search don't load: Try Again there too, and the search is asked again once they do
  const lists = registry.listings, lookup = registry.claimLookup;
  registry.listings = registry.claimLookup = async () => { throw new Error("Usernames are still loading. Try again in a moment."); };
  await hub.reload(); hub.lookup("kaspa"); await settle(400);
  const reload = () => document.querySelector("[data-hub-reload]");
  assert.equal(reload().textContent, "Try Again");
  assert.match(document.querySelector("#search-result").textContent, /still loading/);
  registry.listings = lists; registry.claimLookup = lookup;
  reload().click(); await settle(400);
  assert.equal(reload(), null); assert.equal(hub.retrying, false);
  assert.deepEqual(looked, ["kaspa", "kaspa"]);
  assert.match(document.querySelector("#search-result").textContent, /Available/);
  hub.onChange = null;
});

await check("Request Payment: a fresh address that can't be worked out says so, and Try Again looks again", async () => {
  const { showRequestPayment } = await import("../src/request-payment.js");
  freshAnswer = async () => { throw new Error("locked"); };
  showRequestPayment();
  await settle(5);
  const where = () => document.querySelector("#req-where");
  assert.match(where().textContent, /Couldn't prepare the next address\. Try again\./);
  assert.equal(where().querySelector(".spinner"), null);
  assert.equal(document.querySelector("#ss-continue").disabled, true);
  freshAnswer = async () => ({ index: 1 });
  document.querySelector("#req-fresh-retry").click(); await settle(5);
  assert.ok(document.querySelector("#req-fresh-retry"), "no address is no answer");
  // another window switched accounts: its address never shows on this account's request
  freshAnswer = async () => ({ index: 1, address: FRESH });
  active = "a2"; document.querySelector("#req-fresh-retry").click(); await settle(5);
  assert.ok(document.querySelector("#req-fresh-retry"));
  active = "a1"; document.querySelector("#req-fresh-retry").click(); await settle(5);
  assert.equal(document.querySelector("#req-fresh-retry"), null);
  assert.match(where().textContent, /never been used or handed out/);
  assert.equal(document.querySelector("#ss-continue").disabled, false);
});

await check("Delete Account: the kUSDT its total leaves out", async () => {
  const { showDeleteAccountSheet, kusdtNotCountedText } = await import("../src/delete-account.js");
  const { kusdtStorageKeys } = await import("../shared/engine/kusdt-store.js");
  assert.equal(kusdtNotCountedText(MAIN, 12_500_000n), "Not counted here: 12.50 kUSDT.");
  assert.equal(kusdtNotCountedText(MAIN, 0n), "", "known to be none");
  assert.equal(kusdtNotCountedText(MAIN), "", "never had any");
  assert.equal(kusdtNotCountedText(null), "");
  localStorage.setItem(kusdtStorageKeys(MAIN).activity, "[]");
  assert.equal(kusdtNotCountedText(MAIN), "", "an empty list is saved for every account");
  localStorage.setItem(kusdtStorageKeys(MAIN).activity, JSON.stringify([{ id: "x" }]));
  assert.equal(kusdtNotCountedText(MAIN), "kUSDT isn't counted here.");
  showDeleteAccountSheet({ confirmSubtitle: "x", total: Promise.resolve(1n), kusdtNote: "kUSDT isn't counted here.", onConfirm: () => {} });
  assert.equal(document.querySelector("[data-delete-kusdt]").textContent, "kUSDT isn't counted here.");
  showDeleteAccountSheet({ confirmSubtitle: "x", total: Promise.resolve(1n), onConfirm: () => {} });
  assert.equal(document.querySelector("[data-delete-kusdt]"), null);
  assert.match(read("src/settings.js"), /kusdtNote: kusdtNotCountedText\(main, kusdtUnitsOf\(account\.id\)\)/);
  assert.match(read("src/onboarding.js"), /kusdtNote: kusdtNotCountedText\(address\)/);
});

await check("the bell: a sold name whose history can't be read is asked about again, and its row comes", async () => {
  const { checkKachatNamesNews } = await import("../src/kachat-notifier.js");
  const key = `kachat-names-notifier-v1:${MAIN}`;
  const kept = () => JSON.parse(localStorage.getItem(key));
  const was = { expiresAt: "9", renewNoted: true };
  localStorage.setItem(key, JSON.stringify({ names: { "sold.kachat": was }, offersOnMine: [], myOffers: { o1: "wanted.kachat" } }));
  owned = [];
  historyAnswer = async () => { throw new Error("offline"); };
  await checkKachatNamesNews();
  assert.deepEqual(rows, []);
  assert.deepEqual(kept().names, { "sold.kachat": was }); assert.deepEqual(kept().myOffers, { o1: "wanted.kachat" });
  historyAnswer = async (name) => (name === "sold.kachat" ? [{ op: "sale", txId: "t1", price: 100_000_000n }] : [{ op: "offer_decline" }]);
  await checkKachatNamesNews();
  assert.deepEqual(rows.map((r) => r.title), ["sold.kachat sold", "Offer on wanted.kachat declined"]);
  assert.deepEqual(kept().names, {}); assert.deepEqual(kept().myOffers, {});
  await checkKachatNamesNews();
  assert.equal(rows.length, 2, "once");
});

if (failures.length) { console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`); process.exit(1); }
console.log(`\n${passed} passed`);
process.exit(0);
