// K iOS 30eefd5b / 5d9bb760 / 46bde0ad (K-Desktop a66a817, d0adeed, 76e344e): the bell, kUSDT and
// usernames.
// - an address whose notifications are off stays out of the bell entirely, Kaspa and kUSDT alike;
// - a balance increase the history doesn't explain is checked against the coins: seen ones file
//   nothing, a new coin's transaction is read and filed as Received, own change never is;
// - a "Received kUSDT" row's id comes from its coins, and the wallet hands each holding's address over;
// - kUSDT Address Visibility's right side, the swipe to hide and the Open Trestly pill;
// - Username Fees, and the bell's 3 days / 1 day before a name expires.
// src/bell.js runs for real with its screen and wallet modules stood in for; the rest are the pure
// helpers evaluated and source checks.
// Run: node tools/test-ios-46bde0ad-kusdt-bell.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { clockAhead, kusdtBellId, listsInBell, spendsOwnFunds, stableNotificationHash, unattributedCoinReceipts } from "../src/bell-receipts.js";
import { dueExpiryReminder } from "../src/kachat-expiry-reminders.js";
import { feeKasText, NO_FIGURE } from "../src/kachat-fee-text.js";
import { visibilityBalanceTags, visibilityKnownUsed, kusdtFeeText, makeHolding } from "../shared/ui/kusdt-wallet.js";
import { Failure } from "../shared/engine/kachat-names/codec.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// --- src/bell.js with its screens, node and REST API stood in for ----------------------------------

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => { memory.set(k, String(v)); },
  removeItem: (k) => { memory.delete(k); },
};
const net = { balances: {}, history: {}, coins: {}, txs: {}, medianLag: 130_000, coinReads: 0, txReads: [] };
globalThis.__bellTest = net;
globalThis.fetch = async (url) => {
  const id = String(url).match(/\/transactions\/([^?]+)/)?.[1];
  net.txReads.push(id);
  const tx = net.txs[id];
  return tx ? { ok: true, json: async () => tx } : { ok: false, json: async () => null };
};
const stubs = {
  "./ui.js": "export const esc = String; export const showSheet = () => {}; export const render = () => {}; export const app = null;",
  "./kachat-ui.js": "export const SYMBOLS = {}; export const openPanel = () => {};",
  "./action-panel.js": "export const askInPanel = () => {};",
  "./net.js": 'export const NETWORK = "mainnet"; export const KAS_UNIT = "KAS"; export const reencodeAddress = (a) => a;',
  "./log.js": "export const logWarn = (...a) => { globalThis.__bellTest.warned = a.map(String).join(' '); };",
  "./swipe-hide.js": "export const bindSwipeToHide = () => ({});",
  "./wallet.js": `
    const t = globalThis.__bellTest;
    export const restApiUrl = () => "https://api.test";
    export const balancesFor = async (list) => Object.fromEntries(list.map((a) => [a, t.balances[a] ?? 0n]));
    export const recentTransactions = async (a) => (t.onHistory?.(a), t.history[a] ?? []);
    export const namesNodeMethods = () => ({
      currentDagPoint: async () => ({ pastMedianTime: BigInt(Date.now() - t.medianLag) }),
      getUtxosWithCovenants: async ([a]) => {
        t.coinReads += 1;
        if (t.coins[a] === null) throw new Error("no node");
        return (t.coins[a] ?? []).map((id, i) => ({ outpoint: { transactionId: id.replace("coinbase:", ""), index: 0 }, isCoinbase: id.startsWith("coinbase:"), blockDaaScore: BigInt(9000 - i) })).reverse();
      },
    });`,
};
registerHooks({
  resolve(specifier, context, next) {
    if (stubs[specifier] && context.parentURL?.endsWith("/src/bell.js")) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const bell = await import("../src/bell.js");

const MAIN = "kaspa:qmain";
const S1 = "kaspa:qspending1";
const COLD = "kaspa:qcold";
const THEIRS = "kaspa:qsomeoneelse";
const id = (n) => String(n).repeat(64).slice(0, 64);
const tx = (txid, { from = THEIRS, to = S1, amount = 100_000_000, at = Date.now(), unresolved = false } = {}) => ({
  transaction_id: txid, block_time: at,
  inputs: [unresolved ? { previous_outpoint_hash: id("e"), previous_outpoint_index: 0 } : { previous_outpoint_address: from }],
  outputs: [{ index: 0, script_public_key_address: to, amount }],
});
const entries = () => JSON.parse(memory.get(`kachat_bell_entries:mainnet:${MAIN}`) || "[]");
// the address a notice names (K iOS 63daa3ed) is checked in test-ios-63daa3ed.mjs
const titles = () => entries().map((e) => e.title.replace(/ on kaspa(test)?:\S+$/, ""));
const addresses = [
  { address: MAIN, label: "Chatting address", chatting: true },
  { address: S1, label: "Spending address" },
];
const look = (list = addresses) => bell.checkReceipts(list, { force: true, account: MAIN });
/** A fresh bell whose first look has happened with these balances. */
async function begin(balances = {}, list = addresses) {
  memory.clear();
  bell.useAccount(null);
  bell.useAccount(MAIN);
  Object.assign(net, { balances, history: {}, coins: {}, txs: {}, medianLag: 130_000, coinReads: 0, txReads: [], onHistory: null, warned: null });
  await look(list);
  assert.deepEqual(entries(), [], "a first look only records where things stand");
}

await check("a receipt the history explains is filed as before, once, with no read of the coins", async () => {
  await begin({ [S1]: 5n });
  net.balances[S1] = 100_000_005n;
  net.history[S1] = [tx(id(1))];
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
  assert.equal(entries()[0].targetId, S1);
  net.balances[S1] = 5n;
  await look();
  net.balances[S1] = 100_000_005n;
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
  assert.equal(net.coinReads, 0);
  assert.equal(net.warned, null);
});

await check("the balance read low once and is back to coins already seen: nothing is filed (owner 2026-12-01)", async () => {
  await begin({ [S1]: 194_454_365n });
  net.txs[id(2)] = tx(id(2), { amount: 194_454_365, at: Date.now() - 3 * 86_400_000 });
  net.coins[S1] = [id(2)];
  for (let i = 0; i < 2; i += 1) {
    net.balances[S1] = 0n;
    await look();
    net.balances[S1] = 194_454_365n;
    await look();
  }
  assert.deepEqual(titles(), []);
  assert.deepEqual(net.txReads, [id(2)], "its coin is read once, then known");
  // a wallet imported with many coins: one old one read says the older ones are old too
  const coins = Array.from({ length: 300 }, (_, i) => String(i).padStart(64, "a"));
  await begin({ [S1]: 5n });
  for (const c of coins) net.txs[c] = tx(c, { at: Date.now() - 86_400_000 });
  net.coins[S1] = coins;
  net.balances[S1] = 1n;
  await look();
  net.balances[S1] = 5n;
  await look();
  assert.deepEqual(titles(), []);
  assert.deepEqual(net.txReads, [coins[0]]);
});

await check("a new coin the history doesn't have is read and filed as Received, dated when it came", async () => {
  await begin({ [S1]: 0n });
  const at = Date.now() - 20_000;
  net.balances[S1] = 250_000_000n;
  net.txs[id(3)] = tx(id(3), { amount: 250_000_000, at });
  net.coins[S1] = [id(3), `coinbase:${id(9)}`];
  await look();
  assert.deepEqual(titles(), ["Received 2.5 KAS"]);
  assert.equal(entries()[0].timestamp, at);
  assert.deepEqual(net.txReads, [id(3)], "a block reward's transaction isn't asked for");
});

await check("own change is never news: by its inputs, by a lookup of an unresolved one, or noted when sent", async () => {
  await begin({ [S1]: 0n });
  net.balances[S1] = 100_000_000n;
  net.txs[id(4)] = tx(id(4), { from: MAIN });
  net.coins[S1] = [id(4)];
  await look();
  net.balances[S1] = 200_000_000n;
  net.txs[id(5)] = tx(id(5), { unresolved: true });
  net.txs[id("e")] = tx(id("e"), { to: MAIN });
  net.coins[S1] = [id(4), id(5)];
  await look();
  // a kUSDT combine: its coins sit at their contract address, so no input is yours
  bell.noteOwnTransaction(MAIN, id(6).toUpperCase());
  net.balances[S1] = 300_000_000n;
  net.history[S1] = [tx(id(6), { from: "kaspa:pcontract" })];
  await look();
  assert.deepEqual(titles(), []);
  // noted while a look is under way
  net.balances[S1] = 400_000_000n;
  net.history[S1] = [tx(id(7), { from: "kaspa:pcontract" })];
  net.onHistory = (a) => { if (a === S1) bell.noteOwnTransaction(MAIN, id(7)); };
  await look();
  assert.deepEqual(titles(), []);
  assert.ok(JSON.parse(memory.get(`kachat_bell_handled:mainnet:${MAIN}`)).includes(id(6)), "kept through the look's own save");
});

await check("a coin whose transaction can't be read leaves one neutral row, for what wasn't covered", async () => {
  await begin({ [S1]: 0n });
  net.balances[S1] = 300_000_000n;
  net.txs[id(1)] = tx(id(1), { amount: 100_000_000 });
  net.coins[S1] = [id(1), id(8)];
  await look();
  assert.deepEqual(titles().sort(), ["Balance increased by 2 KAS", "Received 1 KAS"]);
  net.balances[S1] = 0n;
  await look();
  net.balances[S1] = 300_000_000n;
  await look();
  assert.equal(entries().length, 2, "never again for the same coins");
});

await check("the coins can't be read: nothing is guessed and the next look tries again", async () => {
  await begin({ [S1]: 0n });
  net.balances[S1] = 100_000_000n;
  net.coins[S1] = null;
  await look();
  assert.deepEqual(titles(), []);
  net.coins[S1] = [id(1)];
  net.txs[id(1)] = tx(id(1));
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
});

await check("a clock running fast doesn't make a new payment look old", async () => {
  await begin({ [S1]: 0n });
  // this computer is an hour ahead of the network
  net.medianLag = 3_600_000 + 130_000;
  net.balances[S1] = 100_000_000n;
  net.history[S1] = [tx(id(1), { at: Date.now() - 3_600_000 })];
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
  assert.equal(clockAhead(1_000_000, 1_000_000 - 130_000), 0);
  assert.equal(clockAhead(1_000_000, 0), 0);
  assert.equal(clockAhead(1e12, 1e11), 86_400_000);
});

await check("an address whose notifications are off stays out of the bell, and nothing comes late", async () => {
  await begin({ [S1]: 0n });
  assert.equal(bell.setReceiveSwitch(MAIN, S1, false), true);
  net.balances[S1] = 100_000_000n;
  net.history[S1] = [tx(id(1))];
  await look();
  net.balances[S1] = 200_000_000n; // and one the history doesn't have yet
  net.history[S1] = [];
  net.coins[S1] = [id(1), id(2)];
  await look();
  assert.deepEqual(titles(), []);
  bell.setReceiveSwitch(MAIN, S1, true);
  net.balances[S1] = 300_000_000n;
  net.history[S1] = [tx(id(3)), tx(id(2)), tx(id(1))];
  await look();
  assert.equal(entries().length, 1, "only what came after it was switched on");
  assert.ok(entries()[0].id.includes(id(3)));
});

await check("Cold Storage with Alerts Off is out of the bell, unless the address is a spending one too", async () => {
  const list = [...addresses, { address: COLD, label: "Cold storage (A)", quiet: true }, { address: S1, label: "Cold storage (A)", quiet: true }];
  await begin({ [S1]: 0n, [COLD]: 0n }, list);
  net.balances = { [S1]: 100_000_000n, [COLD]: 100_000_000n };
  net.history = { [S1]: [tx(id(1))], [COLD]: [tx(id(2), { to: COLD })] };
  await look(list);
  assert.deepEqual(entries().map((e) => e.targetId), [S1]);
  assert.equal(listsInBell({}), true);
  assert.equal(listsInBell({ switchOn: false }), false);
  assert.equal(listsInBell({ alertsOff: true }), false);
});

await check("the chatting address files plain transfers only, never a balance increase", async () => {
  await begin({ [MAIN]: 0n });
  net.balances[MAIN] = 100_000_000n;
  net.history[MAIN] = [];
  net.coins[MAIN] = [id(1)];
  await look();
  assert.deepEqual(titles(), []);
  assert.equal(net.coinReads, 0);
});

await check("kUSDT: a holding's own switch, and the same coins are the same row", async () => {
  await begin();
  assert.equal(bell.addressListsInBell(MAIN, S1), true);
  bell.setReceiveSwitch(MAIN, S1, false);
  assert.equal(bell.addressListsInBell(MAIN, S1.toUpperCase()), false);
  assert.equal(bell.addressListsInBell(MAIN, MAIN), true);
  const a = kusdtBellId([`${id(1)}:0`, `${id(2)}:1`], 1);
  assert.equal(a, kusdtBellId([`${id(2)}:1`, `${id(1)}:0`], 2), "in any order, at any time");
  assert.notEqual(a, kusdtBellId([`${id(1)}:0`], 1));
  assert.equal(kusdtBellId(null, 42), "kusdt-42");
  assert.equal(stableNotificationHash(""), "cbf29ce484222325", "FNV-1a, as K and Desktop");
  const row = { id: a, source: "wallet", title: "Received 1.00 kUSDT", targetId: "kusdt", account: MAIN };
  bell.record(row);
  bell.record({ ...row, title: "again" });
  assert.deepEqual(titles(), ["Received 1.00 kUSDT"]);
  bell.removeEntry(a);
  bell.record(row);
  assert.deepEqual(titles(), [], "deleted, it stays gone");
  bell.record({ ...row, id: "other", account: "kaspa:qanother" });
  assert.deepEqual(titles(), [], "never in another account's bell");
  const kusdt = read("src/kusdt.js");
  assert.match(kusdt, /listsInBell: \(address\) => bell\.addressListsInBell\(ctx\.main, address\),/);
  assert.match(kusdt, /bell\.record\(\{ id: kusdtBellId\(outpoints, stamp\), source: "wallet"/);
  assert.match(kusdt, /markOwnTransaction: \(txid\) => bell\.noteOwnTransaction\(ctx\.main, txid\),/);
});

await check("the pure look: five reads at most, at or below the floor is old, an account switch stops it", async () => {
  const ids = ["1", "2", "3", "4", "5", "6", "7"].map(id);
  let reads = 0;
  const base = { coinTxIds: ids, readTo: () => 10n, fetchTx: async (t) => { reads += 1; return tx(t, { at: t === id(7) ? 500 : 2000 }); }, floor: 1000 };
  const found = await unattributedCoinReceipts(base);
  assert.equal(reads, 5);
  assert.deepEqual(found.receipts.map((r) => r.txid), ids.slice(0, 5), "newest first, as given");
  assert.deepEqual(found.unread, ids.slice(5));
  assert.equal(found.filed, 50n);
  assert.deepEqual([...found.handledNow].sort(), ids);
  const old = await unattributedCoinReceipts({ ...base, coinTxIds: [id(1), id(7), id(2), id(3)] });
  assert.deepEqual(old.receipts.map((r) => r.txid), [id(1)], "from the first old one on, all were looked at before");
  assert.deepEqual(old.unread, []);
  assert.equal((await unattributedCoinReceipts({ ...base, handled: new Set(ids) })).nothingNew, true);
  const gone = await unattributedCoinReceipts({ ...base, switched: () => true });
  assert.equal(gone.abandoned, true);
  assert.deepEqual(gone.receipts, []);
  assert.equal(await spendsOwnFunds(tx(id(1)), new Set([THEIRS])), true);
  assert.equal(await spendsOwnFunds(tx(id(1)), new Set([MAIN])), false);
  assert.equal(await spendsOwnFunds(tx(id(1), { unresolved: true }), new Set([MAIN])), null, "unknown isn't own");
});

// --- kUSDT's screens ---------------------------------------------------------------------------------

const screens = read("src/kusdt-screens.js");
const between = (text, start, end) => {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `markers found: ${start}`);
  return text.slice(from, to);
};

await check("kUSDT Address Visibility: the kUSDT it holds, else Used / Unused, … while checking; never KAS or a guessed 0", () => {
  const empty = makeHolding(3, "kaspa:q3", 0n, 0);
  assert.equal(visibilityKnownUsed(empty), null);
  assert.equal(visibilityKnownUsed(empty, { usedIndices: new Set([3]) }), true);
  assert.equal(visibilityKnownUsed(makeHolding(3, "kaspa:q3", 5n, 1)), true);
  assert.equal(visibilityKnownUsed(makeHolding(null, MAIN, 0n, 0)), true, "the Chatting Address is always used");
  assert.deepEqual(visibilityBalanceTags({ units: null, used: null }), [{ kind: "checking" }]);
  assert.deepEqual(visibilityBalanceTags({ units: 0n, used: false }), [{ kind: "unused" }]);
  assert.deepEqual(visibilityBalanceTags({ units: 5n, used: null }), [{ kind: "kusdt", units: 5n }]);
  const html = new Function("esc", "formatKusdt", `${between(screens, "function visibilityTagsHtml(", "\n}\n")}\n}; return visibilityTagsHtml;`)(String, (u) => `${u} kUSDT`);
  assert.equal(html([{ kind: "kusdt", units: 5n }]), '<span class="accent tiny">5 kUSDT</span>');
  assert.match(html([{ kind: "used" }]), /used-badge used">Used</);
  assert.match(html([{ kind: "unused" }]), />Unused</);
  assert.match(html([{ kind: "checking" }]), />…</);
  const view = between(screens, "function openVisibility(", "// --- §8");
  assert.match(view, /units: w\.heldHoldings\(\) == null \? null : h\.units/, "an amount not known isn't 0");
  assert.match(view, /new IntersectionObserver\(/, "only rows on screen ask");
  assert.match(view, /while \(asking\.size < 5 /);
  assert.match(view, /if \(answer === true \|\| answer === false\) probed\.set/, "a failed read is no answer");
  assert.match(view, /if \(rows\) watchRows\(rows\);/, "again on every repaint, so when the live list lands too");
  assert.doesNotMatch(view, /KAS/);
});

await check("Manage kUSDT: swipe left to hide, never the Chatting Address; Open Trestly beside Bridged by Trestly", () => {
  const manage = between(screens, "export function openManageKusdt(", "// --- §7 kUSDT Address Visibility");
  assert.match(manage, /return chatting \? card : `\s+<div class="swipe-wrap" data-swipe=/);
  assert.match(manage, /bindSwipeToHide\(wrap, \{ onHide: \(\) => hideHolding\(id\) \}\)/);
  assert.match(manage, /if \(!h \|\| h\.spendingIndex == null\) return;/);
  assert.match(manage, /if \(swipes\.get\(card\.dataset\.open\)\?\.wasSwiped\(\)\) return;/);
  assert.match(manage, /action: \(\) => hideHolding\(id\),/, "the ⋮'s Hide Address is the same");
  const pills = between(manage, '<div class="kusdt-pills">', "</div>");
  assert.match(pills, /id="kusdt-about">Bridged by /);
  assert.match(pills, /id="kusdt-open-trestly">.*Open Trestly/);
  assert.match(manage, /\$\("#kusdt-open-trestly"\)\.onclick = \(\) => openExternal\(kusdtDeployment\(NETWORK\)\.siteUrl\);/);
  assert.equal(kusdtFeeText(2_345_678n), "0.02345678 KAS", "a fee is shown whole (L39)");
});

// --- Usernames ------------------------------------------------------------------------------------------

await check("Username Fees: top left of Usernames, 7 days / 30 days / all time, – when unknown", () => {
  assert.equal(feeKasText(3_722_200_000_000n, "KAS", "en-US"), "37,222 KAS");
  assert.equal(feeKasText(1_234_560_000n, "KAS", "en-US"), "12.35 KAS");
  assert.equal(feeKasText(0n, "KAS", "en-US"), "0 KAS");
  assert.equal(NO_FIGURE, "–");
  const fees = read("src/kachat-fees.js");
  assert.match(fees, /sompi == null \? NO_FIGURE : feeKasText\(sompi, KAS_UNIT\)/);
  for (const text of ["All Time", "Last 24 Hours", "Last 7 Days", "Last 30 Days", "A username's price is paid to Kaspa miners as the network fee. K takes nothing."]) assert.ok(fees.includes(text), text);
  const market = read("src/market.js");
  assert.match(market, /<span id="km-stats">\$\{statsButton\(\)\}<\/span>\s+<div class="nav-title">Usernames<\/div>/);
  assert.match(market, /const statsButton = \(\) => \(isLive\(\) \? feesButtonHtml\(\) : ""\);/);
  // the walk from the genesis for an old chain copy never runs in the popup
  assert.match(read("src/kachat-names.js"), /registry\._rebuildFeeDaysIfNeeded = \(\) => \{\};/);
  assert.match(read("shared/engine/kachat-names/registry.js"), /if \(total == null\) this\._rebuildFeeDaysIfNeeded\(m\);/);
});

await check("the bell says a name expires 3 days and 1 day before, with how long is really left", () => {
  const day = 86_400_000;
  const expiresAt = new Date(2026, 11, 20, 18, 0).getTime();
  const params = { graceMs: BigInt(30 * day), renewWindowMs: BigInt(30 * day) };
  const info = { name: "kaspa", expiresAt: BigInt(expiresAt) };
  const at = (ms) => dueExpiryReminder(info, params, expiresAt - ms);
  assert.equal(at(3 * day + 1000), null);
  assert.deepEqual(at(3 * day), { id: "3days", when: "in 3 days" });
  assert.deepEqual(at(1.5 * day), { id: "3days", when: "in 2 days" }, "the popup was opened late");
  assert.deepEqual(at(day), { id: "1day", when: "tomorrow" });
  assert.deepEqual(at(3_600_000), { id: "1day", when: "today" });
  assert.equal(at(0), null, "expired: the grace rows say it");
  // testnet's short clock: both would land on renewal opening, which has its own row
  const short = { graceMs: 600_000n, renewWindowMs: 600_000n };
  assert.equal(dueExpiryReminder(info, short, expiresAt - 60_000), null);
  const notifier = read("src/kachat-notifier.js");
  assert.match(notifier, /if \(soon && !s\.oneDayNoted && !\(soon\.id === "3days" && s\.threeDaysNoted\)\) \{/);
});

await check("a registry error is a plain sentence", () => {
  assert.equal(new Failure("the registry is still being read from the chain").shown, "Usernames are still loading. Try again in a moment.");
  const source = between(read("src/kachat-live.js"), "const errorText = ", "\n};\n");
  const errorText = new Function("heldCoinsError", "Failure", `${source}\n}; return errorText;`)((e) => e, Failure);
  assert.equal(errorText(new Failure("commit: no record")), "Something went wrong with usernames. Try again in a moment.");
  assert.equal(errorText(new Failure("Not enough KAS on your chatting address for this.")), "Not enough KAS on your chatting address for this.");
  assert.equal(errorText(new Error("Sent, but not confirmed yet.")), "Sent, but not confirmed yet.", "a send's own words are kept");
  assert.equal(errorText(null), "Something went wrong.");
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
