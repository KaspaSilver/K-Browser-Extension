// The Profile bell (iOS GlobalNotificationCenter + GlobalNotificationListView, 86471dd / 4500ebc).
// It holds two things only:
//   - Kaspa arriving in one of this wallet's own addresses - the chatting address, a spending
//     address (iOS AddressActivityNotifier);
//   - news about your .kachat names: offers, sales, renewal and expiry, what became of your own
//     offers (kachat-notifier.js, iOS KachatNamesNotifier) - testnet, where names are live.
// Nothing else: no chats, no KaPosts. Rows are kept per account and network, deduped by id,
// capped at 100; opening the list marks everything seen (the red dot goes away).
//
// Clear All at the top left (asks first) and Delete on a left swipe, or a right-click with a mouse
// (K iOS a0271930, K-Desktop 0642315 / 6dfa609 / caf31b5): a removed row stays gone on this
// device, by id (bell-removed.js), and Clear All takes only the rows shown.
//
// Every receive is listed (K iOS 01f71184, K-Desktop 14489c5) except on an address whose own
// notifications are off - Manage Addresses' ⋮ (K iOS b2d6775c) - which stays out of the bell entirely (K iOS 46bde0ad, K-Desktop 76e344e, owner 2026-12-01). It is
// still looked at and its transactions marked handled, so switching it back on files nothing late.
//
// A browser wallet only runs while it is open, so receipts are found the way iOS's catch-up finds
// them: each address's balance is compared with the last one seen, and a rise is attributed to the
// transactions that paid it since then - leaving out any whose inputs come from this wallet's own
// addresses (change, consolidations, sends between your own addresses). A rise the history doesn't
// explain is checked against the address's coins (bell-receipts.js, K iOS 46bde0ad): coins seen
// before are nothing new, a new coin's transaction is read and filed as a receipt, and only one that
// can't be read leaves "Balance increased by". The chatting address counts plain
// transfers only (iOS 56b75c8): a transaction with a payload - a chat payment, a handshake - is
// the chat's own news, and its balance gets no "increased by" row (it moves with every chat). The first look at an address only records
// where it stands, so importing a wallet never fills the bell with old payments - except an address
// just handed out or made (noteFreshAddress, audit 2026-12-05 C1), which starts from 0.

import { esc, render, app } from "./ui.js";
import { askInPanel } from "./action-panel.js";
import { SYMBOLS } from "./kachat-ui.js";
import { NETWORK, KAS_UNIT, reencodeAddress } from "./net.js";
import * as wallet from "./wallet.js";
import { mergeBellEntries } from "./account-scope.js";
import { logWarn } from "./log.js";
import { bindSwipeToHide } from "./swipe-hide.js";
import { checkedSompiSum } from "../shared/engine/amounts.js";
import {
  parseRemovedIds, rememberRemovedIds, rowsToClear, parseMutedAddresses, withAddressSwitch, CATCH_UP_TX_COUNT, CATCH_UP_DEEPER_COUNT,
} from "./bell-removed.js";
import { clockAhead, listsInBell, ownVerdict, spendsOwnFunds, stableNotificationHash, txBlockTimeMs, unattributedCoinReceipts } from "./bell-receipts.js";

const MAX_ENTRIES = 100;
const MAX_HANDLED = 500;
/** A receipt check runs at most this often (the home screen refreshes every 30 s). */
const RECEIPT_INTERVAL_MS = 25_000;

let scope = ""; // `${network}:${chatting address}`
let entries = [];
let lastSeenAt = 0;
// removed by Clear All or Delete (K iOS a0271930 globalNotifCenter.removed.<wallet>), oldest first
let removedList = [];
let removedIds = new Set();
const listeners = new Set();

const entriesKey = () => `kachat_bell_entries:${scope}`;
const seenKey = () => `kachat_bell_seen:${scope}`;
const baselineKey = () => `kachat_bell_balances:${scope}`;
const handledKey = () => `kachat_bell_handled:${scope}`;
const removedKey = () => `kachat_bell_removed:${scope}`;
// each address's own Received switch, per account (K iOS b2d6775c kachat_receive_notify_muted_<wallet>)
const mutedKeyFor = (main) => `kachat_bell_receive_muted:${scopeFor(main)}`;

function read(key, fallback) {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full: kept in memory */ }
}

const scopeFor = (main) => (main ? `${NETWORK}:${String(main).toLowerCase()}` : "");

/** Loads the feed of the account whose chatting address is `main` (call on every account change). */
export function useAccount(main) {
  const next = scopeFor(main);
  if (next === scope) return;
  scope = next;
  const stored = scope ? read(entriesKey(), []) : [];
  // Wallet and .kachat rows only, whatever an older build kept.
  entries = Array.isArray(stored) ? stored.filter((e) => e && (e.source === "wallet" || e.source === "kachat")) : [];
  lastSeenAt = scope ? Number(read(seenKey(), 0)) || 0 : 0;
  removedList = scope ? parseRemovedIds(read(removedKey(), [])) : [];
  removedIds = new Set(removedList);
  // a row another window deleted, written back by a window that still had it: kept out
  entries = entries.filter((e) => !removedIds.has(String(e.id)));
  changed();
}

/** What other windows removed meanwhile (the popup and a full tab each keep their own copy): the
 *  stored list merged in and those rows dropped from this window's, before anything is written -
 *  so a window that still holds a cleared row never writes it back. */
function syncRemoved() {
  if (!scope) return;
  const stored = parseRemovedIds(read(removedKey(), []));
  if (stored.every((id) => removedIds.has(id))) return;
  removedList = rememberRemovedIds(removedList, stored);
  removedIds = new Set(removedList);
  entries = entries.filter((e) => !removedIds.has(String(e.id)));
}

/** A deleted account's notifications go with it (KaPay iOS 99ab88a), on both networks. */
export function forgetAccount(main) {
  for (const [network, hrp] of [["mainnet", "kaspa"], ["testnet", "kaspatest"]]) {
    const address = reencodeAddress(main, hrp);
    if (!address) continue;
    const key = `${network}:${address.toLowerCase()}`;
    for (const name of BELL_KEYS) {
      try { localStorage.removeItem(`${name}:${key}`); } catch { /* nothing kept */ }
    }
    if (key === scope) useAccount(null);
  }
}

const BELL_KEYS = ["kachat_bell_entries", "kachat_bell_seen", "kachat_bell_balances", "kachat_bell_handled", "kachat_bell_removed", "kachat_bell_receive_muted"];

/** Change Chatting Address: the account's feed moves to its new chatting address, on both networks
 *  (account-data.js carryAccountData). A feed the new address already had is merged with it. */
export function carryAccount(fromMain, toMain) {
  for (const [network, hrp] of [["mainnet", "kaspa"], ["testnet", "kaspatest"]]) {
    const from = reencodeAddress(fromMain, hrp);
    const to = reencodeAddress(toMain, hrp);
    if (!from || !to || from.toLowerCase() === to.toLowerCase()) continue;
    const fromKey = `${network}:${from.toLowerCase()}`;
    const toKey = `${network}:${to.toLowerCase()}`;
    const [entriesName, seenName, balancesName, handledName, removedName, mutedName] = BELL_KEYS;
    const at = (name, key, fallback) => read(`${name}:${key}`, fallback);
    write(`${entriesName}:${toKey}`, mergeBellEntries(at(entriesName, toKey, []), at(entriesName, fromKey, []), MAX_ENTRIES));
    write(`${seenName}:${toKey}`, Math.max(Number(at(seenName, toKey, 0)) || 0, Number(at(seenName, fromKey, 0)) || 0));
    // the spending addresses' last balances stay; the new chatting address gets its first look
    write(`${balancesName}:${toKey}`, { ...at(balancesName, fromKey, {}), ...at(balancesName, toKey, {}) });
    write(`${handledName}:${toKey}`, [...new Set([...at(handledName, fromKey, []), ...at(handledName, toKey, [])])].slice(-MAX_HANDLED));
    // what was cleared stays cleared; the silenced addresses stay silent
    write(`${removedName}:${toKey}`, rememberRemovedIds(parseRemovedIds(at(removedName, toKey, [])), parseRemovedIds(at(removedName, fromKey, []))));
    write(`${mutedName}:${toKey}`, [...new Set([...parseMutedAddresses(at(mutedName, fromKey, [])), ...parseMutedAddresses(at(mutedName, toKey, []))])].sort());
    for (const name of BELL_KEYS) {
      try { localStorage.removeItem(`${name}:${fromKey}`); } catch { /* nothing kept */ }
    }
    // the next useAccount loads the carried feed
    if (scope === fromKey || scope === toKey) useAccount(null);
  }
}

export function onBellChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function changed() { for (const fn of listeners) { try { fn(); } catch { /* a listener's own problem */ } } }

// a quiet row (a silenced address's receive, filed before K 46bde0ad kept those out) never lights the dot
export const unreadCount = () => entries.filter((e) => !e.quiet && e.timestamp > lastSeenAt).length;

/** Adds a row once (by id). `source`: "wallet" or "kachat"; `targetId`: the name for .kachat rows.
 *  `account`: the chatting address the row is about - dropped when the bell has moved to another
 *  account meanwhile (a check that started before an account switch). A row removed with Clear All
 *  or Delete is refused: it stays gone on this device (K iOS a0271930). */
export function record({ id, source, title, body = "", timestamp = Date.now(), targetId = null, account = null }) {
  if (!scope || !id || (source !== "wallet" && source !== "kachat")) return;
  if (account && scopeFor(account) !== scope) return;
  syncRemoved();
  if (removedIds.has(String(id))) return;
  if (entries.some((e) => e.id === id)) return;
  entries.unshift({ id, source, title, body, timestamp, targetId });
  if (entries.length > MAX_ENTRIES) entries = entries.slice(0, MAX_ENTRIES);
  write(entriesKey(), entries);
  changed();
}

/** `row` in `account`'s feed, whichever account this window shows by now (K 46bde0ad recordMaybeSent: a
 *  trade whose outcome isn't known goes in the bell of the account it started on). */
export function recordFor(account, row) {
  const key = scopeFor(account);
  if (!key || !row?.id) return;
  if (key === scope) { record(row); return; }
  if (parseRemovedIds(read(`kachat_bell_removed:${key}`, [])).includes(String(row.id))) return;
  const name = `kachat_bell_entries:${key}`;
  const stored = read(name, []);
  const list = Array.isArray(stored) ? stored.filter(Boolean) : [];
  if (list.some((e) => e.id === row.id)) return;
  write(name, [{ id: row.id, source: row.source, title: row.title, body: row.body || "", timestamp: row.timestamp || Date.now(), targetId: row.targetId ?? null }, ...list].slice(0, MAX_ENTRIES));
}

/** Takes K's own line `id` out of `account`'s feed again, whichever account this window shows (a
 *  "Swap Sending" line once the trade answered). Not remembered as deleted: it isn't the person's. */
export function dropFor(account, id) {
  const key = scopeFor(account);
  const clean = String(id || "");
  if (!key || !clean) return;
  if (key === scope) {
    if (!entries.some((e) => e.id === clean)) return;
    entries = entries.filter((e) => e.id !== clean);
    write(entriesKey(), entries);
    changed();
    return;
  }
  const name = `kachat_bell_entries:${key}`;
  const stored = read(name, []);
  if (Array.isArray(stored) && stored.some((e) => e?.id === clean)) write(name, stored.filter((e) => e?.id !== clean));
}

function markAllSeen() {
  lastSeenAt = Date.now();
  write(seenKey(), lastSeenAt);
  changed();
}

function rememberRemoved(ids) {
  syncRemoved();
  removedList = rememberRemovedIds(removedList, ids);
  removedIds = new Set(removedList);
  write(removedKey(), removedList);
}

/** Delete on one row (K iOS a0271930 GlobalNotificationCenter.remove): gone for good here. */
export function removeEntry(id) {
  const clean = String(id || "");
  if (!scope || !entries.some((e) => e.id === clean)) return;
  rememberRemoved([clean]);
  entries = entries.filter((e) => e.id !== clean);
  write(entriesKey(), entries);
  changed();
}

/** Clear All (K iOS a0271930 clearAll): the rows the bell last drew (`drawnIds`, K-Desktop caf31b5),
 *  remembered by id. A row recorded since, never seen, stays. */
export function clearShown(drawnIds) {
  if (!scope || !entries.length) return;
  const cleared = rowsToClear(entries, drawnIds);
  if (!cleared.length) return;
  rememberRemoved(cleared.map((e) => e.id));
  const gone = new Set(cleared.map((e) => e.id));
  entries = entries.filter((e) => !gone.has(e.id));
  write(entriesKey(), entries);
  changed();
}

// --- Each address's own Received switch (K iOS b2d6775c, K-Desktop 0642315) -------------------
// Manage Addresses' ⋮ on a spending address, and on the Chatting Address, turns it off or on, per
// account (`main`: its chatting address). Off: nothing received on it, Kaspa or kUSDT, goes in the
// bell (K iOS 46bde0ad, K-Desktop 76e344e).

function mutedSet(main) {
  if (!main) return new Set();
  try { return parseMutedAddresses(localStorage.getItem(mutedKeyFor(main)) || "[]"); } catch { return new Set(); }
}
/** Whether `address`'s Received switch is on for the account whose chatting address is `main`. */
export function isReceiveSwitchOn(main, address) {
  return !mutedSet(main).has(String(address || "").trim().toLowerCase());
}
/** Turns `address`'s Received switch on or off; true when it changed. */
export function setReceiveSwitch(main, address, on) {
  if (!main) return false;
  const next = withAddressSwitch(mutedSet(main), address, on);
  if (!next) return false;
  write(mutedKeyFor(main), next);
  return true;
}

/** Whether a kUSDT coin received on `address` goes in the bell: the same switch as its Kaspa (K iOS
 *  46bde0ad): the address's own switch. */
export function addressListsInBell(main, address) {
  return listsInBell({ switchOn: isReceiveSwitchOn(main, address) });
}

/** A transaction this wallet made (`main`: its chatting address) is never "Received": a kUSDT send's
 *  KAS change, or what Combine Coins gives back, can come with no input from your own addresses (the
 *  coins sit at their contract address; K-Desktop ui/address-activity.js markOwnTransaction). */
export function noteOwnTransaction(main, txid) {
  const id = String(txid || "").trim().toLowerCase();
  const key = scopeFor(main);
  if (!key || !/^[0-9a-f]{64}$/.test(id)) return;
  const name = `kachat_bell_handled:${key}`;
  const list = read(name, []);
  const known = Array.isArray(list) ? list : [];
  if (!known.includes(id)) write(name, [...known, id].slice(-MAX_HANDLED));
}

/** An address just handed out or made for the account (`main`: its chatting address; null: the one
 *  the bell shows) - Receive's fresh address, a payment request's, a generated spending address,
 *  a quantum one added - starts from 0 unless the bell already has a starting point
 *  for it (audit 2026-12-05 C1): a payment that lands before the bell's first look at it rings
 *  instead of being taken for where it stood. `fresh`: what came before it was handed out is never
 *  news (the look's floor), and coins it can't read leave no "Balance increased by" row. */
export function noteFreshAddress(main, address) {
  const key = main ? scopeFor(main) : scope;
  const clean = String(address || "").trim().toLowerCase();
  if (!key || !clean) return;
  const name = `kachat_bell_balances:${key}`;
  const stored = read(name, {});
  const baseline = stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  if (baseline[clean]) return;
  write(name, { ...baseline, [clean]: { sompi: "0", at: Date.now(), fresh: true } });
}

// --- The Notifications tab ---------------------------------------------------------

const BELL = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
// a payment still waiting for a block (K iOS 5.6 SlowSends)
const WAITING = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--orange, #ff9f0a)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/></svg>';
const RECEIVED = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 7v10M7.5 12.5L12 17l4.5-4.5"/></svg>';


/** "5 minutes ago" (iOS .relative(presentation: .named)). */
function relative(ms) {
  const seconds = Math.round((ms - Date.now()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const steps = [[60, "second"], [60, "minute"], [24, "hour"], [7, "day"], [4.35, "week"], [12, "month"], [Infinity, "year"]];
  let value = seconds;
  for (const [size, unit] of steps) {
    if (Math.abs(value) < size) return rtf.format(Math.round(value), unit);
    value /= size;
  }
  return "";
}

const TRASH = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/><path d="M9 7V4h6v3"/></svg>';

/** Clear All's question (K iOS a0271930 confirmationDialog, K-Desktop's words: "on this device"), in
 *  the panel (K iOS 4b37172c). */
function confirmClearAll(onConfirm) {
  askInPanel({
    title: "Clear All Notifications?",
    note: "They're removed from this list on this device. New notifications still come in.",
    choices: [{ title: "Clear All", icon: TRASH, tint: "danger", action: onConfirm }],
  });
}

/**
 * Notifications, the dock's first tab since Portfolio left (owner, 2026-12-13; the Wallet's bell sheet
 * before, K iOS a0271930): newest first, each row tagged with its source, Clear All at the top right
 * (asks first). A row swipes left to a red Delete, and a mouse right-clicks it for the same Delete
 * (K-Desktop 0642315). Everything is marked seen while it shows. A tapped row opens its subject: a
 * receipt the history of the address it reached (iOS 95e2cba), a .kachat row the name.
 *   openWallet(address|null), openName(name)
 */
export async function showBellPage({ openWallet, openName }) {
  // the dock's header (loaded with the popup already; here so bell.js loads in node tests on its own)
  const { tabTopHtml, bindTabTop } = await import("./dock.js");
  // the rows last drawn: Clear All takes only these (K-Desktop caf31b5)
  let drawnIds = [];
  render(`
    ${tabTopHtml("Notifications", { rightHtml: '<button class="bar-text" id="bell-clear">Clear All</button>' })}
    <section class="screen bell-page"><div data-bell></div></section>`, BELL_SCREEN);
  const host = app.querySelector("[data-bell]");
  const rowHtml = (e) => `
    <div class="swipe-wrap bell-swipe" data-bell-swipe="${esc(e.id)}">
      <button class="swipe-hide bell-delete" tabindex="-1" aria-label="Delete">${TRASH}<span>Delete</span></button>
      <div class="swipe-card">
        <button class="bell-row" data-entry="${esc(e.id)}">
          <span class="bell-row-icon accent">${e.source === "kachat" ? SYMBOLS.at : String(e.id).startsWith("slow-send-") ? WAITING : RECEIVED}</span>
          <span class="bell-row-text">
            <span class="strong small">${esc(e.title)}</span>
            ${e.body ? `<span class="muted tiny bell-row-body">${esc(e.body)}</span>` : ""}
            <span class="muted tiny">${e.source === "kachat" ? ".kachat" : "Wallet"} · ${esc(relative(e.timestamp))}</span>
          </span>
        </button>
      </div>
    </div>`;
  const bodyHtml = () => (entries.length
    ? `<div class="bell-list">${entries.map(rowHtml).join("")}</div>`
    : `<div class="bell-empty">
        <span class="muted">${BELL}</span>
        <div class="strong">No notifications yet</div>
        <p class="muted small">Kaspa arriving in your wallets and news about your .kachat names show up here.</p>
      </div>`);
  const paint = () => {
    if (!host.isConnected) { off(); return; }
    // seen while it shows: the tab's dot goes (marking says it changed, and this paints once more)
    if (unreadCount() > 0) markAllSeen();
    host.innerHTML = bodyHtml();
    drawnIds = entries.map((e) => e.id);
    const clear = app.querySelector("#bell-clear");
    if (clear) clear.disabled = !entries.length;
    for (const wrap of host.querySelectorAll("[data-bell-swipe]")) {
      const id = wrap.dataset.bellSwipe;
      const swipe = bindSwipeToHide(wrap, { onHide: () => removeEntry(id) });
      const row = wrap.querySelector("[data-entry]");
      row.onclick = () => {
        // the click that ended a swipe, or closed an open row, opens nothing
        if (swipe.wasSwiped()) return;
        const entry = entries.find((e) => e.id === id);
        if (!entry) return;
        if (entry.source === "kachat" && entry.targetId) openName(entry.targetId);
        // a receipt opens the history of the address it reached; rows saved before that, the Wallet
        else if (entry.source === "wallet") openWallet(entry.targetId || null);
      };
      // A right-click: Delete, what a finger's left swipe shows (K-Desktop 0642315). A mouse has no
      // swipe; a long press on a touch screen is left to the swipe.
      wrap.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (event.pointerType === "touch" || event.pointerType === "pen") return;
        const entry = entries.find((e) => e.id === id);
        if (!entry) return;
        askInPanel({
          title: entry.title,
          choices: [{ title: "Delete", hint: "Removes it from this list on this device.", icon: TRASH, tint: "danger", action: () => removeEntry(id) }],
        });
      });
    }
  };
  bindTabTop();
  app.querySelector("#bell-clear").onclick = (event) => {
    if (event.currentTarget.disabled || !entries.length) return;
    confirmClearAll(() => clearShown(drawnIds));
  };
  // one listener for the page: a visit drops the last visit's (audit 2026-12-13 L3)
  pageListenerOff?.();
  const off = onBellChange(() => { if (app.dataset.screen === BELL_SCREEN) paint(); else { off(); if (pageListenerOff === off) pageListenerOff = null; } });
  pageListenerOff = off;
  paint();
}
let pageListenerOff = null;
/** The Notifications tab's screen name (dock.js files it under that tab). */
export const BELL_SCREEN = "notifications";

// --- Received Kaspa (iOS AddressActivityNotifier) -------------------------------------------

let receiptsRunning = false;
let receiptsAt = 0;

const formatKas = (sompi) => {
  const whole = sompi / 100_000_000n;
  const frac = (sompi % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
};
const shortAddress = (a) => (a.length > 20 ? `${a.slice(0, 14)}...${a.slice(-6)}` : a);

/** One transaction as the REST API sends it, inputs with their previous-outpoint address, or null. */
async function fetchTransaction(txid) {
  const base = wallet.restApiUrl().replace(/\/+$/, "");
  try {
    const response = await fetch(`${base}/transactions/${encodeURIComponent(txid)}?resolve_previous_outpoints=light`, {
      headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const tx = await response.json();
    return tx && Array.isArray(tx.outputs) ? tx : null;
  } catch {
    return null;
  }
}

/** `(txid, index)` -> that output's address, each transaction read once. */
function outputAddressLookup() {
  const cache = new Map();
  return async (txid, index) => {
    if (!cache.has(txid)) cache.set(txid, fetchTransaction(txid));
    const tx = await cache.get(txid);
    const output = (tx?.outputs || []).find((o, i) => Number(o?.index ?? i) === index);
    return output?.script_public_key_address || null;
  };
}

/** The transactions behind the coins `address` holds now, as the node says, newest first (not block
 *  rewards). */
async function coinTransactionIds(address) {
  const coins = await wallet.namesNodeMethods().getUtxosWithCovenants([address], { includeJustSpent: true });
  return [...new Set(coins.filter((c) => !c.isCoinbase)
    .sort((a, b) => (a.blockDaaScore === b.blockDaaScore ? 0 : a.blockDaaScore > b.blockDaaScore ? -1 : 1))
    .map((c) => String(c.outpoint?.transactionId || "").toLowerCase()).filter(Boolean))];
}

/** How far this computer's clock runs ahead of the network's, ms (0 when it doesn't, or can't be
 *  told). Block times are the network's and the last look's time is this computer's: with a fast
 *  clock a payment that just came would read as older than the last look and never be filed. */
async function clockAheadMs() {
  try {
    const point = await wallet.namesNodeMethods().currentDagPoint();
    return clockAhead(Date.now(), Number(point.pastMedianTime));
  } catch {
    return 0;
  }
}

/** What a transaction's outputs pay `address`, sompi; null when it can't be real (past u64). */
const sompiTo = (tx, address) => checkedSompiSum((tx.outputs || [])
  .filter((o) => String(o.script_public_key_address || "").toLowerCase() === address)
  .map((o) => o.amount ?? 0));

/**
 * Checks the wallet's own addresses for Kaspa that arrived since the last look and records a row
 * per paying transaction. `addresses`: `[{ address, label, chatting?, quiet? }]` - every address of
 * this account (the chatting address and all spending addresses); all of them count as "yours" for
 * the self-send check. `chatting`: plain transfers only. `quiet`: looked at, its transactions
 * marked handled, but kept out of the bell. `account`: their chatting address (the feed they belong to). Never throws.
 *
 * An address whose notifications are off (its own switch, or `quiet` on every list it is on) files
 * nothing (K iOS 46bde0ad listsInBell); its transactions are still marked handled. A look reads the
 * address's 3 newest transactions (CATCH_UP_TX_COUNT, K 01f71184 audit B6; up to 10 when all 3 are
 * new, K iOS f5def5c8), and a transaction whose
 * sum to this address can't be real (past u64, K 01f71184 R6) is skipped.
 */
export async function checkReceipts(addresses, { force = false, account = null } = {}) {
  if (!scope || receiptsRunning || !addresses?.length) return;
  // `account`: the chatting address these addresses belong to - never another account's baseline
  if (account && scopeFor(account) !== scope) return;
  if (!force && Date.now() - receiptsAt < RECEIPT_INTERVAL_MS) return;
  receiptsRunning = true;
  receiptsAt = Date.now();
  const myScope = scope;
  const switched = () => scope !== myScope;
  try {
    const list = [...new Set(addresses.map((a) => String(a.address).toLowerCase()).filter(Boolean))];
    const chattingSet = new Set();
    const alertsOn = new Set();
    for (const a of addresses) {
      const key = String(a.address).toLowerCase();
      if (a.chatting) chattingSet.add(key);
      // an address listed quiet once and plainly again stays listed
      if (!a.quiet) alertsOn.add(key);
    }
    const own = new Set(list);
    // addresses whose notifications are off (Manage Addresses' ⋮): out of the bell
    const muted = mutedSet(account);
    let now;
    try { now = await wallet.balancesFor(list); } catch { return; }
    if (switched()) return;
    const baseline = read(baselineKey(), {});
    const handled = new Set(read(handledKey(), []).map((id) => String(id).toLowerCase()));
    // what this wallet sent meanwhile (noteOwnTransaction), before anything is called a receipt
    const syncHandled = () => { for (const id of read(handledKey(), [])) handled.add(String(id).toLowerCase()); };
    const outputAddress = outputAddressLookup();
    const isOwn = (tx) => spendsOwnFunds(tx, own, { outputAddress });
    // a receipt filed before (its row kept, or deleted): what it paid still explains a rise - a
    // balance that read low once and is back
    const filedBefore = (txId, address) => {
      const rowId = `wallet-${txId}-${address.slice(-12)}`;
      return removedIds.has(rowId) || entries.some((e) => e.id === rowId);
    };
    const next = { ...baseline };
    const stamp = Date.now();
    let ahead = null; // asked once, and only when something came
    for (const address of list) {
      const balance = BigInt(now[address] ?? 0n);
      const before = baseline[address];
      next[address] = { sompi: balance.toString(), at: stamp };
      // first look at this address: only record where it stands
      if (!before) continue;
      const prev = BigInt(before.sompi || "0");
      const chatting = chattingSet.has(address);
      // A drop is looked at too, but for the chatting address (every message moves it): a receive
      // followed by sends that took more than it brought left the balance lower, and was never filed
      // (K iOS f5def5c8, from K Android's audit). Only what came since the last look counts.
      if (balance === prev || (balance < prev && chatting)) continue;
      const delta = balance > prev ? balance - prev : 0n;
      const listed = listsInBell({ switchOn: !muted.has(address), alertsOff: !alertsOn.has(address) });
      const fileReceived = (txId, sompi, blockTime) => {
        if (!listed) return;
        record({
          id: `wallet-${txId}-${address.slice(-12)}`, source: "wallet",
          // "Received 50 KAS on kaspa:qq…": the address it landed on, nothing under it (K iOS 63daa3ed;
          // a "Chatting address" label read like where it came from)
          title: `Received ${formatKas(sompi)} ${KAS_UNIT} on ${shortAddress(address)}`,
          body: "",
          timestamp: blockTime || stamp,
          // the address it reached: the row opens its history (iOS 95e2cba)
          targetId: address,
        });
      };
      // only what paid this address since the last look (block times are in ms)
      ahead ??= await clockAheadMs();
      const since = Number(before.at || 0) - 120_000 - ahead;
      // own or not, as the bell acts on it: an answer not known yet waits for a later look while the
      // transaction is new (audit 2026-12-05 C5); its age by the network's clock, else since the
      // starting point (kept while it waits)
      const verdict = (answer, tx) => {
        const at = txBlockTimeMs(tx);
        return ownVerdict(answer, at > 0 ? Date.now() - ahead - at : Date.now() - Number(before.at || 0));
      };
      let txs = await wallet.recentTransactions(address, CATCH_UP_TX_COUNT);
      if (switched()) return;
      // Three all newer than the last look may not be all that's new: a receive followed by three
      // sends whose change came back here was never seen, and the change "explained" the rise (K iOS
      // f5def5c8, from K Android's audit). Another address looks deeper, up to ten.
      if (!chatting && txs?.length >= CATCH_UP_TX_COUNT && txs.every((tx) => (Number(tx.block_time) || Infinity) >= since)) {
        const deeper = await wallet.recentTransactions(address, CATCH_UP_DEEPER_COUNT);
        if (switched()) return;
        if (deeper?.length > txs.length) txs = deeper;
      }
      syncHandled();
      // what someone else's payments explain of the rise (audit 2026-12-05 C3): your own change, a
      // move between your addresses or a transaction noted as yours never does
      let explained = 0n;
      let undecided = false;
      for (const tx of txs || []) {
        const txId = String(tx.transaction_id || "").toLowerCase();
        const toAddress = sompiTo(tx, address);
        if (!txId || toAddress == null || toAddress <= 0n) continue;
        if (handled.has(txId)) { if (filedBefore(txId, address)) explained += toAddress; continue; }
        if (Number(tx.block_time || 0) < since) continue;
        // the chatting address: a chat payment or a handshake (a payload) is the chat's news
        if (chatting && String(tx.payload || "") !== "") { handled.add(txId); continue; }
        const selfSend = verdict(await isOwn(tx), tx);
        if (switched()) return;
        // inputs not placed yet: not handled, not filed (audit 2026-12-05 C5)
        if (selfSend === null) { undecided = true; continue; }
        handled.add(txId);
        if (selfSend) continue;
        explained += toAddress;
        fileReceived(txId, toAddress, txBlockTimeMs(tx));
      }
      // one not known yet: the starting point stays, so the next look sees the same rise and decides
      if (undecided) { next[address] = before; continue; }
      // The rise isn't (all) in the recent transactions (the read failed, deep history, an indexer
      // behind, own change among the newest): the coins themselves say what came (K iOS 46bde0ad
      // announceUnattributedCoins). Not for the chatting address, whose balance moves with every chat
      // payment.
      if (explained >= delta || chatting) continue;
      let coinTxIds;
      try { coinTxIds = await coinTransactionIds(address); } catch {
        // its coins couldn't be read: nothing is guessed, the next look compares with the same balance
        next[address] = before;
        continue;
      }
      if (switched()) return;
      if (!listed) { for (const txId of coinTxIds.slice(0, 50)) handled.add(txId); continue; }
      const found = await unattributedCoinReceipts({
        coinTxIds, handled, floor: since, fetchTx: fetchTransaction, isOwn: async (tx) => verdict(await isOwn(tx), tx),
        readTo: (tx) => sompiTo(tx, address), switched,
      });
      if (found.abandoned) return;
      if (found.nothingNew) continue; // back to coins already seen
      syncHandled();
      for (const receipt of found.receipts) if (!handled.has(receipt.txid)) fileReceived(receipt.txid, receipt.amount, receipt.blockTime);
      for (const txId of found.handledNow) handled.add(txId);
      // a coin not known to be yours or not yet (audit 2026-12-05 C5): the next look decides the rest
      if (found.undecided.length) { next[address] = before; continue; }
      // what neither the history nor the coins read explain (audit 2026-12-05 C3); never for an
      // address just handed out, whose coins from before it was handed out aren't news (C1)
      const left = delta - explained - found.filed;
      if (found.unread.length && left > 0n && !before.fresh) {
        record({
          // the same coins, the same row: never filed twice
          id: `wallet-bal-${address.slice(-12)}-${stableNotificationHash([...found.unread].sort().join(","))}`, source: "wallet",
          title: `Balance increased by ${formatKas(left)} ${KAS_UNIT} on ${shortAddress(address)}`,
          body: "",
          timestamp: stamp,
          targetId: address,
        });
      }
    }
    // a starting point written meanwhile for an address this look started without (noteFreshAddress,
    // audit 2026-12-05 C1) is kept
    const latest = read(baselineKey(), {});
    if (latest && typeof latest === "object" && !Array.isArray(latest)) {
      for (const [address, value] of Object.entries(latest)) if (!baseline[address] && value) next[address] = value;
    }
    write(baselineKey(), next);
    syncHandled();
    write(handledKey(), [...handled].slice(-MAX_HANDLED));
  } catch (error) {
    logWarn("[KaPay] bell receipts:", error);
  } finally {
    receiptsRunning = false;
  }
}
