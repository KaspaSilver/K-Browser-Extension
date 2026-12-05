// The bell and Manage Addresses from K iOS 01f71184 / b2d6775c / a0271930 / 09c9e601 / e0ecf6ec
// (K-Desktop 14489c5, 0642315, 6dfa609, caf31b5):
// - the bell's Clear All at the top left (asks first) and Delete on a left swipe or a right-click;
//   removed rows stay gone by id, and Clear All takes only the rows shown;
// - received KAS listed (an address whose notifications are off: not at all since K 46bde0ad,
//   tools/test-ios-46bde0ad-kusdt-bell.mjs); the catch-up reads 3 transactions and skips sums past u64;
// - each address's Received switch (spending addresses' ⋮ and the Chatting Address's new ⋮) and the
//   Notifies / Silent tag;
// - Manage Addresses: Chatting / Spending under the Total Balance, "0 KAS" on empty cards, "--"
//   for unknown balances, Hide All waiting for kUSDT and clearing empty kUSDT addresses.
// Pure helpers evaluated, the rest source checks.
// Run: node tools/test-ios-bell-received.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BELL_REMOVED_MAX, parseRemovedIds, rememberRemovedIds, rowsToClear, parseMutedAddresses, withAddressSwitch, CATCH_UP_TX_COUNT,
} from "../src/bell-removed.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const bell = read("src/bell.js");
const manage = read("src/manage.js");
const css = read("src/styles.css");
const between = (text, start, end) => {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `markers found: ${start}`);
  return text.slice(from, to);
};

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// --- the pure helpers ---------------------------------------------------------------------------

check("removed ids: read back oldest first, anything unreadable is none", () => {
  assert.deepEqual(parseRemovedIds('["a","b"]'), ["a", "b"]);
  assert.deepEqual(parseRemovedIds(["a", "", null, 3]), ["a", "3"]);
  assert.deepEqual(parseRemovedIds("not json"), []);
  assert.deepEqual(parseRemovedIds('{"a":1}'), []);
  assert.deepEqual(parseRemovedIds(null), []);
});

check("removed ids: each once, added at the end, the newest 1,000 kept", () => {
  assert.deepEqual(rememberRemovedIds(["a"], ["b", "a", "", "c"]), ["a", "b", "c"]);
  const many = Array.from({ length: BELL_REMOVED_MAX }, (_, i) => `id${i}`);
  const next = rememberRemovedIds(many, ["new"]);
  assert.equal(next.length, BELL_REMOVED_MAX);
  assert.equal(next[0], "id1", "the oldest goes");
  assert.equal(next.at(-1), "new");
  assert.equal(BELL_REMOVED_MAX, 1000);
});

check("Clear All takes only the rows the bell drew (K-Desktop caf31b5); no list: all", () => {
  const rows = [{ id: "new" }, { id: "a" }, { id: "b" }];
  assert.deepEqual(rowsToClear(rows, ["a", "b"]).map((r) => r.id), ["a", "b"], "a row recorded since stays");
  assert.deepEqual(rowsToClear(rows).map((r) => r.id), ["new", "a", "b"]);
  assert.deepEqual(rowsToClear(null, ["a"]), []);
});

check("the Received switch: lowercased, sorted, null when nothing changes (K-Desktop 0642315)", () => {
  assert.deepEqual([...parseMutedAddresses('["Kaspa:QAB", " kaspa:qcd "]')], ["kaspa:qab", "kaspa:qcd"]);
  assert.equal(parseMutedAddresses("not json").size, 0);
  assert.equal(parseMutedAddresses(null).size, 0);
  const none = new Set();
  assert.deepEqual(withAddressSwitch(none, "kaspa:QZZ", false), ["kaspa:qzz"]);
  const some = new Set(["kaspa:qzz"]);
  assert.deepEqual(withAddressSwitch(some, "kaspa:qaa", false), ["kaspa:qaa", "kaspa:qzz"]);
  assert.deepEqual(withAddressSwitch(some, "KASPA:QZZ", true), []);
  assert.equal(withAddressSwitch(some, "kaspa:qzz", false), null, "already off");
  assert.equal(withAddressSwitch(none, "kaspa:qzz", true), null, "already on");
  assert.equal(withAddressSwitch(none, "", false), null);
});

check("a receipt look reads 3 transactions (K 01f71184 audit B6)", () => {
  assert.equal(CATCH_UP_TX_COUNT, 3);
  assert.match(bell, /wallet\.recentTransactions\(address, CATCH_UP_TX_COUNT\)/);
  assert.doesNotMatch(bell, /recentTransactions\(address, 10\)/);
});

// --- the bell -------------------------------------------------------------------------------------

check("removed rows stay gone: record refuses them, Delete and Clear All remember their ids", () => {
  const record = between(bell, "export function record(", "\n}\n");
  assert.match(record, /if \(removedIds\.has\(String\(id\)\)\) return;/);
  const remove = between(bell, "export function removeEntry(", "\n}\n");
  assert.match(remove, /rememberRemoved\(\[clean\]\)/);
  const clear = between(bell, "export function clearShown(", "\n}\n");
  assert.match(clear, /const cleared = rowsToClear\(entries, drawnIds\);/);
  assert.match(clear, /rememberRemoved\(cleared\.map\(\(e\) => e\.id\)\)/);
  assert.match(bell, /const removedKey = \(\) => `kachat_bell_removed:\$\{scope\}`;/);
  assert.match(bell, /removedList = scope \? parseRemovedIds\(read\(removedKey\(\), \[\]\)\) : \[\];/, "loaded per account");
  assert.match(bell, /const BELL_KEYS = \[[^\]]*"kachat_bell_removed", "kachat_bell_receive_muted"\];/, "deleted with the account");
  assert.match(bell, /write\(`\$\{removedName\}:\$\{toKey\}`/, "carried with Change Chatting Address");
});

check("the sheet: Clear All top left (asks first), Done top right, Delete on a swipe and a right-click", () => {
  const show = between(bell, "export function showBell(", "\n}\n");
  assert.match(show, /title: "Notifications", trailing: "Done", full: true,/);
  assert.match(show, /firstElementChild\.outerHTML = '<button class="bar-text" id="bell-clear">Clear All<\/button>'/);
  assert.match(show, /confirmClearAll\(\(\) => clearShown\(drawnIds\)\)/);
  assert.match(show, /drawnIds = entries\.map\(\(e\) => e\.id\);/, "the rows drawn");
  assert.match(show, /bindSwipeToHide\(wrap, \{ onHide: \(\) => removeEntry\(id\) \}\)/);
  assert.match(show, /if \(swipe\.wasSwiped\(\)\) return;/);
  assert.match(show, /addEventListener\("contextmenu"/);
  assert.match(show, /title: "Delete", hint: "Removes it from this list on this device\.", icon: TRASH, tint: "danger"/);
  assert.match(show, /class="swipe-hide bell-delete"/);
  assert.match(bell, /title: "Clear All Notifications\?",/);
  // asked in the panel in the middle (K iOS 4b37172c)
  assert.match(bell, /askInPanel\(\{\n\s+title: "Clear All Notifications\?",\n\s+note: "They're removed from this list on this device\. New notifications still come in\.",\n\s+choices: \[\{ title: "Clear All", icon: TRASH, tint: "danger", action: onConfirm \}\],/);
  assert.doesNotMatch(bell, /bell-actions/, "no Clear All in the list's body any more");
  assert.match(css, /\.swipe-hide\.bell-delete \{ border-radius: 0; background: #ff3b30; \}/);
});

check("an address whose notifications are off files nothing, and is still looked at (K 46bde0ad, owner 2026-12-01)", () => {
  assert.match(bell, /export const unreadCount = \(\) => entries\.filter\(\(e\) => !e\.quiet && e\.timestamp > lastSeenAt\)\.length;/);
  const receipts = between(bell, "export async function checkReceipts(", "\n}\n");
  assert.match(receipts, /const muted = mutedSet\(account\);/);
  assert.match(receipts, /const listed = listsInBell\(\{ switchOn: !muted\.has\(address\), alertsOff: !alertsOn\.has\(address\) \}\);/);
  assert.match(receipts, /if \(!a\.quiet\) alertsOn\.add\(key\);/, "a quiet address passed in (Cold Storage with Alerts Off)");
  assert.doesNotMatch(receipts, /if \(muted\.has\(address\)\) continue/, "its transactions are still marked handled");
});

check("a sum past u64 skips the transaction (K 01f71184 R6)", () => {
  const receipts = between(bell, "export async function checkReceipts(", "\n}\n");
  assert.match(bell, /const sompiTo = \(tx, address\) => checkedSompiSum\(/);
  assert.match(receipts, /const toAddress = sompiTo\(tx, address\);/);
  assert.match(receipts, /if \(!txId \|\| toAddress == null \|\| toAddress <= 0n\) continue;/);
  assert.match(bell, /import \{ checkedSompiSum \} from "\.\.\/shared\/engine\/amounts\.js";/);
});

check("the switch is kept per account by its chatting address", () => {
  assert.match(bell, /const mutedKeyFor = \(main\) => `kachat_bell_receive_muted:\$\{scopeFor\(main\)\}`;/);
  assert.match(bell, /export function isReceiveSwitchOn\(main, address\)/);
  assert.match(bell, /export function setReceiveSwitch\(main, address, on\)/);
});

// --- Manage Addresses --------------------------------------------------------------------------

const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const groupedKas8 = (sompi) => {
  const value = BigInt(sompi ?? 0);
  return `${(value / 100_000_000n).toLocaleString("en-US")}.${String(value % 100_000_000n).padStart(8, "0")}`;
};
const helpers = manage.slice(manage.indexOf("/** Whether a receive here rings"), manage.indexOf("const CHEVRON_SMALL"));
const CARD_ICONS = { bell: "<svg-bell/>", bellSlash: "<svg-slash/>" };
// eslint-disable-next-line no-new-func
const { receiveNotifyTagHtml, addressCardKasText, addressListTotals } = new Function("esc", "groupedKas8", "CARD_ICONS",
  `${helpers.replace(/export /g, "")}; return { receiveNotifyTagHtml, addressCardKasText, addressListTotals };`)(esc, groupedKas8, CARD_ICONS);

check("the card's balance: \"0 KAS\" when empty, \"-- KAS\" when unknown (K 01f71184, caf31b5)", () => {
  assert.equal(addressCardKasText(0n), "0 KAS");
  assert.equal(addressCardKasText(150_000_000n), "1.50000000 KAS");
  assert.equal(addressCardKasText(null), "-- KAS");
  assert.equal(addressCardKasText(undefined), "-- KAS");
  assert.equal(addressCardKasText("x"), "-- KAS");
});

check("Total Balance: Chatting / Spending, one unknown address makes Spending and the Total unknown", () => {
  assert.deepEqual(addressListTotals(5n, [1n, 2n]), { chatting: 5n, spending: 3n, total: 8n });
  assert.deepEqual(addressListTotals(5n, []), { chatting: 5n, spending: 0n, total: 5n });
  assert.deepEqual(addressListTotals(5n, [1n, null]), { chatting: 5n, spending: null, total: null });
  assert.deepEqual(addressListTotals(null, [1n]), { chatting: null, spending: 1n, total: null });
});

check("the Notifies / Silent tag", () => {
  assert.match(receiveNotifyTagHtml(true), /class="receive-notify-tag on" role="img" aria-label="Receive notifications on"><svg-bell\/>Notifies</);
  assert.match(receiveNotifyTagHtml(false), /class="receive-notify-tag off" role="img" aria-label="Receive notifications off"><svg-slash\/>Silent</);
  assert.match(manage, /\$\{showsUsage \? \(notifyTagHtml \? `<div class="ac-usage-row">\$\{usage\}\$\{notifyTagHtml\}<\/div>` : usage\) : ""\}/);
  assert.match(css, /\.receive-notify-tag\.on \{/);
  assert.match(css, /\.ac-usage-row \{/);
});

check("Manage Addresses: the cards' balances, tags, the Chatting Address's ⋮ and the switch rows", () => {
  const paint = between(manage, "export function showManageAddresses(", "\n  paint();\n  load();\n}");
  assert.match(paint, /amountHtml: esc\(addressCardKasText\(state\.chatting\.balance\)\),/);
  assert.match(paint, /amountHtml: esc\(addressCardKasText\(row\.balanceSompi\)\),/);
  assert.doesNotMatch(paint, /amountHtml: `\$\{esc\(groupedKas8/);
  assert.match(paint, /notifyTagHtml: notifyTag\(state\.chatting\.address\),/);
  assert.match(paint, /notifyTagHtml: notifyTag\(row\.address\),/);
  assert.match(paint, /menuAttr: "data-chatting-menu",/);
  assert.match(paint, /const menu = event\.target\.closest\("\[data-chatting-menu\]"\);\n\s+if \(menu\) \{ chattingActions\(menu\); return; \}/);
  assert.match(paint, /rows: \[receiveSwitchRow\(address, \{ isChatting: true \}\)\]/);
  assert.match(paint, /\.\.\.\(main\(\) \? \[receiveSwitchRow\(row\.address\)\] : \[\]\),\n\s+\{ label: "Hide Address"/, "between Send to Chatting Address and Hide");
  assert.match(paint, /label: on \? "Turn Off Notifications" : "Turn On Notifications",/);
  assert.match(paint, /: "Notifies you when Kaspa arrives on this address\.",/);
  assert.match(paint, /It isn't listed in Notifications either\./);
  assert.match(paint, /setReceiveSwitch\(main\(\), address, !on\);/);
});

check("Manage Addresses: the Total Balance card shows Chatting / Spending, \"--\" while unknown", () => {
  const card = between(manage, "function totalBalanceCardHtml(", "\n}\n");
  assert.match(card, /<span class="muted tiny">Chatting<\/span>/);
  assert.match(card, /<span class="muted tiny">Spending<\/span>/);
  assert.match(card, /const part = \(sompi\) => \(sompi == null \? "--" : /);
  assert.match(card, /: loading \? '<span class="spinner small-spin"><\/span>' : "-- KAS";/);
  assert.match(manage, /addressListTotals\(state\.chatting\?\.balance \?\? null, state\.list\.rows\.map\(\(r\) => r\.balanceSompi\)\)/);
  assert.match(manage, /fiatText: totals\.total != null \? fiatTextFor\(totals\.total, repaint\) : "",/);
});

check("Hide All waits for kUSDT, then clears empty kUSDT addresses (6dfa609, caf31b5)", () => {
  const hideAll = between(manage, 'title: "Hide All Addresses?",', "\n    });");
  assert.match(hideAll, /if \(tokens\.heldHoldings\(\) == null\) \{ try \{ await tokens\.refreshIfStale\(\); \}/);
  assert.match(hideAll, /if \(kusdtAccount\(\) !== owner\) return;/);
  assert.match(hideAll, /if \(tokens\.heldHoldings\(\) == null \|\| tokens\.clearShownEmpty\(\) === false\) \{/);
  assert.match(hideAll, /toast\("Your kUSDT balances couldn't be checked yet\. Try Hide All again in a moment\."\);/);
  assert.ok(hideAll.indexOf("clearShownEmpty") < hideAll.indexOf("wallet.hideAllSpending(kusdtListedIndices())"), "cleared first, then the listed ones are kept");
  assert.match(read("shared/ui/kusdt-wallet.js"), /function clearShownEmpty\(\) \{\n[^]*?if \(!owner \|\| holdings == null\) return false;/, "the engine refuses while unknown");
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
