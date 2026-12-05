// Cold Storage - a 1:1 port of the iOS tab (Views/ColdStorage/ColdStorageView.swift and
// Services/ColdStorageManager.swift), on Manage Addresses' cards since K iOS b49a021d (K-Desktop
// 9024bfe, its audit fixes 0222137):
//
//   ColdStorageListView          the tab root: each watch-only KasSigner account on a card (a lock
//                                and its name, the red trash, its balance and worth, Copy kpub,
//                                kpub QR, Rename in place, Alerts On / Off, Tap to View Addresses),
//                                Paste kpub / Scan, Enter kpub, Name This Account, the kpub QR page
//   ColdStorageDetailView        one account, laid out as Manage Addresses: the Total Balance card,
//                                an address card each (Copy, Send, Receive, Rename in place), Discover
//                                Addresses and Address Visibility at the top right, the floating +
//                                (Regular or Quantum-Protected). The account's own actions are on
//                                its list card only.
//   ColdStorageAddressVisibilityView   the checklist, 50 a page, endless
//   ColdStorageAddressTransactionHistoryView   one address: the full address on its balance card,
//                                History | UTXOs | Usernames, the Transaction sheet (Add to
//                                Portfolio), Compound UTXOs, Rename UTXO; no Send / Receive bar
// The KasSigner send flow is in cold-send.js.
//
// A cold account is a kpub (account m/44'/111111'/0'): the receive chain (kpub -> 0 -> i) is
// derived here, change goes back to the sending address, and signing happens on the device over a
// QR exchange. Since K iOS 961fc05a (K-Desktop 9c30208) an account also watches KasSigner v1.1's
// quantum-resistant (KCC-3) addresses, each scanned or pasted from the unit (it never exports their
// 22' kpub): they list after the derived ones, a send from one spends every coin and puts its change
// on another unused quantum address of the account, and the request is KSPT 0x06. Accounts are kept
// per wallet account, like iOS keeps them per wallet. An account's Alerts On / Off is whether the
// bell notes the Kaspa it receives (coldWatchAddresses, K iOS notifyOnReceive).

import { netKey } from "./net.js";
import { ownsAnyName } from "./names.js";
import "./cold.css";
import QRCode from "qrcode";
import * as wallet from "./wallet.js";
import * as vault from "./vault.js";
import * as dock from "./dock.js";
import { getLocal, setLocal, removeLocal } from "./browser.js";
import {
  app, esc, render, $, toast, copyText, copySecret, ICONS, navHeader, showQr, showSheet, showAlert, groupedKas8, RECEIVE_NOTES, balanceCardHtml, pageCycleHtml,
} from "./ui.js";
import { scanQr } from "./camera.js";
import { addressNamesTab, showLiveNameDetail } from "./kachat-live.js";
import { addressDomainsTab } from "./address-domains.js";
import { kachatRegistry } from "./kachat-names.js";
import { showAddToPortfolio } from "./portfolio.js";
import { showColdSend } from "./cold-send.js";
import {
  unreadableBalanceHtml, addressOptionsButtonHtml, showAddressActions, showMenuPanel, showPublicKey, fiatTextFor, quantumShieldHtml,
  managedAddressCardHtml, quantumTagHtml, showFirstHistory, historyAfterRead,
} from "./manage.js";
import { SF, txDate, feeText, portfolioKas, middle, shortAddress, fieldSheet, xOnlyKeyFromAddress } from "./cold-common.js";
// Rename in place and swipe left to hide, as Manage Addresses has both (K iOS b49a021d)
import { startInlineRename, inlineRenameActive } from "./inline-rename.js";
import { bindSwipeToHide } from "./swipe-hide.js";
import { knownSpentQuantum, coldQuantumSpentState } from "./cold-quantum-state.js";
import { coldUsedRecheck, coldActivityReloader } from "./cold-reload.js";
import { noteFreshAddress } from "./bell.js";
import { isScriptHashAddress, isValidKaspaAddress } from "../shared/ui/kspt.js";
import {
  COLD_QUANTUM_INDEX_BASE, isColdQuantumIndex, normalizeQuantumRecords, quantumDefaultLabel, quantumAddressInput,
  parseUnitNumber, quantumIndexOf, afterQuantumRemoval, ownChangeHistoryAmount, QUANTUM_CHAIN_RECEIVE, QUANTUM_CHAIN_CHANGE,
} from "../shared/ui/cold-quantum.js";

// play.circle, on the empty screen's What is KasSigner?
const PLAY_CIRCLE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="m10 8.2 6 3.8-6 3.8Z" fill="currentColor"/></svg>';

const INVALID_KPUB = "That doesn't look like a valid Kaspa extended public key (kpub).";

// --- storage: kachat.cold.<wallet account id> -> [{ id, label, kpub, maxAddressIndex,
//     importedAt, labels: { index: label }, hidden: [index], quantumAddresses }] ---------------

let store = { key: null, accounts: [], epoch: 0 };
// Bumped when the window leaves the wallet account it showed (popup.js leaveAccount): a list read for
// that account is never painted for the next one (audit 2026-12-05 C10).
let walletEpoch = 0;

/** popup.js, on lock, log out, delete or a switch: the last list read is the account left's. */
export function leaveColdWalletAccount() {
  walletEpoch += 1;
  store = { key: null, accounts: [], epoch: walletEpoch };
}

async function storageKey() {
  const view = await vault.readAccounts();
  return netKey(`kachat.cold.${view.activeAccountId || view.accounts?.[0]?.id || "default"}`);
}

function normalize(raw) {
  if (!raw || typeof raw.kpub !== "string" || !raw.kpub) return null;
  return {
    id: String(raw.id || crypto.randomUUID()),
    label: String(raw.label || "Cold Storage"),
    kpub: raw.kpub.trim(),
    maxAddressIndex: Math.max(0, Number.parseInt(raw.maxAddressIndex, 10) || 0),
    importedAt: Number(raw.importedAt) || Date.now(),
    labels: raw.labels && typeof raw.labels === "object" ? { ...raw.labels } : {},
    hidden: Array.isArray(raw.hidden) ? [...new Set(raw.hidden.map(Number).filter(Number.isInteger))] : [],
    // the bell notes Kaspa this account receives (K iOS ColdStorageAccount.notifyOnReceive): on
    // unless turned off
    notifyOnReceive: raw.notifyOnReceive !== false,
    // KasSigner's quantum-resistant (KCC-3, m/22') addresses watched here, in the order added, each
    // { address, unitIndex, chain, addedAt } (K iOS 961fc05a ColdStorageAccount.quantumAddresses).
    // They sit at COLD_QUANTUM_INDEX_BASE + position in the account's labels and hidden.
    quantumAddresses: normalizeQuantumRecords(raw.quantumAddresses),
  };
}

// The account screen's top right and floating + (Manage Addresses' arrow.clockwise, checklist and
// plus, K iOS b49a021d)
const DISCOVER_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>';
const VISIBILITY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 6 1.6 1.6L8 4.8M3.5 12l1.6 1.6L8 10.8M3.5 18l1.6 1.6L8 16.8M11 6.2h9.5M11 12.2h9.5M11 18.2h9.5"/></svg>';
const PLUS_ICON = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
// eye.slash.fill: the swipe's Hide
const EYE_SLASH_FILL = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';

/** Reads the stored list with the key it was read under. The key comes back with the list, never
 *  from `store` afterwards: the bell's background read (coldWatchAddresses) replaces `store`
 *  meanwhile (K-Desktop 0222137: a background read never replaces the live accounts). */
async function readStore() {
  const epoch = walletEpoch;
  const key = await storageKey();
  const raw = await getLocal(key);
  const accounts = Array.isArray(raw) ? raw.map(normalize).filter(Boolean) : [];
  // tagged with the wallet account it was read for (audit 2026-12-05 C10)
  if (epoch === walletEpoch) store = { key, accounts, epoch };
  return { key, accounts };
}

async function loadAccounts() {
  return (await readStore()).accounts;
}

/** How many accounts are watched, for the Wallet tab's Cold Storage square (K iOS a512e744). */
export async function coldAccountCount() { return (await loadAccounts()).length; }

/** Every watched KasSigner address (0...maxAddressIndex of each account), for the .kachat names
 *  that may sit on them: `[{ account: label, index, address }]` (iOS kasSignerAddresses). */
export async function coldWatchAddresses() {
  const out = [];
  for (const account of await loadAccounts()) {
    // an account with Receive Notifications off isn't watched, and only the addresses an account
    // shows are (K iOS: hidden ones aren't)
    if (account.notifyOnReceive === false) continue;
    out.push(...await accountWatchAddresses(account));
  }
  return out;
}

/** The addresses of the accounts with Alerts Off, flagged quiet: `[{ account, index, address,
 *  quiet: true }]`. A receive on them stays out of the bell, but is looked at and marked handled, so
 *  switching Alerts back on files nothing late (K iOS 46bde0ad, owner 2026-12-01). */
export async function coldQuietWatchAddresses() {
  const out = [];
  for (const account of await loadAccounts()) {
    if (account.notifyOnReceive !== false) continue;
    for (const entry of await accountWatchAddresses(account)) out.push({ ...entry, quiet: true });
  }
  return out;
}

/** One account's shown addresses (hidden ones aren't watched): derived, then the quantum ones. */
async function accountWatchAddresses(account) {
  const out = [];
  const hidden = new Set(account.hidden);
  try {
    const addresses = await wallet.kpubAddresses(account.kpub, 0, account.maxAddressIndex + 1);
    addresses.forEach((address, index) => { if (!hidden.has(index)) out.push({ account: account.label, index, address }); });
  } catch { /* an unreadable kpub holds nothing we can show */ }
  // the quantum addresses added by scan, after the derived ones (K iOS 961fc05a)
  account.quantumAddresses.forEach((q, position) => {
    const index = COLD_QUANTUM_INDEX_BASE + position;
    if (!hidden.has(index)) out.push({ account: account.label, index, address: q.address });
  });
  return out;
}

/** Writes the list back under the key it was read from (`key`, from readStore), never one worked
 *  out again: an account switched in another window meanwhile would otherwise get this account's
 *  watch list (audit 2026-11-13). */
async function saveAccounts(accounts, key) {
  if (!key) throw new Error("Cold Storage list written without the account it was read for.");
  // `store` is left to the next read (every action's refresh reads again): a write ending after a
  // wallet account switch is never painted for the next account (audit 2026-12-05 C10)
  await setLocal(key, accounts);
}

// One write at a time, each reading the list again right before it writes (K-Desktop 0222137:
// every action looks its account up again right before it writes). Two that overlapped - a rename
// ending while Discover saves - would otherwise each write back a list without the other's change.
let writing = Promise.resolve();

/** Reads fresh, lets `change(accounts)` edit the list in place, writes it back - unless `change`
 *  answers false. Resolves to what `change` answered. */
function changeAccounts(change) {
  const run = writing.then(async () => {
    const { key, accounts } = await readStore();
    const answer = await change(accounts);
    if (answer !== false) await saveAccounts(accounts, key);
    return answer;
  });
  writing = run.catch(() => {});
  return run;
}

async function getAccount(id) {
  return (await loadAccounts()).find((a) => a.id === id) || null;
}

/** Reads fresh, changes one account, writes back. Returns the changed account (or null). */
async function updateAccount(id, change) {
  let changed = null;
  await changeAccounts((accounts) => {
    const account = accounts.find((a) => a.id === id);
    if (!account) return false;
    change(account);
    changed = account;
    return true;
  });
  return changed;
}

/** iOS importAccount: a kpub already watched only takes the new name. */
function importAccount(kpub, label) {
  return changeAccounts((accounts) => {
    const name = label.trim() || `Cold Storage ${accounts.length + 1}`;
    const existing = accounts.find((a) => a.kpub === kpub);
    if (existing) existing.label = name;
    else accounts.push(normalize({ id: crypto.randomUUID(), label: name, kpub, maxAddressIndex: 0, importedAt: Date.now() }));
    return true;
  });
}

/** The account card's trash (K iOS b49a021d, K-Desktop 9024bfe), once confirmed: off K's watch list,
 *  with its coin labels, unless another list still watches that KasSigner key (KaPay iOS 5848fb0). */
async function removeColdAccount(accountId) {
  let removed = [];
  let kept = [];
  await changeAccounts((accounts) => {
    removed = accounts.filter((a) => a.id === accountId);
    if (!removed.length) return false;
    kept = accounts.filter((a) => a.id !== accountId);
    accounts.splice(0, accounts.length, ...kept);
    return true;
  });
  if (!removed.length) return;
  accountTotals.delete(accountId);
  await wallet.coldUtxoLabelKeys(removed).then((keys) => keys.length && removeLocal(keys)).catch(() => {});
  // a quantum address's coin labels go with the last account watching it (K iOS 961fc05a)
  const still = new Set(kept.flatMap((a) => a.quantumAddresses.map((q) => q.address)));
  const orphaned = removed.flatMap((a) => a.quantumAddresses.map((q) => q.address)).filter((q) => !still.has(q));
  if (orphaned.length) await removeLocal(wallet.utxoLabelKeysFor(orphaned)).catch(() => {});
}

function labelOf(account, index) {
  const label = String(account.labels?.[index] ?? "").trim();
  return label || null;
}

/** iOS displayLabel: your label, else "Address #<index>" (a quantum address: its chain and number
 *  on the unit, "Quantum Address #3" or "Quantum Change Address #0"). */
function displayLabel(entry) {
  return entry.label || entry.defaultLabel || `Address #${entry.index}`;
}

/** The name a quantum address of `account` shows. */
function quantumLabelIn(account, address) {
  const position = (account?.quantumAddresses || []).findIndex((q) => q.address === String(address || "").toLowerCase());
  if (position < 0) return "Quantum Address";
  const record = account.quantumAddresses[position];
  return labelOf(account, COLD_QUANTUM_INDEX_BASE + position) || quantumDefaultLabel(record.chain, record.unitIndex);
}

/** The index a quantum row files its label and hidden flag under now: an earlier quantum address may
 *  have stopped being watched since the row was drawn (K-Desktop currentIndexOf). */
function currentIndexOf(account, entry) {
  return isColdQuantumIndex(entry.index) ? quantumIndexOf(account.quantumAddresses, entry.address) : entry.index;
}

// --- per-address knowledge shared by the account screen and the checklist -------------------

const balanceCache = new Map(); // address -> sompi, last known
const domainOwners = new Map(); // address -> holds a .kachat name
const usedState = new Map();    // address -> true | false | "unknown" (probe failed)

/** iOS getAddressList: 0...maxAddressIndex with live balances (batched), labels and hidden. A
 *  balance that can't be read and was never read is null - unknown, never 0 (KaPay iOS 0799cec). */
async function addressList(account) {
  const derived = await wallet.kpubAddresses(account.kpub, 0, account.maxAddressIndex + 1);
  // the quantum addresses added by scan, after the derived ones, at base + their place (K iOS
  // 961fc05a getAddressList)
  const quantum = account.quantumAddresses.map((q) => q.address);
  const addresses = [...derived, ...quantum];
  let balances = null;
  try { balances = await wallet.balancesFor(addresses); } catch { balances = null; }
  // a failed read isn't an empty address: the last figures known, kept across windows (KaPay iOS 2da5f4b)
  if (!balances) await restoreKnownBalances();
  const hidden = new Set(account.hidden);
  const list = addresses.map((address, at) => {
    const quantumAt = at - derived.length;
    const index = quantumAt >= 0 ? COLD_QUANTUM_INDEX_BASE + quantumAt : at;
    const balanceSompi = balances ? (balances[address] ?? 0n) : (balanceCache.get(address) ?? null);
    if (balances) balanceCache.set(address, balanceSompi);
    const entry = { index, address, balanceSompi, label: labelOf(account, index), hidden: hidden.has(index) };
    if (quantumAt >= 0) {
      const record = account.quantumAddresses[quantumAt];
      entry.quantum = true;
      entry.defaultLabel = quantumDefaultLabel(record.chain, record.unitIndex);
    }
    return entry;
  });
  if (balances) keepKnownBalances(addresses);
  return list;
}

async function knownBalancesKey() {
  const view = await vault.readAccounts();
  return netKey(`kachat.coldBalances.${view.activeAccountId || view.accounts?.[0]?.id || "default"}`);
}
async function restoreKnownBalances() {
  try {
    for (const [address, sompi] of Object.entries((await getLocal(await knownBalancesKey())) || {})) {
      if (!balanceCache.has(address)) balanceCache.set(address, BigInt(sompi));
    }
  } catch { /* nothing saved: unknown stays unknown */ }
}
async function keepKnownBalances(addresses) {
  try {
    const key = await knownBalancesKey();
    const known = (await getLocal(key)) || {};
    for (const address of addresses) known[address] = String(balanceCache.get(address) ?? 0n);
    await setLocal(key, known);
  } catch { /* the next read saves it */ }
}

// Discovery asks for a .kachat name (K iOS 518fdc8c: .kachat is the only name service).
async function ownsAnyNameAt(address) {
  if (domainOwners.get(address)) return true;
  const owns = await ownsAnyName(address).catch(() => false);
  if (owns) domainOwners.set(address, true);
  return owns;
}

/** Has it ever been used? true / false, or null when the probe failed (iOS spendingAddressUsedState). */
async function probeUsed(address) {
  const known = await wallet.knownUsedState(address);
  if (known != null) return known;
  return wallet.addressUsed(address);
}

/** Hiding re-checks the live balance and fails closed (iOS setAddressHidden). A quantum address
 *  files under its index as the account has it when the write lands (K-Desktop currentIndexOf):
 *  one before it may have stopped being watched during the balance read. */
async function setHidden(account, index, hidden) {
  const quantumAddress = isColdQuantumIndex(index) ? account.quantumAddresses[index - COLD_QUANTUM_INDEX_BASE]?.address : null;
  if (hidden) {
    try {
      const [address] = isColdQuantumIndex(index) ? [quantumAddress] : await wallet.kpubAddresses(account.kpub, index, index + 1);
      if (!address) return false;
      const live = (await wallet.balancesFor([address]))[address] ?? 0n;
      if (live > 0n) return false;
    } catch {
      return false;
    }
  }
  const changed = await updateAccount(account.id, (a) => {
    const at = quantumAddress ? quantumIndexOf(a.quantumAddresses, quantumAddress) : index;
    if (at == null) return;
    const set = new Set(a.hidden);
    if (hidden) set.add(at); else set.delete(at);
    a.hidden = [...set];
  });
  return Boolean(changed);
}

/**
 * An address holding Kaspa is never out of sight (K-Desktop 0222137, audit 2026-11-27): hiding is a
 * display preference, never a way to lose sight of real funds, and Kaspa may land on an address
 * after it was hidden. The hidden ones of `entries` (`{ index, address, balanceSompi }`, as read)
 * whose balance is above zero are shown again for good, each under its index now. An unread
 * balance never counts. True when anything changed.
 */
async function unhideFundedAddresses(accountId, entries) {
  const funded = entries.filter((e) => e.balanceSompi != null && e.balanceSompi > 0n);
  if (!funded.length) return false;
  let changed = false;
  await changeAccounts((accounts) => {
    const a = accounts.find((x) => x.id === accountId);
    if (!a || !a.hidden.length) return false;
    const indexes = new Set(funded.map((e) => currentIndexOf(a, e)).filter((i) => i != null));
    const hidden = a.hidden.filter((i) => !indexes.has(i));
    if (hidden.length === a.hidden.length) return false;
    a.hidden = hidden;
    changed = true;
    return true;
  });
  return changed;
}

/** iOS revealAddress: extends the chain to `index`, keeping the indexes in between hidden. */
async function revealAddress(account, index) {
  await updateAccount(account.id, (a) => {
    const set = new Set(a.hidden);
    if (index > a.maxAddressIndex) {
      for (let i = a.maxAddressIndex + 1; i < index; i += 1) set.add(i);
      a.maxAddressIndex = index;
    }
    set.delete(index);
    a.hidden = [...set];
  });
}

/**
 * iOS lowestUnusedAddress ("Generate More Addresses"): the lowest HIDDEN index with no balance
 * that a probe confirms was never used is shown again; otherwise the chain grows by one.
 */
async function generateAddress(accountId) {
  const account = await getAccount(accountId);
  if (!account) throw new Error("This account is no longer in Cold Storage.");
  const entries = await addressList(account);
  let pick = null;
  for (const entry of entries) {
    // funded, or unread (it may be): not a fresh one; a quantum address isn't the kpub's to hand out
    if (entry.quantum || !entry.hidden || entry.balanceSompi !== 0n) continue;
    if ((await probeUsed(entry.address)) === false) { pick = entry.index; break; }
  }
  await updateAccount(accountId, (a) => {
    if (pick == null) { a.maxAddressIndex += 1; pick = a.maxAddressIndex; }
    a.hidden = a.hidden.filter((i) => i !== pick);
  });
  return pick;
}

const DISCOVER_UNREAD = "K couldn't read the balances just now. Nothing was changed. Try again.";

/**
 * iOS discoverAddresses: the first thousand addresses whatever the gaps. POST /addresses/active
 * says which were ever touched; only those are asked for balances, and the unfunded ones under
 * #200 for a .kachat name. A match holds a balance or a username. Without /addresses/active it falls
 * back to the batched sweep (100 a batch, names under #200, past #1000 it stops after 60 misses).
 * Returns how many matched; throws, leaving the account as it was, when the balances can't be read.
 */
async function discoverAddresses(accountId, onProgress) {
  const DEPTH = 1000;
  const MAX_INDEX = 5000;
  const BATCH = 100;
  const NAME_DEPTH = 200;
  const GAP = 60;
  const account = await getAccount(accountId);
  if (!account) return 0;
  let lastMatch = -1;
  let matchCount = 0;
  const matched = new Set();
  const window = await wallet.kpubAddresses(account.kpub, 0, DEPTH);
  onProgress({ checkingIndex: 0, foundCount: 0 });

  let activity = null;
  try { activity = await wallet.addressesActive(window); } catch { activity = null; }
  if (activity) {
    const touched = window.map((address, index) => ({ address, index })).filter((t) => activity[t.address]);
    const funded = new Set();
    if (touched.length) {
      let balances;
      // a balance we cannot read is not an empty one: no "nothing found", and the account is left as
      // it is this run (audit 2026-12-05 C6)
      try { balances = await wallet.balancesFor(touched.map((t) => t.address)); } catch { throw new Error(DISCOVER_UNREAD); }
      for (const [address, sompi] of Object.entries(balances)) {
        balanceCache.set(address, sompi);
        if (sompi > 0n) funded.add(address);
      }
    }
    onProgress({ checkingIndex: touched.length ? touched[touched.length - 1].index : 0, foundCount: funded.size });
    const owners = new Set();
    await Promise.all(touched
      .filter((t) => t.index < NAME_DEPTH && !funded.has(t.address))
      .map(async (t) => { if (await ownsAnyNameAt(t.address)) owners.add(t.address); }));
    for (const t of touched) {
      if (funded.has(t.address) || owners.has(t.address)) {
        lastMatch = Math.max(lastMatch, t.index);
        matchCount += 1;
        matched.add(t.index);
      }
    }
  } else {
    let misses = 0;
    let index = 0;
    while (index < MAX_INDEX) {
      if (index >= DEPTH && misses >= GAP) break;
      onProgress({ checkingIndex: index, foundCount: matchCount });
      const upper = Math.min(index + BATCH, MAX_INDEX);
      const derived = upper <= DEPTH ? window.slice(index, upper) : await wallet.kpubAddresses(account.kpub, index, upper);
      if (!derived.length) break;
      let balances;
      // unread is not empty (audit 2026-12-05 C6): the run stops without changing the account
      try { balances = await wallet.balancesFor(derived); } catch { throw new Error(DISCOVER_UNREAD); }
      for (let i = 0; i < derived.length; i += 1) {
        const address = derived[i];
        const at = index + i;
        balanceCache.set(address, balances[address] ?? 0n);
        const matches = (balances[address] ?? 0n) > 0n || (at < NAME_DEPTH && await ownsAnyNameAt(address));
        if (matches) {
          lastMatch = at;
          matchCount += 1;
          matched.add(at);
          misses = 0;
        } else {
          misses += 1;
        }
      }
      index += derived.length;
    }
  }

  // The bound covers the highest match (it only grows); the empty indexes it sweeps in are
  // hidden, and every match is shown again.
  await updateAccount(accountId, (a) => {
    const hidden = new Set(a.hidden);
    if (lastMatch > a.maxAddressIndex) {
      const previous = a.maxAddressIndex;
      a.maxAddressIndex = lastMatch + 1;
      for (let i = previous + 1; i < lastMatch; i += 1) if (!matched.has(i)) hidden.add(i);
    }
    for (const i of matched) hidden.delete(i);
    a.hidden = [...hidden];
  });
  return matchCount;
}

// --- quantum-resistant (KCC-3) addresses (K iOS 961fc05a ColdStorageManager) ------------------

const NOT_QUANTUM = "That isn't a quantum-resistant address. Scan the KCC-3 address KasSigner shows.";

/** A KasSigner KCC-3 address (pay-to-script-hash) of this network, as typed, scanned or pasted. */
async function isQuantumAddressText(address) {
  const engine = await wallet.ksptEngine();
  return isValidKaspaAddress(engine, address) && isScriptHashAddress(engine, address);
}

/** Adds a KCC-3 address to the account (K addQuantumAddress). The text can't say what is behind the
 *  hash, so the unit checks it holds the key when it signs. Returns an error message, or null. */
async function addQuantumAddress(accountId, text, unitIndex, chain) {
  const address = quantumAddressInput(text);
  if (!(await isQuantumAddressText(address))) return NOT_QUANTUM;
  let error = null;
  await changeAccounts((accounts) => {
    const account = accounts.find((a) => a.id === accountId);
    if (!account) error = "This account is no longer in Cold Storage.";
    else if (account.quantumAddresses.some((q) => q.address === address)) error = "That address is already in this account.";
    // one address, one account: watched twice its coins would count in both totals, and a send
    // from one could pick it as the other's change
    const other = !error && accounts.find((a) => a.id !== accountId && a.quantumAddresses.some((q) => q.address === address));
    if (other) error = `That address is already in your Cold Storage account “${other.label}”.`;
    if (error) return false;
    account.quantumAddresses.push({ address, unitIndex, chain: chain === QUANTUM_CHAIN_CHANGE ? QUANTUM_CHAIN_CHANGE : QUANTUM_CHAIN_RECEIVE, addedAt: Date.now() });
    return true;
  });
  return error;
}

/** Stops watching a quantum address (its coins stay on chain). Labels and hidden flags after it
 *  move up a place with their addresses. */
async function removeQuantumAddress(accountId, address) {
  const lowered = String(address || "").toLowerCase();
  let removed = false;
  await updateAccount(accountId, (a) => {
    const position = a.quantumAddresses.findIndex((q) => q.address === lowered);
    if (position < 0) return;
    a.quantumAddresses.splice(position, 1);
    const moved = afterQuantumRemoval({ labels: a.labels, hidden: a.hidden }, position);
    a.labels = moved.labels;
    a.hidden = moved.hidden;
    removed = true;
  });
  // its coin labels go, unless another account still watches it
  if (removed && !(await loadAccounts()).some((a) => a.quantumAddresses.some((q) => q.address === lowered))) {
    await removeLocal(wallet.utxoLabelKeysFor([lowered])).catch(() => {});
  }
}

/**
 * Add Quantum-Resistant Address (K ColdQuantumAddressAddSheet) and Edit Address Number (K
 * ColdQuantumAddressNumberSheet): the address (scan or paste; adding only), which of the unit's
 * KCC-3 chains it is on, and its number there, optional. `onSave({ address, unitIndex, chain })`
 * answers an error message, or null to close.
 */
function quantumSheet({ adding, address = "", unitIndex = null, chain = QUANTUM_CHAIN_RECEIVE, onSave }) {
  document.querySelector(".sheet-backdrop")?.remove();
  const form = { address, number: Number.isInteger(unitIndex) ? String(unitIndex) : "", chain, error: "", saving: false };
  const backdrop = document.createElement("div");
  backdrop.className = "sheet-backdrop";
  const close = () => { backdrop.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (event) => { if (event.key === "Escape") close(); };
  const draw = () => {
    const option = (value, label) => `<button type="button" role="radio" data-q-chain="${value}" aria-checked="${form.chain === value}">${label}</button>`;
    backdrop.innerHTML = `
      <form class="sheet cold-field-sheet cold-quantum-sheet" role="dialog" aria-modal="true" aria-label="${adding ? "Add Quantum Address" : "Edit Address Number"}" novalidate>
        <div class="sheet-grabber"></div>
        <div class="sheet-head"><div class="sheet-title">${adding ? "Add Quantum Address" : "Edit Address Number"}</div></div>
        ${adding ? `
          <div class="cold-quantum-label">Quantum-Resistant Address</div>
          <textarea class="cold-field mono" data-q-address rows="3" placeholder="kaspa:p..." spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Quantum-resistant address">${esc(form.address)}</textarea>
          <div class="cold-quantum-input-actions">
            <button type="button" class="ios-capsule with-icon" data-q-paste>${SF.doc}<span>Paste</span></button>
            <button type="button" class="ios-capsule with-icon" data-q-scan>${SF.qrcodeSmall}<span>Scan QR</span></button>
          </div>
          <p class="muted tiny cold-quantum-hint">On KasSigner, open the KCC-3 address you want and scan its QR code. Its key stays on the unit until the address spends.</p>`
        : `<p class="mono tiny muted cold-quantum-address">${esc(form.address)}</p>`}
        <div class="cold-quantum-label">Address Number on KasSigner</div>
        <div class="segmented wide" role="radiogroup" aria-label="Chain">${option(QUANTUM_CHAIN_RECEIVE, "Receive Address")}${option(QUANTUM_CHAIN_CHANGE, "Change Address")}</div>
        <input class="cold-field" data-q-number type="text" inputmode="numeric" placeholder="Number (optional)" autocomplete="off" aria-label="Number" value="${esc(form.number)}" />
        <p class="muted tiny cold-quantum-hint">The number KasSigner shows for this address, and whether it is a receive or a change address. With it the unit finds the key at once when signing; without it the unit searches for it. KasSigner marks change sent to its change addresses #0 to #4 as change; any other address it shows as a payment.</p>
        ${form.error ? `<p class="danger-text small cold-quantum-error">${esc(form.error)}</p>` : ""}
        <div class="cold-sheet-buttons">
          <button type="button" class="cold-sheet-cancel" data-cancel>Cancel</button>
          <button type="submit" class="cold-sheet-confirm" data-q-save ${(adding && !form.address.trim()) || form.saving ? "disabled" : ""}>${adding ? "Add" : "Save"}</button>
        </div>
      </form>`;
    const addressField = backdrop.querySelector("[data-q-address]");
    const save = backdrop.querySelector("[data-q-save]");
    if (addressField) addressField.oninput = () => { form.address = addressField.value; save.disabled = !form.address.trim(); };
    backdrop.querySelector("[data-q-number]").oninput = (event) => { form.number = event.target.value; };
    for (const button of backdrop.querySelectorAll("[data-q-chain]")) {
      button.onclick = () => { form.chain = Number(button.dataset.qChain) === QUANTUM_CHAIN_CHANGE ? QUANTUM_CHAIN_CHANGE : QUANTUM_CHAIN_RECEIVE; draw(); };
    }
    const paste = backdrop.querySelector("[data-q-paste]");
    if (paste) {
      paste.onclick = async () => {
        try {
          const text = (await navigator.clipboard.readText())?.trim();
          if (!text || !backdrop.isConnected) return;
          form.address = text;
          form.error = "";
          draw();
        } catch { toast("Clipboard unavailable. Paste into the field directly."); }
      };
    }
    const scan = backdrop.querySelector("[data-q-scan]");
    if (scan) {
      scan.onclick = async () => {
        const scanned = await scanQr({ title: "Scan a Quantum-Resistant Address", hint: "Line up the KCC-3 address QR code KasSigner shows" });
        if (!scanned || !backdrop.isConnected) return;
        form.address = quantumAddressInput(scanned);
        form.error = (await isQuantumAddressText(form.address)) ? "" : NOT_QUANTUM;
        draw();
      };
    }
    backdrop.querySelector("form").onsubmit = async (event) => {
      event.preventDefault();
      if (form.saving) return;
      const number = parseUnitNumber(form.number);
      if (!number.ok) { form.error = number.message; draw(); return; }
      form.saving = true;
      draw();
      let error = null;
      try { error = await onSave({ address: form.address, unitIndex: number.value, chain: form.chain }); } catch (e) { error = String(e?.message || e); }
      form.saving = false;
      if (error) { form.error = error; draw(); return; }
      close();
    };
  };
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) close();
    else if (event.target.closest("[data-cancel]")) close();
  });
  document.addEventListener("keydown", onKey);
  draw();
  document.body.appendChild(backdrop);
  backdrop.querySelector("[data-q-address]")?.focus();
}

// =============================================================================================
// SCREEN 1 - the list (tab root)
// =============================================================================================

// Each account's balance on its list card (K iOS b49a021d ColdStorageListView.balances): its
// addresses summed, hidden ones too. account id -> sompi, or null when it was never read.
/** A balance the read couldn't learn reads "--", never 0 or a partial sum (K iOS e0ecf6ec, audit
 *  2026-11-29 wallet 2; K-Desktop caf31b5). */
const UNKNOWN_KAS = "-- KAS";
/** A card's amount: "--" while unknown, "0 KAS" when empty (K iOS 01f71184
 *  ManagedAddressCardAmount, K-Desktop 14489c5 - not "0.00000000 KAS"), else exact. */
function cardKasText(sompi) {
  if (sompi == null) return UNKNOWN_KAS;
  return BigInt(sompi) === 0n ? "0 KAS" : `${groupedKas8(sompi)} KAS`;
}
/** The Total Balance card while any address's balance is unknown: "--", and no worth. */
function unknownBalanceCardHtml(label) {
  return `
    <div class="bal-card">
      <div class="bal-card-label">${esc(label)}</div>
      <div class="bal-card-amount">${UNKNOWN_KAS}</div>
    </div>`;
}

// The open account's screen, for refreshColdStorageOnActivity.
let openAccount = null;

/** Coin activity on a Cold Storage address (the bell's receive notice): the account on screen, when
 *  it is one of its addresses, reloads - once for a burst of notices (K iOS 01f71184 C4, K-Desktop
 *  14489c5 refreshColdStorageOnActivity). `address` left out: whichever account is open. */
export function refreshColdStorageOnActivity(address = null) {
  if (!openAccount || app.dataset.screen !== "cold:account" || app.dataset.coldAccount !== openAccount.accountId) return;
  if (address && !openAccount.has(String(address).toLowerCase())) return;
  openAccount.reload();
}

const accountTotals = new Map();
let totalsToken = 0;

/** An account's addresses: the derived ones, then the quantum ones at base + their place. */
async function accountAddresses(account) {
  const derived = await wallet.kpubAddresses(account.kpub, 0, account.maxAddressIndex + 1);
  return [
    ...derived.map((address, index) => ({ index, address })),
    ...account.quantumAddresses.map((q, position) => ({ index: COLD_QUANTUM_INDEX_BASE + position, address: q.address })),
  ];
}

/** The list cards' balances (K iOS b49a021d loadBalances, K-Desktop loadListBalances): the last known
 *  at once, then each account read live (one batched call) and kept as the last known. A failed
 *  read keeps what the card shows. */
async function loadAccountTotals(accounts, repaint) {
  const token = ++totalsToken;
  let known = {};
  try { known = (await getLocal(await knownBalancesKey())) || {}; } catch { known = {}; }
  const reads = [];
  for (const account of accounts) {
    let entries;
    try { entries = await accountAddresses(account); } catch { continue; }
    if (accountTotals.get(account.id) == null) {
      const figures = entries.map((e) => balanceCache.get(e.address) ?? (known[e.address] != null ? BigInt(known[e.address]) : null));
      if (figures.some((f) => f != null)) accountTotals.set(account.id, figures.reduce((sum, f) => sum + (f ?? 0n), 0n));
    }
    reads.push({ account, entries });
  }
  if (token !== totalsToken) return;
  repaint();
  for (const { account, entries } of reads) {
    let balances = null;
    try { balances = await wallet.balancesFor(entries.map((e) => e.address)); } catch { balances = null; }
    if (token !== totalsToken) return;
    if (!balances) {
      if (!accountTotals.has(account.id)) accountTotals.set(account.id, null);
      repaint();
      continue;
    }
    let total = 0n;
    for (const entry of entries) {
      entry.balanceSompi = balances[entry.address] ?? 0n;
      balanceCache.set(entry.address, entry.balanceSompi);
      total += entry.balanceSompi;
    }
    accountTotals.set(account.id, total);
    keepKnownBalances(entries.map((e) => e.address));
    // a hidden address that has since received Kaspa comes back into view (K-Desktop 0222137)
    await unhideFundedAddresses(account.id, entries);
    repaint();
  }
}

export function showColdStorage() {
  // the last list read, only if it is this wallet account's (audit 2026-12-05 C10)
  let accounts = store.epoch === walletEpoch && store.accounts.length ? store.accounts : null;
  const here = () => app.dataset.screen === "cold:list";
  const repaint = () => { if (here()) paint(); };

  // One account on Manage Addresses' card (K iOS b49a021d ColdStorageAccountCard, K-Desktop
  // 9024bfe): the lock and its name, the red trash, its balance and worth, then Copy kpub, kpub QR,
  // Rename (in place) and Alerts On / Off, and Tap to View Addresses. No ⋮: the card opens it.
  const accountCardHtml = (account) => {
    const total = accountTotals.get(account.id);
    const alertsOn = account.notifyOnReceive !== false;
    return managedAddressCardHtml({
      attrs: `data-open="${esc(account.id)}"`,
      leadHtml: `<span class="accent cold-card-lock" aria-hidden="true">${SF.lockFill}</span>`,
      name: account.label,
      cornerHtml: `<button type="button" class="icon plain cold-card-corner cold-card-trash" data-remove aria-label="Remove Cold Storage Account" title="Remove Cold Storage Account">${SF.trash}</button>`,
      amountHtml: total === undefined ? '<span class="spinner small-spin"></span>' : esc(cardKasText(total)),
      // a price that lands late repaints this list only while it's up (K-Desktop 0222137)
      worth: total == null ? "" : fiatTextFor(total, repaint),
      showsUsage: false,
      buttons: [
        { action: "copy", icon: "copy", title: "Copy kpub" },
        { action: "qr", icon: "qr", title: "kpub QR" },
        { action: "rename", icon: "rename", title: "Rename" },
        { action: "alerts", icon: alertsOn ? "bell" : "bellSlash", title: alertsOn ? "Alerts On" : "Alerts Off" },
      ],
      footer: "Tap to View Addresses",
    });
  };

  const paint = () => {
    // a card's name is being typed: the rename's end repaints (inline-rename.js)
    if (inlineRenameActive()) return;
    const scroll = app.querySelector(".cold-scroll")?.scrollTop || 0;
    render(`
      ${dock.tabTopHtml("Cold Storage")}
      <div class="cold-scroll">
        ${accounts && !accounts.length ? `
          <div class="cold-empty">
            <span class="muted">${SF.lockShield}</span>
            <div class="cold-empty-title">No Cold Storage Accounts</div>
            <p class="muted">Scan or paste a kpub exported from your KasSigner device to watch its balance.</p>
            <!-- a video about it, on YouTube (K iOS a512e744, K-Desktop 032e31d, owner 2026-12-02) -->
            <a class="cold-empty-video" href="https://youtu.be/eTplBPaoUH8" target="_blank" rel="noopener noreferrer">${PLAY_CIRCLE}<span>What is KasSigner?</span></a>
          </div>` : ""}
        ${(accounts || []).map(accountCardHtml).join("")}
      </div>
      <div class="ios-bottom-bar cold-list-bar">
        <button class="ios-capsule with-icon" id="paste-kpub">${SF.docOnClipboard}<span>Paste kpub</span></button>
        <button class="ios-capsule with-icon cold-bold" id="scan-kpub">${SF.viewfinder}<span>Scan</span></button>
      </div>`, "cold:list");
    dock.bindTabTop();
    dock.remember(() => showColdStorage());
    const scroller = app.querySelector(".cold-scroll");
    if (scroller) scroller.scrollTop = scroll;
    const byId = (id) => (accounts || []).find((a) => a.id === id);
    for (const card of app.querySelectorAll(".managed-card[data-open]")) {
      card.onclick = (event) => {
        const account = byId(card.dataset.open);
        if (!account) return;
        if (event.target.closest("[data-remove]")) { confirmRemove(account); return; }
        const button = event.target.closest("[data-card-action]");
        if (button) { if (!button.disabled) accountAction(account, button.dataset.cardAction, card); return; }
        showAccount({ accountId: account.id, onBack: () => showColdStorage() });
      };
      card.onkeydown = (event) => { if (event.key === "Enter" && event.target === card) card.click(); };
    }
    $("#paste-kpub").onclick = () => pasteKpub();
    $("#scan-kpub").onclick = async () => {
      const code = await scanQr({ title: "Scan QR Code", hint: "Point camera at a QR code" });
      if (code) beginImport(code);
    };
  };

  const refresh = async () => {
    try {
      accounts = await loadAccounts();
      repaint();
      loadAccountTotals(accounts, repaint);
    } catch (error) {
      toast(error.message);
    }
  };

  // Paints at once from what is known, then from storage.
  paint();
  refresh();

  // The card's buttons (K iOS b49a021d ColdStorageAccountCard).
  async function accountAction(account, action, card) {
    if (action === "copy") copyKpub(account.kpub);
    else if (action === "qr") showKpubQr({ account, onBack: () => showColdStorage() });
    else if (action === "rename") renameAccount(account, card);
    else if (action === "alerts") {
      // the bell's receipts, per account (K iOS onToggleAlerts; coldWatchAddresses reads it)
      const on = account.notifyOnReceive === false;
      const changed = await updateAccount(account.id, (a) => { a.notifyOnReceive = on; });
      if (!changed) { refresh(); return; }
      toast(on ? "You'll be notified when this account receives Kaspa." : "No more notifications when this account receives Kaspa.");
      refresh();
    }
  }

  // In place (K iOS b49a021d InlineRename, d88891ea; K-Desktop c8e775a): saved once, when it ends;
  // an empty name keeps the old one, Escape too.
  function renameAccount(account, card) {
    startInlineRename(card, {
      key: `cold-account:${account.id}`,
      current: account.label,
      placeholder: account.label,
      onChange: (text) => {
        const name = String(text || "").trim();
        if (!name || name === account.label) return;
        account.label = name;
        updateAccount(account.id, (a) => { a.label = name; }).then(refresh, (error) => toast(error.message));
      },
      onDone: () => paint(),
    });
  }

  // The card's trash, after asking (K iOS b49a021d "Remove Cold Storage Account").
  function confirmRemove(account) {
    showAlert({
      title: "Remove Cold Storage Account?",
      message: "This only removes it from K's watch list. It has no effect on the KasSigner device or any funds it holds.",
      confirmLabel: "Remove",
      cancelLabel: "Cancel",
      onConfirm: async () => {
        try { await removeColdAccount(account.id); } catch (error) { toast(error.message); }
        refresh();
      },
    });
    document.querySelector(".alert-button.strong")?.classList.add("cold-destructive");
  }

  // Paste kpub takes what's on the clipboard at once (K iOS b0f0a4e6): a valid kpub goes straight
  // to Name This Account, anything else is a toast. A clipboard the browser won't read opens the
  // Enter kpub sheet to paste into instead.
  async function pasteKpub() {
    let text;
    try { text = (await navigator.clipboard.readText()).trim(); } catch { manualEntry(); return; }
    const kpub = text ? await wallet.validateKpub(text) : null;
    if (!kpub) { toast("Not a valid kpub"); return; }
    beginImport(kpub);
  }

  // Enter kpub: a half sheet with one field.
  function manualEntry() {
    fieldSheet({
      title: "Enter kpub",
      subtitle: "Paste the kpub exported from your KasSigner device. It contains no private key material.",
      placeholder: "kpub...",
      multiline: true,
      mono: true,
      confirmLabel: "Next",
      onConfirm: (text) => beginImport(text),
    });
  }

  async function beginImport(raw) {
    const kpub = await wallet.validateKpub(String(raw || "").trim());
    if (!kpub) {
      showAlert({ title: "Import Failed", message: INVALID_KPUB, confirmLabel: "OK" });
      return;
    }
    const count = (await loadAccounts()).length;
    fieldSheet({
      title: "Name This Account",
      subtitle: "Give this account a name so you can recognize it.",
      placeholder: "Name",
      value: `Cold Storage ${count + 1}`,
      confirmLabel: "Import",
      onConfirm: async (name) => {
        try {
          await importAccount(kpub, name);
        } catch (error) {
          showAlert({ title: "Import Failed", message: error.message, confirmLabel: "OK" });
        }
        refresh();
      },
    });
  }
}

/** A kpub reveals every address of the account: copied like a secret, cleared 30 s later (K iOS
 *  ColdStorageClipboard.copyKpub). */
function copyKpub(kpub) {
  // nothing on screen to select instead (K iOS b0f0a4e6 took the kpub text away)
  return copySecret(kpub, "kpub copied to clipboard. Clipboard will clear in 30s.", "Couldn't copy the kpub. Try again, or scan it from kpub QR.");
}

/** A Cold Storage address's receive screen (KaPay iOS e188209): Kaspa only - Cold Storage can't
 *  move kUSDT - and its key is on the KasSigner. */
function coldReceive({ label, address, onBack }) {
  showQr({
    heading: "Receive Kaspa", label, address, backLabel: "Close", onBack,
    privacy: RECEIVE_NOTES.coldStorage,
    notes: [RECEIVE_NOTES.kaspaOnly, RECEIVE_NOTES.noKusdtCold],
  });
}

// The receive screens' note icons (ui.js NOTE_ICONS): eye.fill, checkmark.circle.fill, xmark.octagon.fill
const KPUB_NOTE_ICONS = {
  eye: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5C5.6 5 2 12 2 12s3.6 7 10 7 10-7 10-7-3.6-7-10-7Z" fill="currentColor"/><circle cx="12" cy="12" r="3.2" fill="var(--bg)"/></svg>',
  allowed: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="m7.5 12.5 3 3 6-6.5" fill="none" stroke="var(--bg)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  warning: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.3 2.5h7.4l5.8 5.8v7.4l-5.8 5.8H8.3l-5.8-5.8V8.3Z" fill="currentColor"/><path d="m9 9 6 6M15 9l-6 6" stroke="var(--bg)" stroke-width="2.2" stroke-linecap="round"/></svg>',
};

// iOS ColdStorageKpubQRView in the receive screens' look (K iOS b49a021d, K-Desktop 9024bfe "Watch
// This Account"): the lock and title, the account's name, the QR (error correction L: a kpub is long)
// on a white card, what showing it means, "Tap anywhere to copy". Never the kpub as text (K iOS
// b0f0a4e6): only the QR, for scanning.
async function showKpubQr({ account, onBack }) {
  render(`
    <header class="navbar">
      <button class="nav-back" id="back" aria-label="Close">${ICONS.back}<span>Close</span></button>
      <div class="nav-title"></div>
    </header>
    <section class="rcv cold-kpub-page" id="qr-page" title="Click anywhere to copy">
      <div class="rcv-head"><span class="cold-kpub-icon" aria-hidden="true">${SF.lockFill}</span><h2>Watch This Account</h2></div>
      <div class="rcv-name"><div class="rcv-label">${esc(account.label)}</div></div>
      <div class="rcv-qr"><canvas id="qr" width="520" height="520" aria-label="QR code for this account's kpub"></canvas></div>
      <div class="rcv-privacy cold-kpub-eye"><span class="rcv-note-icon">${KPUB_NOTE_ICONS.eye}</span><span>Watch-only. This cannot spend, but it reveals every address in this account.</span></div>
      <p class="rcv-hint">Tap anywhere to copy</p>
      <div class="rcv-notes">
        <div class="rcv-note rcv-note-allowed"><span class="rcv-note-icon">${KPUB_NOTE_ICONS.allowed}</span><span>Scan it into another device to watch this account there.</span></div>
        <div class="rcv-note rcv-note-warning"><span class="rcv-note-icon">${KPUB_NOTE_ICONS.warning}</span><span>Whoever scans it sees every address, balance and payment of this account. Show it only to devices you trust.</span></div>
      </div>
    </section>`, "qr");
  $("#back").onclick = onBack;
  $("#qr-page").onclick = (event) => { if (!event.target.closest("button, a")) copyKpub(account.kpub); };
  try {
    await QRCode.toCanvas($("#qr"), account.kpub, { errorCorrectionLevel: "L", margin: 1, width: 520, color: { dark: "#000000", light: "#ffffff" } });
  } catch { /* a tap still copies it */ }
}

// =============================================================================================
// SCREEN 2 - one account, laid out as Manage Addresses (K iOS b49a021d ColdStorageDetailView,
// K-Desktop 9024bfe): the Total Balance card, an address card each, Discover Addresses and Address
// Visibility at the top right, the floating +. The account's own actions are on its list card.
// =============================================================================================

/** A send from one of an account's addresses (its card's Send, its page's Compound). A quantum
 *  address's send: its record (its number and chain on the unit) and the account's other quantum
 *  addresses, read fresh, for the change (K iOS 961fc05a). */
async function openColdSendFrom({ accountId, address, quantum, availableSompi, compound, onClose, onDone }) {
  let quantumInfo = null;
  if (quantum) {
    const latest = await getAccount(accountId);
    const record = latest?.quantumAddresses.find((q) => q.address === address.toLowerCase());
    if (!record) { toast("This address is no longer in this account."); return; }
    // the change never goes to an address hidden from the list (audit 2026-12-05 C2)
    const hidden = new Set(latest.hidden);
    const changeRecords = latest.quantumAddresses.filter((q, position) => !hidden.has(COLD_QUANTUM_INDEX_BASE + position));
    quantumInfo = { record, records: latest.quantumAddresses, changeRecords, labelOf: (other) => quantumLabelIn(latest, other) };
  }
  showColdSend({ fromAddress: address, availableSompi, compound, quantum: quantumInfo, onClose, onDone });
}

function showAccount({ accountId, onBack }) {
  const state = {
    account: (store.epoch === walletEpoch && store.accounts.find((a) => a.id === accountId)) || null,
    entries: null,
    loading: true,
    busy: null,         // "generate"
    discovery: null,    // { checkingIndex, foundCount }, its line under the Total Balance
    loadToken: 0,
    spent: new Set(),   // quantum addresses whose key a spend has put on chain
  };
  const here = () => app.dataset.screen === "cold:account" && app.dataset.coldAccount === accountId;
  const repaintIfHere = () => { if (here()) paint(); };
  const back = () => { paint(); load(); };
  // a burst of coin activity on this account: one reload, a second after the last notice, never
  // cutting one short (K iOS 01f71184 C4, K-Desktop 14489c5 coldActivityReloader)
  openAccount = {
    accountId,
    has: (address) => (state.entries || []).some((e) => e.address === address),
    reload: coldActivityReloader(async () => { if (here()) await load(); }),
  };

  // Used for the sort and the tag (K iOS b49a021d isUsed): ever used, holding Kaspa, or holding a
  // username. One still being checked counts as unused until its check says otherwise.
  const isUsed = (e) => e.balanceSompi > 0n || usedState.get(e.address) === true || Boolean(domainOwners.get(e.address));
  const usedOf = (e) => {
    if (e.balanceSompi > 0n || domainOwners.get(e.address)) return true;
    const used = usedState.get(e.address);
    return used === true || used === false ? used : null;
  };

  // Manage Addresses' order (K iOS b49a021d, K-Desktop sortColdEntries): unused first, newest
  // first, so a fresh address lands at the top, then the used ones in number order; regular ones
  // before quantum ones in each. A hidden address holding Kaspa is shown (K-Desktop 0222137).
  const shownEntries = () => (state.entries || [])
    .filter((e) => !e.hidden || e.balanceSompi > 0n)
    .sort((a, b) => {
      const aUsed = isUsed(a);
      const bUsed = isUsed(b);
      if (aUsed !== bUsed) return aUsed ? 1 : -1;
      const aQuantum = Boolean(a.quantum);
      const bQuantum = Boolean(b.quantum);
      if (aQuantum !== bQuantum) return aQuantum ? 1 : -1;
      return aUsed ? a.index - b.index : b.index - a.index;
    });

  async function load() {
    const token = ++state.loadToken;
    const account = await getAccount(accountId);
    if (token !== state.loadToken) return;
    if (!account) { if (here()) onBack(); return; }
    state.account = account;
    if (!state.entries) state.loading = true;
    repaintIfHere();
    let entries;
    try {
      entries = await addressList(account);
    } catch (error) {
      if (token !== state.loadToken) return;
      state.loading = false;
      toast(error.message);
      repaintIfHere();
      return;
    }
    if (token !== state.loadToken) return;
    // a hidden address that has since received Kaspa comes back into view for good (K-Desktop
    // 0222137: an address holding Kaspa is never out of sight)
    if (entries.some((e) => e.hidden && e.balanceSompi > 0n) && await unhideFundedAddresses(accountId, entries)) {
      for (const entry of entries) if (entry.balanceSompi > 0n) entry.hidden = false;
    }
    if (token !== state.loadToken) return;
    // the balances shown before this read: a row whose balance moved is asked about Used again
    // (K iOS 01f71184 C1 / L1, K-Desktop 14489c5)
    const balanceBefore = new Map((state.entries || []).map((e) => [e.address, e.balanceSompi]));
    state.entries = entries;
    state.loading = false;
    // the list card shows the same figure next time
    if (entries.every((e) => e.balanceSompi != null)) accountTotals.set(accountId, entries.reduce((sum, e) => sum + e.balanceSompi, 0n));
    repaintIfHere();
    fillSpent(token);
    await fillUsed(token, balanceBefore);
    await fillDomains(token);
  }

  // Which quantum addresses have spent, putting their key on chain: what is marked, then asked one
  // at a time behind the list (K-Desktop 9c30208).
  async function fillSpent(token) {
    const quantum = state.entries.filter((e) => e.quantum).map((e) => e.address);
    if (!quantum.length) { state.spent = new Set(); return; }
    state.spent = await knownSpentQuantum(quantum);
    if (token !== state.loadToken) return;
    repaintIfHere();
    for (const address of quantum) {
      if (state.spent.has(address)) continue;
      const spent = await coldQuantumSpentState(address);
      if (token !== state.loadToken) return;
      if (spent === true) { state.spent.add(address); repaintIfHere(); }
    }
  }

  // Used / Unused for the zero-balance cards: what is known, then one bulk /addresses/active for a
  // long list, else the transactions-count probe four at a time. The earlier answers carry over;
  // a card whose balance moved since it was shown, or whose last check failed, is asked again, and
  // one that held Kaspa when shown was used (K iOS 01f71184 C1 / L1, K-Desktop 14489c5).
  async function fillUsed(token, balanceBefore = new Map()) {
    const pending = [];
    const { heldBefore, toProbe } = coldUsedRecheck(state.entries.filter((e) => !e.hidden), usedState, balanceBefore);
    for (const entry of heldBefore) usedState.set(entry.address, true);
    for (const entry of toProbe) {
      // never asked on this page: what this device remembers, if anything
      const remembered = usedState.has(entry.address) ? null : await wallet.knownUsedState(entry.address);
      if (remembered != null) usedState.set(entry.address, remembered); else pending.push(entry);
    }
    if (token !== state.loadToken) return;
    repaintIfHere();
    if (pending.length > 8) {
      const active = await wallet.addressesActive(pending.map((e) => e.address)).catch(() => null);
      if (token !== state.loadToken) return;
      if (active) {
        for (const entry of pending) usedState.set(entry.address, Boolean(active[entry.address]));
        repaintIfHere();
        return;
      }
    }
    const queue = [...pending];
    const worker = async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        const used = await wallet.addressUsed(entry.address);
        if (token !== state.loadToken) return;
        usedState.set(entry.address, used == null ? "unknown" : used);
        repaintIfHere();
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
  }

  // "Contains username" tags (.kachat names), after the cards are up (K iOS 518fdc8c).
  async function fillDomains(token) {
    let changed = false;
    try {
      const owners = await kachatRegistry()?.ownersOfNames(shownEntries().map((e) => e.address));
      for (const address of owners || []) {
        if (!domainOwners.get(address)) { domainOwners.set(address, true); changed = true; }
      }
    } catch { /* not tagged */ }
    if (changed && token === state.loadToken) repaintIfHere();
  }

  // --- the cards' actions -----------------------------------------------------------------------

  /** A card's own buttons: Copy, Send, Receive, Rename (K iOS b49a021d ManagedAddressCard). */
  const cardAction = (entry, action) => {
    if (action === "copy") copyText(entry.address);
    else if (action === "send" && entry.balanceSompi > 0n) {
      openColdSendFrom({
        accountId, address: entry.address, quantum: Boolean(entry.quantum), availableSompi: entry.balanceSompi, compound: false,
        onClose: () => paint(), onDone: back,
      });
    } else if (action === "receive") coldReceive({ label: displayLabel(entry), address: entry.address, onBack: back });
    else if (action === "rename") renameAddress(entry);
  };

  // A quantum card's ⋮ (K iOS b49a021d moreSheet): what isn't on the card itself.
  const quantumActions = (entry, anchor) => showMenuPanel(anchor, {
    label: displayLabel(entry),
    rows: [
      { label: "Hide Address", subtitle: "Removes it from this list. Re-enable it in Address Visibility.", icon: SF.eyeSlash, tint: "orange", onClick: () => hideAddress(entry) },
      // A wrong number (or a change address given as a receive one) makes the unit refuse the
      // request: it can be put right, or cleared to let the unit search. A quantum address added by
      // mistake goes from the account; its coins stay on chain (K iOS 961fc05a).
      { label: "Edit Address Number", subtitle: "The number and chain KasSigner shows for this address.", icon: SF.number, onClick: () => editNumber(entry) },
      { label: "Stop Watching", subtitle: "Removes this quantum address from the account. Scan it again to add it back.", icon: SF.minusCircle, danger: true, onClick: () => stopWatching(entry) },
    ],
  });

  const addQuantum = () => quantumSheet({
    adding: true,
    onSave: async ({ address, unitIndex, chain }) => {
      const epoch = walletEpoch;
      const error = await addQuantumAddress(accountId, address, unitIndex, chain);
      if (error) return error;
      // watched from now: a payment before the bell's first look at it still rings (audit 2026-12-05 C1)
      if (epoch === walletEpoch) noteFreshAddress(null, quantumAddressInput(address));
      toast("Quantum-resistant address added.");
      load();
      return null;
    },
  });

  // Edit Address Number: the stored record, by address (the card may be from before an earlier edit)
  const editNumber = async (entry) => {
    const latest = await getAccount(accountId);
    const record = latest?.quantumAddresses.find((q) => q.address === String(entry.address).toLowerCase());
    if (!record) return;
    quantumSheet({
      adding: false,
      address: record.address,
      unitIndex: record.unitIndex,
      chain: record.chain,
      onSave: async ({ unitIndex, chain }) => {
        await updateAccount(accountId, (a) => {
          const stored = a.quantumAddresses.find((q) => q.address === record.address);
          if (!stored) return;
          stored.unitIndex = unitIndex;
          stored.chain = chain === QUANTUM_CHAIN_CHANGE ? QUANTUM_CHAIN_CHANGE : QUANTUM_CHAIN_RECEIVE;
        });
        load();
        return null;
      },
    });
  };

  // With coins on it, only after saying so: they stay on chain, on the unit. A balance the read
  // couldn't learn may be coins: asked first too (K iOS e0ecf6ec, K-Desktop 53c3faa).
  const stopWatching = (entry) => {
    const go = async () => {
      await removeQuantumAddress(accountId, entry.address);
      state.entries = (state.entries || []).filter((e) => e.address !== entry.address);
      repaintIfHere();
      load();
    };
    const balanceUnknown = entry.balanceSompi == null;
    if (!balanceUnknown && !(entry.balanceSompi > 0n)) { go(); return; }
    showAlert({
      title: "Stop Watching This Address?",
      message: balanceUnknown
        ? "K couldn't read this address's balance just now. Any Kaspa on it stays on chain at this address, on your KasSigner; K only stops showing it. Scan the address again from KasSigner to watch it again."
        : `Its ${groupedKas8(entry.balanceSompi)} KAS stay on chain at this address, on your KasSigner; K only stops showing them. Scan the address again from KasSigner to watch it again.`,
      confirmLabel: "Stop Watching",
      cancelLabel: "Cancel",
      onConfirm: go,
    });
    document.querySelector(".alert-button.strong")?.classList.add("cold-destructive");
  };

  // In place, no pop-up (K iOS b49a021d InlineRename; K-Desktop 9024bfe, c8e775a): the card's name
  // becomes a field starting from the address's own label (empty when it has none), saved once when
  // it ends; empty goes back to "Address #n" (a quantum one's own name).
  const renameAddress = (entry) => startInlineRename(app.querySelector(`.managed-card[data-open="${entry.index}"]`), {
    key: `cold:${accountId}:${entry.address}`,
    current: entry.label || "",
    placeholder: entry.defaultLabel || `Address #${entry.index}`,
    onChange: async (value) => {
      const clean = String(value || "").trim();
      entry.label = clean || null;
      try {
        await updateAccount(accountId, (a) => {
          // a quantum card files under its index now (K-Desktop currentIndexOf)
          const at = currentIndexOf(a, entry);
          if (at == null) return;
          if (clean) a.labels[at] = clean; else delete a.labels[at];
        });
      } catch (error) { toast(error.message); }
      load();
    },
    onDone: () => paint(),
  });

  // A regular card's top right, a quantum card's ⋮, or a swipe (K iOS b49a021d hideAddress): an
  // address holding Kaspa stays on the list, and the live balance has the last word (setHidden
  // fails closed). Filed under its index in the account as it is now (K-Desktop 0222137).
  const hideAddress = async (entry) => {
    if (entry.balanceSompi > 0n) { toast("An address holding Kaspa stays on the list."); repaintIfHere(); return; }
    const account = await getAccount(accountId);
    const at = account ? currentIndexOf(account, entry) : null;
    const ok = at != null && await setHidden(account, at, true);
    if (!ok) { toast("This address can't be hidden."); repaintIfHere(); return; }
    entry.hidden = true;
    repaintIfHere();
    toast("Address hidden. Re-enable it in Address Visibility.");
    load();
  };

  // --- the top right and the floating + -------------------------------------------------------

  // The floating + (K iOS b49a021d newAddressSheet, K-Desktop openNewAddressChooser): the next
  // unused address of the kpub, or a quantum-protected one scanned from the unit. KasSigner never
  // exports its quantum (22') kpub - it would show every key those addresses hide - so each is
  // scanned, one at a time (K iOS 961fc05a).
  const openNewAddress = () => {
    if (state.busy || state.discovery) return;
    showMenuPanel($("#new-address"), {
      label: "New Address",
      rows: [
        { label: "Regular Address", subtitle: "Reveals the next unused address in this account.", icon: SF.plusCircle, onClick: generate },
        { label: "Quantum-Protected Address", subtitle: "Scan a KCC-3 address from KasSigner's address screen.", icon: SF.shield, onClick: addQuantum },
      ],
    });
  };

  async function generate() {
    if (state.busy || state.discovery) return;
    state.busy = "generate";
    repaintIfHere();
    const epoch = walletEpoch;
    try {
      const index = await generateAddress(accountId);
      await load();
      // handed out now: a payment before the bell's first look at it still rings (audit 2026-12-05 C1)
      const made = (state.entries || []).find((e) => !e.quantum && e.index === index);
      if (made && epoch === walletEpoch) noteFreshAddress(null, made.address);
      toast(`Address #${index} is ready.`);
    } catch (error) {
      toast(error.message);
    }
    state.busy = null;
    repaintIfHere();
  }

  // While Discover Addresses runs: how far it is, under the Total Balance (K iOS b49a021d
  // discoveryStatus, K-Desktop discoverStatusInnerHtml); the result as a toast.
  const discoveryInnerHtml = () => {
    const d = state.discovery || { checkingIndex: 0, foundCount: 0 };
    return `<span class="spinner small-spin"></span>
      <span class="strong">Checking address #${d.checkingIndex}</span>
      <span class="muted small cold-discovery-found">${d.foundCount ? `${d.foundCount} found so far` : "No addresses with a balance or username yet"}</span>`;
  };

  async function discover() {
    if (state.discovery || state.busy) return;
    state.discovery = { checkingIndex: 0, foundCount: 0 };
    repaintIfHere();
    let message;
    try {
      const found = await discoverAddresses(accountId, (progress) => {
        state.discovery = progress;
        const status = here() ? app.querySelector("#cold-discovery") : null;
        if (status) status.innerHTML = discoveryInnerHtml();
      });
      message = !found ? "No addresses with a balance or username found." : found === 1 ? "Found 1 address with a balance or username." : `Found ${found} addresses with a balance or username.`;
    } catch (error) {
      message = error.message;
    }
    await load();
    state.discovery = null;
    toast(message);
    repaintIfHere();
  }

  // --- paint ------------------------------------------------------------------------------------

  const cardHtml = (entry) => {
    const unread = entry.balanceSompi == null;
    const card = managedAddressCardHtml({
      attrs: `data-open="${entry.index}"`,
      name: displayLabel(entry),
      tagHtml: quantumTagHtml({ quantum: Boolean(entry.quantum), spent: state.spent.has(entry.address), funded: entry.balanceSompi > 0n }),
      // a quantum card keeps the ⋮ (Hide, Edit Address Number, Stop Watching); a regular one's top
      // right hides it at once (K iOS b49a021d: no Send to Chatting Address in Cold Storage)
      menuAttr: entry.quantum ? `data-menu="${entry.index}"` : null,
      cornerHtml: entry.quantum ? "" : `<button type="button" class="icon plain cold-card-corner" data-hide="${entry.index}" aria-label="Hide Address" title="Hide Address">${SF.eyeSlash}</button>`,
      amountHtml: esc(cardKasText(entry.balanceSompi)),
      worth: unread ? "" : fiatTextFor(entry.balanceSompi, repaintIfHere),
      used: usedOf(entry),
      extraHtml: domainOwners.get(entry.address) ? '<span class="domain-tag">Contains username</span>' : "",
      buttons: [
        { action: "copy", icon: "copy", title: "Copy" },
        { action: "send", icon: "send", title: "Send", disabled: !(entry.balanceSompi > 0n) },
        { action: "receive", icon: "receive", title: "Receive" },
        { action: "rename", icon: "rename", title: "Rename" },
      ],
    });
    return `
      <div class="swipe-wrap" data-swipe="${entry.index}">
        <button class="swipe-hide" tabindex="-1" aria-label="Hide Address">${EYE_SLASH_FILL}<span>Hide</span></button>
        <div class="swipe-card">${card}</div>
      </div>`;
  };

  function paint() {
    // a card's name is being typed: the rename's end repaints (inline-rename.js)
    if (inlineRenameActive()) return;
    const account = state.account;
    if (!account) {
      render(`${navHeader({})}<div class="manage-scroll"><div class="center-text pad"><span class="spinner"></span></div></div>`, "cold:account");
      app.dataset.coldAccount = accountId;
      $("#back").onclick = onBack;
      return;
    }
    const rows = shownEntries();
    const all = state.entries || [];
    // every address of the account, hidden ones too (K iOS d88891ea, K-Desktop 0222137); a balance
    // that couldn't be read leaves no total to show (a dash, never a short one)
    const unread = all.some((e) => e.balanceSompi == null);
    const total = unread ? null : all.reduce((sum, e) => sum + e.balanceSompi, 0n);
    const busy = Boolean(state.discovery) || state.busy === "generate";
    const scroll = app.querySelector(".manage-scroll")?.scrollTop || 0;
    render(`
      <header class="navbar">
        <button class="nav-back" id="back" aria-label="Back">${ICONS.back}<span>Back</span></button>
        <div class="nav-title cold-nav-title">${esc(account.label)}</div>
        <div class="nav-right bar-circles">
          <button class="bar-circle" id="discover" aria-label="Discover Addresses" title="Discover Addresses" ${state.busy ? "disabled" : ""}>${state.discovery ? '<span class="spinner small-spin"></span>' : DISCOVER_ICON}</button>
          <button class="bar-circle" id="visibility" aria-label="Address Visibility" title="Address Visibility" ${state.discovery ? "disabled" : ""}>${VISIBILITY_ICON}</button>
        </div>
      </header>
      <div class="manage-scroll cold-detail">
        ${state.entries && unread ? unknownBalanceCardHtml("Total Balance") : balanceCardHtml({ label: "Total Balance", sompi: state.entries ? total : null, fiatText: state.entries ? fiatTextFor(total, repaintIfHere) : "" })}
        ${state.discovery ? `<div class="cold-discovery" id="cold-discovery" role="status">${discoveryInnerHtml()}</div>` : ""}
        ${state.loading && !state.entries ? '<div class="center-text cold-loading"><span class="spinner"></span></div>'
          : !rows.length ? '<p class="muted cold-none">No addresses discovered yet.</p>'
          : rows.map(cardHtml).join("")}
        <div class="fab-room"></div>
      </div>
      <button class="fab" id="new-address" aria-label="New Address" title="New Address" ${busy ? "disabled" : ""}>${busy ? '<span class="spinner small-spin"></span>' : PLUS_ICON}</button>`, "cold:account");
    app.dataset.coldAccount = accountId;
    dock.remember(() => paint());
    const scroller = app.querySelector(".manage-scroll");
    if (scroller) scroller.scrollTop = scroll;
    $("#back").onclick = onBack;
    $("#discover").onclick = discover;
    $("#visibility").onclick = () => { if (!state.discovery) showVisibility({ accountId, onDone: back }); };
    $("#new-address").onclick = openNewAddress;
    const byIndex = (index) => (state.entries || []).find((e) => e.index === Number(index));
    const swipes = new Map();
    for (const wrap of app.querySelectorAll("[data-swipe]")) {
      swipes.set(wrap.dataset.swipe, bindSwipeToHide(wrap, { onHide: () => hideAddress(byIndex(wrap.dataset.swipe)) }));
    }
    for (const card of app.querySelectorAll(".managed-card[data-open]")) {
      card.onclick = (event) => {
        if (swipes.get(card.dataset.open)?.wasSwiped()) return;
        const entry = byIndex(card.dataset.open);
        if (!entry) return;
        const menu = event.target.closest("[data-menu]");
        if (menu) { quantumActions(entry, menu); return; }
        if (event.target.closest("[data-hide]")) { hideAddress(entry); return; }
        const button = event.target.closest("[data-card-action]");
        if (button) { if (!button.disabled) cardAction(entry, button.dataset.cardAction); return; }
        showAddress({ accountId, entry, account: state.account, entries: state.entries, onBack: back });
      };
      card.onkeydown = (event) => { if (event.key === "Enter" && event.target === card) card.click(); };
    }
  }

  paint();
  load();
}

// =============================================================================================
// SCREEN 3 - Address Visibility (an iOS sheet: no dock)
// =============================================================================================

function showVisibility({ accountId, onDone }) {
  const PAGE = 50;
  const state = { page: 0, account: null, entries: null, pageRows: null, used: new Map(), token: 0 };
  const here = () => app.dataset.screen === "cold-visibility";

  const loadEntries = async () => {
    state.account = await getAccount(accountId);
    if (!state.account) return onDone();
    state.entries = await addressList(state.account);
  };

  // The rows of this page: the loaded ones, and past the end freshly derived (hidden, no balance).
  const loadPage = async () => {
    const token = ++state.token;
    state.pageRows = null;
    paint();
    try {
      if (!state.entries) await loadEntries();
      const start = state.page * PAGE;
      const byIndex = new Map(state.entries.map((e) => [e.index, e]));
      const missing = byIndex.has(start + PAGE - 1) ? [] : await wallet.kpubAddresses(state.account.kpub, start, start + PAGE);
      if (token !== state.token) return;
      state.pageRows = Array.from({ length: PAGE }, (_, i) => byIndex.get(start + i)
        || { index: start + i, address: missing[i], balanceSompi: 0n, label: labelOf(state.account, start + i), hidden: true, derivedOnly: true })
        .filter((row) => row.address);
    } catch {
      if (token === state.token) state.pageRows = [];
    }
    if (token !== state.token) return;
    paint();
    // Used / Unused for this page's zero-balance rows, lazily; a failed probe keeps "…".
    const queue = [...quantumRows(), ...state.pageRows].filter((r) => r.balanceSompi === 0n && !state.used.has(r.address));
    const worker = async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        const used = await probeUsed(row.address);
        if (used != null) state.used.set(row.address, used);
        if (token === state.token && here()) paint();
      }
    };
    Promise.all(Array.from({ length: 6 }, worker));
  };

  const toggle = async (row) => {
    if (row.balanceSompi > 0n) return; // funded rows don't toggle
    // the account as it is now (K-Desktop 0222137: every action looks it up again before it writes)
    state.account = await getAccount(accountId);
    if (!state.account) { onDone(); return; }
    // the kpub's chain only: the quantum entries sit far above it
    const derivedMax = state.entries.filter((e) => !e.quantum).reduce((max, e) => Math.max(max, e.index), -1);
    if (row.index > derivedMax) {
      await revealAddress(state.account, row.index);
      await loadEntries();
    } else {
      const ok = await setHidden(state.account, row.index, !row.hidden);
      if (!ok) return;
      row.hidden = !row.hidden;
      state.account = await getAccount(accountId);
    }
    const byIndex = new Map(state.entries.map((e) => [e.index, e]));
    state.pageRows = state.pageRows.map((r) => byIndex.get(r.index) || r);
    if (here()) paint();
  };

  const trailing = (row) => {
    if (row.balanceSompi > 0n) return `<span class="accent tiny strong">${esc((Number(row.balanceSompi) / 1e8).toFixed(4))} KAS</span>`;
    const used = state.used.get(row.address);
    if (used === true) return '<span class="used-badge used tiny">Used</span>';
    if (used === false) return '<span class="muted tiny strong">Unused</span>';
    return '<span class="muted tiny">…</span>';
  };

  // The account's quantum addresses, their own section on the first page, apart from the kpub's
  // pager (K iOS 961fc05a ColdStorageAddressVisibilityView). A hide files under the row's index now.
  const toggleQuantum = async (row) => {
    if (row.balanceSompi > 0n) return;
    state.account = await getAccount(accountId);
    if (!state.account) { onDone(); return; }
    const at = currentIndexOf(state.account, row);
    if (at == null) return;
    const ok = await setHidden(state.account, at, !row.hidden);
    if (!ok) return;
    state.account = await getAccount(accountId);
    state.entries = await addressList(state.account);
    if (here()) paint();
  };
  const quantumRows = () => (state.page === 0 ? (state.entries || []).filter((e) => e.quantum) : []);
  const visRowHtml = (row, attr, headHtml) => {
    const visible = !row.hidden;
    const funded = row.balanceSompi > 0n;
    return `
      <button class="vis-row ${funded ? "locked" : ""}" ${attr} ${funded ? 'aria-disabled="true"' : ""}>
        <span class="${visible ? "accent" : "muted"}">${visible ? ICONS.circleCheck : ICONS.circle}</span>
        <span class="tx-meta">
          <span class="cold-vis-head">${headHtml}${row.label ? `<span class="muted tiny ellipsis">${esc(row.label)}</span>` : ""}</span>
          <span class="mono tiny muted">${esc(`${row.address.slice(0, 16)}…${row.address.slice(-6)}`)}</span>
        </span>
        ${trailing(row)}
      </button>`;
  };

  function paint() {
    const start = state.page * PAGE;
    const quantum = quantumRows();
    render(`
      <header class="navbar form-bar">
        <span></span>
        <div class="nav-title">Address Visibility</div>
        <button class="bar-text strong" id="done">Done</button>
      </header>
      <div class="manage-scroll flush" id="vis-scroll">
        ${!state.pageRows ? '<div class="center-text pad"><span class="spinner"></span></div>'
          : !state.pageRows.length ? '<p class="muted center-text pad">These addresses couldn\'t be derived right now. Go back a page or reopen this screen to retry.</p>'
          : `${quantum.length ? `<p class="cold-vis-section">Quantum-Resistant Addresses</p>
              <div class="plain-list">${quantum.map((row) => visRowHtml(row, `data-vis-q="${esc(row.address)}"`,
                `${quantumShieldHtml({ quantum: true, spent: false, balanceSompi: 0n })}<span class="strong small">${esc(row.defaultLabel)}</span>`)).join("")}</div>
              <p class="cold-vis-section">Addresses</p>` : ""}
            <div class="plain-list">${state.pageRows.map((row) => visRowHtml(row, `data-vis="${row.index}"`,
              `<span class="strong small mono-digits">#${row.index}</span>`)).join("")}</div>`}
      </div>
      <div class="pager">
        <button class="icon plain accent" id="prev" ${state.page === 0 ? "disabled" : ""} aria-label="Previous page">${SF.chevronLeft}</button>
        <span class="strong small mono-digits">#${start} - #${start + PAGE - 1}</span>
        <button class="icon plain accent" id="next" aria-label="Next page">${SF.chevronRight}</button>
      </div>`, "cold-visibility");
    $("#done").onclick = onDone;
    $("#prev").onclick = () => { if (state.page > 0) { state.page -= 1; loadPage(); } };
    $("#next").onclick = () => { state.page += 1; loadPage(); };
    for (const button of app.querySelectorAll("[data-vis]")) {
      button.onclick = () => toggle(state.pageRows.find((r) => r.index === Number(button.dataset.vis)));
    }
    for (const button of app.querySelectorAll("[data-vis-q]")) {
      button.onclick = () => toggleQuantum(quantumRows().find((r) => r.address === button.dataset.visQ));
    }
  }

  loadPage();
}

// =============================================================================================
// SCREEN 4 - one address: History | UTXOs | .kachat
// =============================================================================================

function showAddress({ accountId, entry, account = null, entries = null, onBack }) {
  const address = entry.address;
  const title = displayLabel(entry);
  const quantum = Boolean(entry.quantum);
  // this account's addresses: change to another of them (a quantum send's goes to a fresh quantum
  // address) is its own, not Sent (K iOS 961fc05a)
  const ownAddresses = new Set((entries || [entry]).map((e) => String(e.address || "").toLowerCase()));
  // Compound on a quantum address moves its coins to another quantum address of the account (the
  // merge puts its key on chain), so it's offered only when the account has another.
  const canCompound = !quantum || (account?.quantumAddresses?.length || 0) > 1;
  const state = {
    tab: "history",
    history: null, historyLoading: false,
    coins: null, coinsLoading: false, coinsError: "",
    labels: {},
  };
  const here = () => app.dataset.screen === "cold:address" && app.dataset.coldAddress === address;
  const repaintIfHere = () => { if (here()) paint(); };
  const back = () => paint();
  const balance = () => (state.coins ? state.coins.reduce((sum, c) => sum + c.amount, 0n) : entry.balanceSompi);

  const loadHistory = () => {
    state.historyLoading = true;
    // the last list read for this address, drawn at once while a fresh read runs (K iOS 9e6d97bf)
    if (!state.history?.txs?.length) state.history = wallet.rememberedHistory(address);
    repaintIfHere();
    wallet.readHistory(address, { shown: Boolean(state.history?.txs?.length), onFirst: (first) => showFirstHistory(state, first, repaintIfHere) })
      .then((result) => { state.history = historyAfterRead(state.history, result); })
      .catch(() => { state.history = historyAfterRead(state.history, null); })
      .finally(() => { state.historyLoading = false; repaintIfHere(); });
  };
  const loadCoins = () => {
    state.coinsLoading = true;
    state.coinsError = "";
    repaintIfHere();
    wallet.utxos(address)
      .then((coins) => { state.coins = coins; balanceCache.set(address, coins.reduce((sum, c) => sum + c.amount, 0n)); })
      .catch((error) => { state.coinsError = String(error?.message || error); })
      .finally(() => { state.coinsLoading = false; repaintIfHere(); });
  };
  const reload = () => { loadHistory(); loadCoins(); };

  // Compound UTXOs (its Send is on the address's card: K iOS b49a021d, K-Desktop 9024bfe)
  const openSend = (compound) => openColdSendFrom({
    accountId, address, quantum, availableSompi: balance(), compound,
    onClose: () => { paint(); },
    onDone: () => { paint(); reload(); },
  });

  // iOS TransactionActionsSheet.
  const transactionSheet = (tx) => {
    const summary = tx.direction ? `${tx.direction === "out" ? "Sent" : "Received"} ${portfolioKas(tx.amountSompi)}${tx.time ? ` on ${txDate(tx.time)}` : ""}` : "";
    showSheet({
      title: "Transaction",
      headerHtml: `${summary ? `<div class="muted small">${esc(summary)}</div>` : ""}<div class="mono tiny muted">${esc(middle(tx.txid, 16))}</div>`,
      cancel: false,
      rows: [
        {
          label: "Open in Explorer", subtitle: "Opens this transaction on the block explorer.", icon: SF.safari,
          onClick: () => window.open(wallet.explorerTxUrl(tx.txid), "_blank", "noopener"),
        },
        // not Moved, which is neither a buy nor a sell (K iOS 7d1617b9, audit 2026-12-04 M16)
        ...(tx.direction && !tx.moved ? [{
          label: "Add to Portfolio", subtitle: "Records it as a buy or a sell in a portfolio of your choosing.", icon: SF.pieFill,
          onClick: () => showAddToPortfolio({
            txid: tx.txid, direction: tx.direction, amountSompi: tx.amountSompi, time: tx.time, sourceAddress: address,
            onDone: () => { if (!here()) paint(); },
          }),
        }] : []),
      ],
    });
  };

  // An outgoing row counts change to the account's other addresses as its own: Moved when nothing
  // left the account, else Sent with what went to others (K iOS 961fc05a).
  const rowFigures = (tx) => {
    if (tx.direction !== "out") return { moved: false, amountSompi: tx.amountSompi };
    const own = ownChangeHistoryAmount(tx.flows, address, ownAddresses);
    return own ? { moved: own.moved, amountSompi: own.amountSompi } : { moved: false, amountSompi: tx.amountSompi };
  };

  const historyHtml = () => {
    if (!state.history && state.historyLoading) return '<div class="glass list"><div class="list-row center-row"><span class="spinner small-spin"></span></div></div>';
    const txs = state.history?.txs || [];
    if (!txs.length && state.history && !state.history.complete) {
      return '<div class="glass list"><div class="list-row stack-row cold-left-stack"><span class="muted">Could not load transactions.</span><button class="link-button strong" id="history-retry">Try Again</button></div></div>';
    }
    if (!txs.length) return '<div class="glass list"><div class="list-row muted">No transactions yet.</div></div>';
    return `
      ${state.history && !state.history.complete ? '<p class="cold-partial">Some transactions could not be loaded. Pull to refresh to try again.</p>' : ""}
      <div class="glass list">${txs.map((tx, i) => {
        const { moved, amountSompi } = rowFigures(tx);
        const cls = tx.direction === "out" ? "out" : tx.direction === "in" ? "in" : "none";
        return `
          <button class="list-row ios-tx" data-tx="${i}">
            <span class="ios-tx-icon ${cls}">${tx.direction === "out" ? SF.arrowUpFill : SF.arrowDownFill}</span>
            <span class="tx-meta">
              <span class="ios-tx-title ${cls}">${tx.direction === "out" ? (moved ? "Moved" : "Sent") : tx.direction === "in" ? "Received" : "Transaction"}</span>
              <span class="mono tiny muted">${esc(middle(tx.txid, 6))}</span>
              ${tx.time ? `<span class="tiny muted">${esc(txDate(tx.time))}</span>` : ""}
            </span>
            <span class="ios-tx-right">
              ${tx.direction ? `<span class="ios-tx-amount ${cls}">${moved ? "" : tx.direction === "out" ? "-" : "+"}${esc(groupedKas8(amountSompi))} KAS</span>` : ""}
              ${tx.feeSompi != null ? `<span class="tiny muted">${esc(feeText(tx.feeSompi))}</span>` : ""}
            </span>
            <span class="accent">${SF.upRightSquare}</span>
          </button>`;
      }).join("")}</div>`;
  };

  const utxosHtml = () => {
    const coins = state.coins;
    let body;
    if (!coins && state.coinsLoading) body = '<div class="list-row center-row"><span class="spinner small-spin"></span></div>';
    else if (!coins?.length && state.coinsError) {
      body = `<div class="list-row stack-row">
        <span class="danger-text strong small">${SF.warning} Couldn't load the coins at this address</span>
        <span class="muted tiny">${esc(state.coinsError)}</span>
        <button class="link-button strong" id="coins-retry">Try Again</button></div>`;
    } else if (!coins?.length) body = '<div class="list-row muted">No UTXOs.</div>';
    else {
      body = coins.map((coin, i) => {
        const label = state.labels?.[coin.key];
        return `
          <div class="list-row ios-utxo">
            <span class="accent">${coin.isCoinbase ? SF.cube : SF.grid}</span>
            <span class="tx-meta">
              ${label ? `<span class="accent tiny strong">${esc(label)}</span>` : ""}
              <span class="strong small">${esc(groupedKas8(coin.amount))} KAS</span>
              <span class="mono tiny muted">${esc(middle(`${coin.transactionId}:${coin.index}`, 10))}</span>
            </span>
            ${coin.isCoinbase ? '<span class="tiny muted strong">Coinbase</span>' : ""}
            <button class="icon plain accent" data-rename-utxo="${i}" aria-label="Rename UTXO">${SF.pencilSmall}</button>
          </div>`;
      }).join("");
    }
    const compound = coins && coins.length > 1 && canCompound ? `
      <div class="glass list"><button class="list-row strong accent-row" id="compound">${SF.merge}<span>Compound UTXOs</span></button></div>
      <p class="form-footer cold-compound-footer">${quantum
        ? "Combines all UTXOs at this address into one at an unused quantum-resistant address of this account, since this puts this address's key on chain."
        : "Combines all UTXOs at this address into a single one, to reduce the number of inputs a future send needs."}</p>` : "";
    return `${compound}<div class="glass list">${body}</div>`;
  };

  // This KasSigner address's own .kachat names (iOS 881ada6) - read-only on the detail screen.
  let kachatTab = null;
  // the Usernames page: the .kachat names this address holds (K iOS 518fdc8c)
  const kachatHtml = () => {
    kachatTab = addressDomainsTab({ address, repaint: repaintIfHere });
    return kachatTab.html;
  };

  function paint() {
    const total = balance();
    // its coins couldn't be read: no balance (KaPay iOS 0799cec). The full address is on its card,
    // and no Send / Receive bar: they're on the address's card (K iOS b49a021d, K-Desktop 9024bfe).
    const unreadable = total == null && Boolean(state.coinsError) && !state.coinsLoading;
    const scroll = app.querySelector(".manage-scroll")?.scrollTop || 0;
    render(`
      <header class="navbar">
        <button class="nav-back" id="back" aria-label="Back">${ICONS.back}<span>Back</span></button>
        <div class="nav-title cold-nav-title">${esc(title)}</div>
        ${addressOptionsButtonHtml()}
      </header>
      ${unreadable ? unreadableBalanceHtml("cold-address-balance") : balanceCardHtml({ label: title, sompi: total, fiatText: fiatTextFor(total, repaintIfHere), address })}
      ${pageCycleHtml([["history", "History"], ["utxos", "UTXOs"], ["domains", "Usernames"]], state.tab, { className: "cold-tabs" })}
      <div class="manage-scroll cold-address-scroll">
        ${state.tab === "history" ? historyHtml() : state.tab === "utxos" ? utxosHtml() : kachatHtml()}
      </div>`, "cold:address");
    if (state.tab === "domains") kachatTab?.bind(app, back);
    app.dataset.coldAddress = address;
    dock.remember(() => paint());
    const scroller = app.querySelector(".manage-scroll");
    if (scroller) scroller.scrollTop = scroll;
    $("#back").onclick = onBack;
    for (const tab of app.querySelectorAll("[data-tab]")) tab.onclick = () => { if (state.tab !== tab.dataset.tab) { state.tab = tab.dataset.tab; app.querySelector(".manage-scroll").scrollTop = 0; paint(); } };
    // no View Private Key: a cold address's key stays on the signer (KaPay iOS 2da5f4b); and none
    // for a quantum address either: it's a script hash, its key is on the unit until it spends
    $("#address-options").onclick = () => showAddressActions({
      address,
      onViewPublicKey: quantum ? null : () => showPublicKey({ address, value: xOnlyKeyFromAddress(address), onBack: back }),
    });
    for (const row of app.querySelectorAll("[data-tx]")) {
      // the sheet's summary and Add to Portfolio use the row's own figure
      row.onclick = () => {
        const tx = state.history.txs[Number(row.dataset.tx)];
        const { amountSompi, moved } = rowFigures(tx);
        transactionSheet({ ...tx, amountSompi, moved });
      };
    }
    const historyRetry = $("#history-retry");
    if (historyRetry) historyRetry.onclick = loadHistory;
    const coinsRetry = $("#coins-retry");
    if (coinsRetry) coinsRetry.onclick = loadCoins;
    const balanceRetry = $("#balance-retry");
    if (balanceRetry) balanceRetry.onclick = loadCoins;
    const compound = $("#compound");
    if (compound) compound.onclick = () => openSend(true);
    for (const button of app.querySelectorAll("[data-rename-utxo]")) {
      const coin = state.coins[Number(button.dataset.renameUtxo)];
      button.onclick = () => fieldSheet({
        title: "Rename UTXO",
        subtitle: coin.key,
        placeholder: "Name",
        value: state.labels?.[coin.key] || "",
        confirmLabel: "Save",
        allowEmpty: true,
        onConfirm: async (value) => { state.labels = await wallet.setUtxoLabel(address, coin.key, value); repaintIfHere(); },
      });
    }
  }

  paint();
  wallet.utxoLabels(address).then((labels) => { state.labels = labels; repaintIfHere(); });
  reload();
}
