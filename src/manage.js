// Managing your addresses - a 1:1 port of the iOS screens:
//
//   ChattingAddressManageView   Balance, History | UTXOs | Usernames on the cycle button,
//                               Receive / Send; the options button opens Address Actions
//   ManageAddressesView         Total Balance, Discover Addresses at the top right, the Address Actions pill
//                               (a new address of either kind, tidying, Address Visibility), and
//                               one card per address (K iOS 824a30bb ManagedAddressCard): Copy,
//                               Send, Receive, Rename, Tap to View History; the ⋮ keeps Send to
//                               Chatting Address and Hide
//   SpendingAddressTransactionHistoryView   one spending address: History | UTXOs | Usernames
//                               (K iOS 518fdc8c: .kachat names only),
//                               Receive / Send; the options button opens Address Actions
//   SpendingAddressVisibilityView, the private / public key sheets, Rename UTXO, the Transaction
//   sheet.
//
// Each address's ⋮, and the Chatting Address's own ⋮, turns its Received notification off or on,
// and the cards say Notifies or Silent (K iOS b2d6775c, K-Desktop 0642315). The extension has no
// notifications (owner 2026-10-16: bell only), so the switch decides the bell: a silenced
// address's receives stay out of it (bell.js, K iOS 46bde0ad). Left out because the extension has no
// counterpart: the app-wide "Notify on receive" switch and the Chat Privacy tab (chats only).

import { remember } from "./dock.js";
import * as wallet from "./wallet.js";
import * as vault from "./vault.js";
import {
  app, esc, render, $, toast, copyText, copySecret, ICONS, navHeader, showQr, showSheet, showAlert,
  passwordGate, groupedKas, groupedKas8, RECEIVE_NOTES, balanceCardHtml, settings, pageCycleHtml,
} from "./ui.js";
import { IS_TESTNET } from "./net.js";

// What a balance card's amount is worth (mainnet only): the price is read once per page, then the
// screen that asked repaints with it.
let fiatEntry = null;
let fiatLoading = false;
/** The worth of `sompi` in your currency for a balance card, or "" (testnet, no price yet). */
export function fiatTextFor(sompi, repaint) {
  if (IS_TESTNET || sompi == null) return "";
  if (!fiatEntry && !fiatLoading) {
    fiatLoading = true;
    (async () => {
      try { fiatEntry = await wallet.price((await settings()).currency || "usd"); } catch { fiatEntry = null; }
      fiatLoading = false;
      if (fiatEntry?.price) repaint?.();
    })();
  }
  return fiatEntry?.price ? wallet.formatFiat(sompi, fiatEntry) : "";
}

/** A spending address's receive screen (KaPay iOS e188209): a regular one takes Kaspa and kUSDT; a
 *  quantum-resistant one takes Kaspa only, and says not to send kUSDT there. */
function spendingReceive({ label, address, index, onBack }) {
  const quantum = wallet.isQuantumIndex(index);
  // its QR shown: given out, never handed out again as fresh (K audit 2026-12-08-3 M14)
  noteGivenOut(index);
  showQr({
    heading: "Receive Kaspa", label, address, backLabel: "Close", onBack,
    privacy: quantum ? RECEIVE_NOTES.quantum : RECEIVE_NOTES.spending,
    notes: quantum ? [RECEIVE_NOTES.kaspaOnly, RECEIVE_NOTES.noKusdtQuantum] : [RECEIVE_NOTES.kaspaAndKusdt],
  });
}
import { showSend } from "./send.js";

/** A spending address copied or its QR shown (K audit 2026-12-08-3 M14): noted for the active account
 *  in the background; nothing waits on it. */
function noteGivenOut(index) {
  if (!Number.isInteger(index)) return;
  (async () => {
    const { id } = await vault.readAccounts().then((v) => ({ id: v.activeAccountId }));
    await wallet.noteIndexHandedOut(id, index);
  })().catch(() => {});
}
import { addressNamesTab, showLiveNameDetail } from "./kachat-live.js";
import { addressDomainsTab } from "./address-domains.js";
import { kachatRegistry } from "./kachat-names.js";
import { kachatLabel } from "./kachat-label.js";
import { followAccount } from "./approve.js";
import { carryAccountData } from "./account-data.js";
import { shownAccount, shownActiveAccount, SWITCHED_ELSEWHERE } from "./account-scope.js";
import { sompiFromUserText } from "./amounts.js";
import { openActionPanel, askInPanel, actionPanelIsOpen } from "./action-panel.js";
import { hasOtherWalletFunds } from "./other-wallet.js";
import { otherWalletCardHtml, otherWalletFound, onOtherWalletChange, lookForOtherWallet, showOtherWalletMove, OTHER_WALLET_TOAST } from "./other-wallet-screen.js";
import { loadOwnAddresses, ownAddressLabel } from "./own-addresses.js";
import { ownHistoryAmount } from "../shared/engine/history-amounts.js";
import { bindSwipeToHide } from "./swipe-hide.js";
import { startInlineRename, inlineRenameActive } from "./inline-rename.js";
import { spendingIndexTitle } from "../shared/engine/quantum.js";
import { kusdt, kusdtAccount, kusdtListedIndices } from "./kusdt.js";
import { isReceiveSwitchOn, setReceiveSwitch, noteFreshAddress } from "./bell.js";
import { KUSDT_LISTED_HIDE_MESSAGE, KUSDT_LISTED_ALERT_TITLE } from "../shared/ui/kusdt-wallet.js";

/** §11 (K-Desktop, KaPay iOS 3d126db): an address Manage kUSDT lists stays on Manage Addresses.
 *  True (and the alert shown) when hiding `index` is refused. */
function refuseHidingKusdtListed(index) {
  if (!kusdtListedIndices().has(Number(index))) return false;
  // K's panel, never the system alert (K audit 2026-12-08-5 L40)
  askInPanel({ title: KUSDT_LISTED_ALERT_TITLE, note: KUSDT_LISTED_HIDE_MESSAGE, choices: [{ title: "OK" }], cancel: false });
  return true;
}

// The quantum-safe shield (iOS bba1b1e): green while the address's key has never been on chain
// (receiving any number of times is fine); slashed once it has spent - orange when funds sit on it
// again, gray when empty.
const SHIELD = '<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.2 4 5.3v6.2c0 5 3.4 9.3 8 10.5 4.6-1.2 8-5.5 8-10.5V5.3Z" fill="currentColor"/></svg>';
const SHIELD_SLASH = '<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><defs><mask id="q-shield-cut"><rect width="24" height="24" fill="#fff"/><path d="M3.5 3.5 20.5 20.5" stroke="#000" stroke-width="5.4" stroke-linecap="round"/></mask></defs><path mask="url(#q-shield-cut)" d="M12 2.2 4 5.3v6.2c0 5 3.4 9.3 8 10.5 4.6-1.2 8-5.5 8-10.5V5.3Z" fill="currentColor"/><path d="M3.5 3.5 20.5 20.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
export function quantumShieldHtml(row) {
  if (!row?.quantum) return "";
  return row.spent
    ? `<span class="q-shield ${row.balanceSompi > 0n ? "q-funded" : "q-empty"}" role="img" aria-label="Key revealed by a spend" title="Key revealed by a spend">${SHIELD_SLASH}</span>`
    : '<span class="q-shield q-safe" role="img" aria-label="Quantum-safe" title="Quantum-safe">' + SHIELD + "</span>";
}

// --- The address card (K iOS 824a30bb ManagedAddressCard, owner 2026-11-26; K-Desktop d1d0d07) ---
// Drawn like the Total Balance card: the name and the ⋮, the Quantum Protected / Not Quantum
// Protected tag on its own line under the name (none for kUSDT; K iOS ad71d70b, owner 2026-11-30:
// beside the name it squeezed both), the balance large, its worth, Used / Unused large, then Copy, Send,
// Receive and Rename (no Rename on the Chatting Address), and "Tap to View History". The address
// itself isn't on the card: its history page shows it in full. Manage kUSDT draws the same card.

/** The quantum tag (K QuantumProtectionTag): green on a quantum address that never spent; orange on
 *  one whose key a spend revealed while funds sit on it; gray otherwise (a regular address too). */
export function quantumTagHtml({ quantum = false, spent = false, funded = false } = {}) {
  const protectedNow = quantum && !spent;
  const tone = protectedNow ? "safe" : quantum && spent && funded ? "warn" : "plain";
  return `<span class="quantum-tag ${tone}">${protectedNow ? "Quantum Protected" : "Not Quantum Protected"}</span>`;
}

const CARD_ICONS = {
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
  receive: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
  rename: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16.9 4.5a2.1 2.1 0 0 1 3 3L8.5 18.9 4 20l1.1-4.5Z"/></svg>',
  // Notifies / Silent (bell.fill / bell.slash)
  bell: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  bellSlash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.6A6 6 0 0 1 18 11v4M6 11v5l-1.5 2H17"/><path d="M10 20.5a2 2 0 0 0 4 0M3 3l18 18"/></svg>',
};
/** Whether a receive here rings (K iOS b2d6775c ReceiveNotifyTag, K-Desktop 0642315): a bell beside
 *  Used / Unused, slashed when the address's ⋮ switched it off. */
export function receiveNotifyTagHtml(on) {
  return `<span class="receive-notify-tag ${on ? "on" : "off"}" role="img" aria-label="${on ? "Receive notifications on" : "Receive notifications off"}">${on ? CARD_ICONS.bell : CARD_ICONS.bellSlash}${on ? "Notifies" : "Silent"}</span>`;
}

/** An address card's balance (K iOS 01f71184 ManagedAddressCardAmount, K-Desktop 14489c5 / caf31b5
 *  addressCardKasText): every decimal, but an empty address reads "0 KAS", and one whose balance
 *  isn't known "-- KAS", never 0. */
export function addressCardKasText(sompi) {
  if (sompi == null) return "-- KAS";
  let value;
  try { value = BigInt(sompi); } catch { return "-- KAS"; }
  return value === 0n ? "0 KAS" : `${groupedKas8(value)} KAS`;
}

/** Manage Addresses' Total Balance (K iOS 09c9e601 KaspaAddressBalanceCard parts, K-Desktop 6dfa609
 *  / caf31b5 addressListTotals): Chatting, Spending and Total in sompi. `rowSompis`: every revealed
 *  spending address, hidden ones too, null while unknown. One unknown address makes Spending
 *  unknown, and either part unknown the Total: a partial sum would read as the whole wallet. */
export function addressListTotals(chattingSompi, rowSompis = []) {
  let spending = 0n;
  for (const value of rowSompis) {
    if (value == null) { spending = null; break; }
    try { spending += BigInt(value); } catch { spending = null; break; }
  }
  const chatting = chattingSompi == null ? null : BigInt(chattingSompi);
  return { chatting, spending, total: chatting == null || spending == null ? null : chatting + spending };
}

const CHEVRON_SMALL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';

/**
 * One address's card.
 * @param {object} o
 * @param {string} o.attrs       the card's own attributes (what a click on it opens)
 * @param {string} o.name
 * @param {string} [o.tagHtml]   the quantum tag
 * @param {string} [o.menuAttr]  the ⋮'s attribute, when it has one
 * @param {string} o.amountHtml  the balance (escaped already)
 * @param {string} [o.worth]     its worth in your currency
 * @param {boolean|null|"checking"} [o.used]  Used / Unused, Checking while unknown
 * @param {string} [o.extraHtml] under Used: Contains username, KAS held with it
 * @param {string} [o.notifyTagHtml] beside Used / Unused: Notifies / Silent (K iOS b2d6775c)
 * @param {{action:string,title:string,icon:string,disabled?:boolean}[]} o.buttons
 * @param {boolean} [o.holds]     it holds a balance: then no Used / Unused, it's plainly used (K iOS 3ec67648)
 */
export function managedAddressCardHtml({ attrs, name, tagHtml = "", menuAttr = null, amountHtml, worth = "", used = null, extraHtml = "", notifyTagHtml = "", buttons, holds = false }) {
  // Used / Unused only on an empty address: one holding a balance is plainly used (K iOS 3ec67648,
  // owner 2026-12-06) - Manage Addresses and Manage kUSDT alike
  const usage = holds ? "" : used === true ? '<span class="ac-usage used">Used</span>' : used === false ? '<span class="ac-usage unused">Unused</span>' : '<span class="ac-usage checking">Checking</span>';
  return `
    <div class="managed-card" ${attrs} role="button" tabindex="0">
      <div class="ac-head"><span class="ac-name">${esc(name)}</span>${menuAttr ? `<button type="button" class="icon plain ac-menu" ${menuAttr} aria-label="More for ${esc(name)}">${SF.ellipsisV}</button>` : ""}</div>
      ${tagHtml ? `<div class="ac-tag-row">${tagHtml}</div>` : ""}
      <div class="ac-amount">${amountHtml}</div>
      ${worth ? `<div class="ac-worth">${esc(worth)}</div>` : ""}
      ${notifyTagHtml ? `<div class="ac-usage-row">${usage}${notifyTagHtml}</div>` : usage}
      ${extraHtml}
      <div class="ac-actions">${buttons.map((b) => `<button type="button" class="ac-action" data-card-action="${esc(b.action)}"${b.disabled ? " disabled" : ""}><span class="ac-action-circle">${CARD_ICONS[b.icon]}</span><span>${esc(b.title)}</span></button>`).join("")}</div>
      <div class="ac-history">Tap to View History${CHEVRON_SMALL}</div>
    </div>`;
}

// SF Symbols these screens use, drawn to match.
// shield.fill / circle.grid.2x2.fill: Address Visibility's two chains
const SHIELD_FILL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 4.5 5.5v6c0 4.8 3.2 8.9 7.5 10 4.3-1.1 7.5-5.2 7.5-10v-6Z" fill="currentColor"/></svg>';
const GRID_FILL = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="7.5" cy="7.5" r="3.6" fill="currentColor"/><circle cx="16.5" cy="7.5" r="3.6" fill="currentColor"/><circle cx="7.5" cy="16.5" r="3.6" fill="currentColor"/><circle cx="16.5" cy="16.5" r="3.6" fill="currentColor"/></svg>';

const SF = {
  // shield: Generate Quantum-Resistant Address
  shield: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2 5 6v5.4c0 4.4 3 8.2 7 9.4 4-1.2 7-5 7-9.4V6Z"/></svg>',
  // arrow.up.circle: Send to Chatting Address
  arrowUpCircle: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.2"/><path d="M12 16.5v-9M8 11l4-4 4 4"/></svg>',
  arrowUpFill: '<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M12 17V7.5M7.8 11.5L12 7.3l4.2 4.2" fill="none" stroke="var(--bg)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  // arrow.up.circle.fill on an accent capsule: a black disc with the arrow cut out in the accent.
  sendFill: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M12 17V7.5M7.8 11.5L12 7.3l4.2 4.2" fill="none" stroke="var(--kaspa)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  arrowDownFill: '<svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M12 7v9.5M7.8 12.5l4.2 4.2 4.2-4.2" fill="none" stroke="var(--bg)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  upRightSquare: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><path d="M9.5 14.5l6-6M10 8.5h5.5V14"/></svg>',
  cube: '<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l9 5v10l-9 5-9-5V7z" fill="currentColor"/><path d="M3 7l9 5 9-5M12 12v10" fill="none" stroke="var(--bg)" stroke-width="1.4"/></svg>',
  grid: '<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5" fill="currentColor"/><circle cx="9" cy="9" r="2" fill="var(--bg)"/><circle cx="15" cy="9" r="2" fill="var(--bg)"/><circle cx="9" cy="15" r="2" fill="var(--bg)"/><circle cx="15" cy="15" r="2" fill="var(--bg)"/></svg>',
  pencil: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/></svg>',
  merge: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3v4a6 6 0 0 0 6 6 6 6 0 0 1 6 6v2M18 3v4a6 6 0 0 1-3 5.2"/><path d="M3 6l3-3 3 3M15 6l3-3 3 3"/></svg>',
  keyFill: '<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5" fill="currentColor"/><circle cx="7.5" cy="15.5" r="1.8" fill="var(--panel)"/><path d="M11 12L20.5 2.5M16 7l3 3M18.3 4.7l2.2 2.2" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  number: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M10 3L8 21M16 3l-2 18M4 8.5h17M3 15.5h17"/></svg>',
  globe: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/></svg>',
  safari: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M16 8l-2.5 5.5L8 16l2.5-5.5z"/></svg>',
  person: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="4" width="19" height="16" rx="3"/><circle cx="8.5" cy="11" r="2.5"/><path d="M4.8 17c.7-1.8 2-2.7 3.7-2.7s3 .9 3.7 2.7M14.5 10h4.5M14.5 14h3"/></svg>',
  qrcode: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM17 17h4v4M21 14v1"/></svg>',
  plusCircle: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 7.5v9M7.5 12h9"/></svg>',
  magnifier: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg>',
  // arrow.clockwise / checklist (the top right's Discover Addresses and Address Visibility) and the
  // floating + (K iOS 824a30bb)
  discover: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/></svg>',
  checklistSmall: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 6 1.6 1.6L8 4.8M3.5 12l1.6 1.6L8 10.8M3.5 18l1.6 1.6L8 16.8M11 6.2h9.5M11 12.2h9.5M11 18.2h9.5"/></svg>',
  plus: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  checklist: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6.5l1.8 1.8L8.5 5M3.5 13.5l1.8 1.8 3.2-3.3M11.5 7h9M11.5 14h9M11.5 20h9"/></svg>',
  doc: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2.5"/><path d="M16 8V5.5A2.5 2.5 0 0 0 13.5 3h-8A2.5 2.5 0 0 0 3 5.5v8A2.5 2.5 0 0 0 5.5 16H8"/></svg>',
  star: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9L12 3z"/></svg>',
  starFill: '<svg width="11" height="11" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9L12 3z" fill="currentColor"/></svg>',
  // bell / bell.slash: an address's Received switch (K iOS b2d6775c)
  bell: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  bellSlash: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 5.6A6 6 0 0 1 18 11v4M6 11v5l-1.5 2H17"/><path d="M10 20.5a2 2 0 0 0 4 0M3 3l18 18"/></svg>',
  eyeSlash: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  ellipsis: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2.1" fill="currentColor"/><circle cx="12" cy="12" r="2.1" fill="currentColor"/><circle cx="19" cy="12" r="2.1" fill="currentColor"/></svg>',
  ellipsisV: '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="19" r="2" fill="currentColor"/></svg>',
  creditcard: '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 9.5h19M6 15h4"/></svg>',
  warning: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l10 18H2z" fill="currentColor"/><path d="M12 10v5" stroke="#000" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="18" r="1.1" fill="#000"/></svg>',
  seal: '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.4 1.8 3-.2.9 2.9 2.5 1.7-.9 2.8.9 2.8-2.5 1.7-.9 2.9-3-.2L12 22l-2.4-1.8-3 .2-.9-2.9-2.5-1.7.9-2.8-.9-2.8 2.5-1.7.9-2.9 3 .2z" fill="currentColor"/><path d="M8.5 12.2l2.4 2.4 4.6-4.8" fill="none" stroke="var(--bg)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  eyeSlashFill: '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
  chevronLeft: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  chevronRight: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>',
};

// --- shared formatting ------------------------------------------------------------------------

/** "Oct 1, 2026 at 3:04 PM" - iOS Date.FormatStyle(date: .abbreviated, time: .shortened). */
function txDate(ms) {
  const date = new Date(ms);
  const day = date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day} at ${time}`;
}

/** iOS feeText: four decimals from 0.001 KAS up, eight below. */
function feeText(sompi) {
  if (sompi == null) return "";
  const kas = Number(sompi) / 1e8;
  return `Fee ${kas >= 0.001 ? kas.toFixed(4) : kas.toFixed(8)} KAS`;
}

/** "1,234.5678 KAS": grouped, 0-4 decimals (iOS PortfolioFormat.kas). */
function kasAmountText(sompi) {
  return `${(Number(sompi) / 1e8).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 4 })} KAS`;
}

/** Middle truncation for a one-line monospaced id. */
function middle(text, keep = 12) {
  const value = String(text || "");
  return value.length > keep * 2 + 1 ? `${value.slice(0, keep)}…${value.slice(-keep)}` : value;
}

/** iOS SpendingAddressEntry.shortAddress: first 14 + "..." + last 6. */
function shortAddress(address) {
  const value = String(address || "");
  return value.length > 20 ? `${value.slice(0, 14)}...${value.slice(-6)}` : value;
}

// --- Transaction History, UTXOs, Usernames (shared by both detail screens) ------------------

function historyHtml(state) {
  if (!state.history && state.historyLoading) return '<div class="list-row center-row"><span class="spinner small-spin"></span></div>';
  const txs = state.history?.txs || [];
  if (!txs.length && state.history && !state.history.complete) {
    return '<div class="list-row stack-row"><span class="muted">Could not load transactions.</span><button class="link-button strong" id="history-retry">Try Again</button></div>';
  }
  if (!txs.length) return '<div class="list-row muted">No transactions yet.</div>';
  return txs.map((tx, i) => {
    const { direction, amountSompi, moved, breakdown } = historyRow(tx, state.address);
    const cls = direction === "out" ? "out" : direction === "in" ? "in" : "none";
    const changeLines = (breakdown?.change || []).map((line) => `<span class="ios-tx-change">${esc(moved
      ? `To ${line.label}`
      : `Change ${groupedKas8(line.sompi)} KAS to ${line.label}`)}</span>`).join("");
    return `
      <button class="list-row ios-tx" data-tx="${i}">
        <span class="ios-tx-icon ${cls}">${direction === "out" ? SF.arrowUpFill : SF.arrowDownFill}</span>
        <span class="tx-meta">
          <span class="ios-tx-title ${cls}">${direction === "out" ? (moved ? "Moved" : "Sent") : direction === "in" ? "Received" : "Transaction"}</span>
          ${changeLines}
          <span class="mono tiny muted">${esc(middle(tx.txid, 6))}</span>
          ${tx.time ? `<span class="tiny muted">${esc(txDate(tx.time))}</span>` : ""}
        </span>
        <span class="ios-tx-right">
          ${direction ? `<span class="ios-tx-amount ${cls}">${direction === "out" ? (moved ? "" : "-") : "+"}${esc(groupedKas8(amountSompi))} KAS</span>` : ""}
          ${tx.feeSompi != null ? `<span class="tiny muted">${esc(feeText(tx.feeSompi))}</span>` : ""}
        </span>
        <span class="accent">${SF.upRightSquare}</span>
      </button>`;
  }).join("");
}

/**
 * What a history row shows: Sent (what went to others), Moved (all of it to your own addresses) or
 * Received. A swap also spends the pool's coins, so an outgoing row counts only what left this
 * wallet (K iOS 961fc05a ownHistoryAmount, K-Desktop's engine/history-amounts.js); a swap that
 * paid you Kaspa reads Received.
 */
function historyRow(tx, address) {
  let direction = tx.direction;
  let amountSompi = tx.amountSompi;
  let breakdown = direction === "out" ? outgoingBreakdown(tx, address) : null;
  if (breakdown) {
    const own = ownHistoryAmount(tx.flows, address, {
      toOthers: breakdown.toOthers,
      ownChange: breakdown.changeTotal,
      isOwnAddress: (other) => ownAddressLabel(other) != null,
    });
    if (own?.isOutgoing) breakdown = { ...breakdown, toOthers: own.amountSompi };
    else if (own) { direction = "in"; amountSompi = own.amountSompi; breakdown = null; }
  }
  const moved = Boolean(breakdown) && breakdown.toOthers === 0n && breakdown.changeTotal > 0n;
  if (breakdown) amountSompi = moved ? breakdown.changeTotal : breakdown.toOthers;
  return { direction, amountSompi, moved, breakdown };
}

/**
 * Where an outgoing transaction's Kaspa went, by owner (K iOS b0f0a4e6 / 800dcb75): to other
 * people, and to this wallet's other addresses (the change, by label, in output order), so a Sent
 * row adds up - an address that got 10 and sent 1 shows where the 8.99 of change went.
 */
function outgoingBreakdown(tx, address) {
  const self = String(address || "").toLowerCase();
  let toOthers = 0n;
  const change = [];
  for (const output of tx.paidTo || []) {
    const to = String(output.address || "").toLowerCase();
    if (!to || to === self) continue;
    const label = ownAddressLabel(to);
    if (!label) { toOthers += output.sompi; continue; }
    const line = change.find((c) => c.label === label);
    if (line) line.sompi += output.sompi; else change.push({ label, sompi: output.sompi });
  }
  return { toOthers, change, changeTotal: change.reduce((sum, c) => sum + c.sompi, 0n) };
}

/** What a transaction's panel says over its choices (K iOS 4b37172c TransactionActionsPanel.note):
 *  "Sent 5 KAS on <date>" and its ID, or its ID alone. */
export function transactionPanelNote(tx) {
  const summary = tx.direction ? `${tx.direction === "out" ? "Sent" : "Received"} ${kasAmountText(tx.amountSompi)}${tx.time ? ` on ${txDate(tx.time)}` : ""}` : "";
  return summary ? `${summary}\n${tx.txid}` : String(tx.txid);
}

// iOS transactionActionsPanel (K 4b37172c; the half sheet TransactionActionsSheet before): Open in
// Explorer, in the panel in the middle, Cancel last. Add to Portfolio went with Portfolio (owner,
// 2026-12-13).
function showTransactionSheet(tx) {
  askInPanel({
    title: "Transaction",
    note: transactionPanelNote(tx),
    choices: [{
      title: "Open in Explorer",
      hint: "Opens this transaction on the block explorer.",
      icon: SF.safari,
      action: () => window.open(wallet.explorerTxUrl(tx.txid), "_blank", "noopener"),
    }],
  });
}

function utxosHtml(state, compoundFooter) {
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
          <button class="icon plain accent" data-rename-utxo="${i}" aria-label="Rename UTXO">${SF.pencil}</button>
        </div>`;
    }).join("");
  }
  const compound = coins && coins.length > 1 ? `
    <div class="glass list"><button class="list-row strong accent-row" id="compound">${SF.merge}<span>Compound UTXOs</span></button></div>
    <p class="form-footer">${esc(compoundFooter)}</p>` : "";
  return `${compound}<div class="glass list">${body}</div>`;
}

function bindTabsContent(state, { address, repaint, reloadHistory, reloadCoins, onCompound }) {
  for (const row of app.querySelectorAll("[data-tx]")) row.onclick = () => {
    const tx = state.history.txs[Number(row.dataset.tx)];
    // the panel's summary uses the row's own figure
    const { direction, amountSompi } = historyRow(tx, address);
    showTransactionSheet({ ...tx, direction, amountSompi });
  };
  const historyRetry = $("#history-retry");
  if (historyRetry) historyRetry.onclick = reloadHistory;
  const coinsRetry = $("#coins-retry");
  if (coinsRetry) coinsRetry.onclick = reloadCoins;
  const compound = $("#compound");
  if (compound) compound.onclick = onCompound;
  for (const button of app.querySelectorAll("[data-rename-utxo]")) {
    const coin = state.coins[Number(button.dataset.renameUtxo)];
    button.onclick = () => showAlert({
      title: "Rename UTXO",
      field: { placeholder: "Name", value: state.labels?.[coin.key] || "" },
      confirmLabel: "Save",
      cancelLabel: "Cancel",
      onConfirm: async (value) => { state.labels = await wallet.setUtxoLabel(address, coin.key, value); repaint(); },
    });
  }
}

/** A balance that couldn't be read (KaPay iOS 0799cec `.unreadable`): said so, with Try Again
 *  (#balance-retry) - never 0 KAS, which would say the address is empty. */
export function unreadableBalanceHtml(className = "") {
  return `<div class="ios-balance unreadable-balance ${className}">
    <span class="muted small center-text">Couldn't load the coins at this address</span>
    <button class="link-button strong" id="balance-retry">Try Again</button>
  </div>`;
}

// slider.horizontal.3: the floating Address Actions button (K iOS ManageAddressesView)
const SLIDERS = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M3 6h9M16 6h5M3 12h3M10 12h11M3 18h11M18 18h3"/><circle cx="14" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/></svg>';

/** The newest 25 of a history read, shown while the rest comes, unless a list is showing by now. */
export function showFirstHistory(state, first, repaintIfHere) {
  if (state.history?.txs?.length) return;
  state.history = first;
  repaintIfHere();
}

/** What a history page shows after a read (K iOS 9e6d97bf): the read when it came back; a failed
 *  read keeps what is shown (the last list, or the first 25), marked incomplete. */
export function historyAfterRead(shown, result) {
  if (result) return result;
  return { txs: shown?.txs || [], complete: false };
}

function loaders(state, address, repaintIfHere) {
  const loadHistory = () => {
    state.historyLoading = true;
    // the last list read for this address, drawn at once while a fresh read runs (K iOS 9e6d97bf)
    if (!state.history?.txs?.length) state.history = wallet.rememberedHistory(address);
    repaintIfHere();
    Promise.all([wallet.readHistory(address, { shown: Boolean(state.history?.txs?.length), onFirst: (first) => showFirstHistory(state, first, repaintIfHere) }), loadOwnAddresses().catch(() => false)])
      .then(([result]) => { state.history = historyAfterRead(state.history, result); })
      .catch(() => { state.history = historyAfterRead(state.history, null); })
      .finally(() => { state.historyLoading = false; repaintIfHere(); });
  };
  const loadCoins = () => {
    state.coinsLoading = true;
    state.coinsError = "";
    repaintIfHere();
    wallet.utxos(address)
      .then((coins) => { state.coins = coins; })
      .catch((error) => { state.coinsError = String(error?.message || error); })
      .finally(() => { state.coinsLoading = false; repaintIfHere(); });
  };
  return { loadHistory, loadCoins };
}

// The Usernames page of every address screen (K iOS 518fdc8c): the .kachat names it holds.
function kachatTabHtml(state) {
  state.kachatTab = addressDomainsTab({ address: state.address, repaint: state.repaint });
  return state.kachatTab.html;
}

/** After a render: the Usernames page's names, and a name's detail coming back to this screen. */
function bindKachatTab(state, back) {
  if (state.tab === "domains") state.kachatTab?.bind(app, back);
}

// K iOS PageCycleBar (518fdc8c): History / UTXOs / Usernames on the cycle button.
function addressTabsHtml(current) {
  return pageCycleHtml([["history", "History"], ["utxos", "UTXOs"], ["domains", "Usernames"]], current, { className: "address-tabs" });
}

function addressTabContent(state, compoundFooter) {
  if (state.tab === "history") return `<div class="glass list">${historyHtml(state)}</div>`;
  if (state.tab === "utxos") return utxosHtml(state, compoundFooter);
  return kachatTabHtml(state);
}

// --- keys -------------------------------------------------------------------------------------

// iOS ChattingAddressPrivateKeyView / SpendingAddressPrivateKeyView: the warning, tap to reveal
// for seven seconds, Copy Private Key Hex (clipboard cleared after 30 s).
async function showPrivateKey({ title, source, address, onBack }) {
  let value = "Unavailable";
  // this page's address: another account's key (switched in another window) is never shown here
  try { value = await wallet.privateKeyHex(source, { fromAddress: address }); } catch { /* shown as Unavailable */ }
  let revealed = false;
  let timer = null;
  const paint = () => {
    render(`
      ${navHeader({ title, backLabel: "Close" })}
      <section class="screen key-screen">
        <div class="callout warn">
          <div class="callout-title">${SF.warning}<span>Security Warning</span></div>
          <p>Anyone with this address's private key can spend its funds. Never share it with anyone.</p>
        </div>
        ${revealed ? `
          <div class="glass key-box mono">${esc(value)}</div>
          <button class="with-icon soft" id="copy-key">${SF.doc}<span>Copy Private Key Hex</span></button>`
          : `<button class="reveal-box" id="reveal">${SF.eyeSlashFill}<span>Tap to reveal private key</span></button>`}
      </section>`, "key");
    $("#back").onclick = () => { clearTimeout(timer); onBack(); };
    const reveal = $("#reveal");
    if (reveal) reveal.onclick = () => {
      revealed = true;
      paint();
      // only this screen is hidden again: another address's key screen opened since then is left alone
      const shown = $(".key-box");
      clearTimeout(timer);
      timer = setTimeout(() => { revealed = false; if (shown?.isConnected) paint(); }, 7000);
    };
    const copy = $("#copy-key");
    if (copy) copy.onclick = () => copySecret(value, "Private key copied. Clipboard will clear in 30s.");
  };
  paint();
}

function gatePrivateKey({ title, source, address, onBack }) {
  passwordGate({
    title,
    message: "Enter your wallet password to view this address's private key.",
    verify: (password) => vault.verifyPassword(password),
    onBack,
    onUnlocked: () => showPrivateKey({ title, source, address, onBack }),
  });
}

// iOS AddressPublicKeyView. `value`: the key when it's known already; else derived for this source.
export async function showPublicKey({ source = null, address, value = null, note = "This is the public half of this address. It cannot spend anything.", onBack }) {
  if (value == null && source) {
    try { value = await wallet.publicKeyHex(source, { fromAddress: address }); } catch { /* fallback text */ }
  }
  render(`
    ${navHeader({ title: "Public Key", backLabel: "Close" })}
    <section class="screen key-screen">
      <div class="callout safe">
        <div class="callout-title">${SF.seal}<span>Safe to share</span></div>
        <p>${esc(note)}</p>
      </div>
      ${value ? `<div class="glass key-box mono selectable">${esc(value)}</div>
        <button class="with-icon soft" id="copy-key">${SF.doc}<span>Copy Public Key</span></button>`
        : '<p class="muted">This address does not carry a public key.</p>'}
    </section>`, "key");
  $("#back").onclick = onBack;
  const copy = $("#copy-key");
  if (copy) copy.onclick = () => copyText(value, "Public key");
}

// The options button at the top right of every address page, and the one sheet it opens (iOS
// AddressOptionsButton, AddressActionsSheet, KaPay iOS 2da5f4b): the chatting address and each
// spending address.
export function addressOptionsButtonHtml() {
  return `<div class="nav-right bar-circles"><button class="bar-circle" id="address-options" aria-label="Address Actions" title="Address Actions">${SF.ellipsis}</button></div>`;
}

/** A sheet's rows as the action panel's choices (K iOS e36493c5: New Address, an address card's ⋮ and
 *  the options on every address page open in the panel beside them): the title, its icon, the line
 *  under it. */
export function panelItems(rows) {
  return rows.map((row) => ({ title: row.label, hint: row.subtitle || "", icon: row.icon, action: row.onClick, disabled: Boolean(row.disabled), tint: row.danger ? "danger" : row.tint || null }));
}
/** `rows` (showSheet's shape) in the panel beside `anchor`: under it near the top, over it lower down. */
export function showMenuPanel(anchor, { label, rows, align = "end" }) {
  openActionPanel(anchor, { label, align, below: "auto", items: () => panelItems(rows) });
}

/**
 * @param {object} opts
 * @param {string} opts.address
 * @param {Element} [opts.anchor]          the button it opens beside (the page's ⋮)
 * @param {Function} [opts.onViewPrivateKey] left out where the app doesn't hold the key
 * @param {Function} [opts.onViewPublicKey]  left out on a quantum-safe address: its key stays hidden until it spends
 * @param {object[]} [opts.extraRows]
 */
export function showAddressActions({ address, anchor = document.getElementById("address-options"), onViewPrivateKey = null, onViewPublicKey = null, extraRows = [] }) {
  showMenuPanel(anchor, {
    label: "Address Actions",
    rows: [
      ...(onViewPrivateKey ? [{ label: "View Private Key", subtitle: "The key that spends this address. Never share it.", icon: SF.keyFill, onClick: onViewPrivateKey }] : []),
      ...(onViewPublicKey ? [{ label: "View Public Key", subtitle: "The public half of this address, for anyone who asks for it.", icon: SF.number, onClick: onViewPublicKey }] : []),
      { label: "View in Explorer", subtitle: "Opens this address on your chosen block explorer.", icon: SF.globe, onClick: () => window.open(wallet.explorerAddressUrl(address), "_blank", "noopener") },
      ...extraRows,
    ],
  });
}

// --- Chatting address: iOS ChattingAddressManageView ----------------------------------------

/**
 * @param {object} opts
 * @param {string} opts.address        the chatting address
 * @param {Function} opts.onBack
 * @param {Function} [opts.onChangeIdentity] imported accounts: Change Chatting Address
 * @param {boolean} [opts.showsSendReceive] false from Manage Addresses, whose card has them (K iOS
 *                                    824a30bb); a notification's page keeps them
 */
export function showManageAddress(opts) {
  const source = { kind: "main" };
  const showsSendReceive = opts.showsSendReceive !== false;
  const state = { tab: "history", history: null, historyLoading: false, coins: null, coinsLoading: false, coinsError: "", labels: {}, address: opts.address };
  const back = () => paint();
  const here = () => app.dataset.screen === "manage-chat";
  const repaintIfHere = () => { if (here()) paint(); };
  state.repaint = repaintIfHere;
  const { loadHistory, loadCoins } = loaders(state, opts.address, repaintIfHere);
  // the wallet's known balance; the sum of the coins only while that's unknown, so it never sits at
  // 0 while they load (KaPay iOS 3d126db)
  const balance = () => state.known ?? (state.coins ? state.coins.reduce((sum, c) => sum + c.amount, 0n) : null);
  vault.readAccounts().then((view) => wallet.cachedBalances(view.activeAccountId)).then((known) => {
    if (known?.main != null && state.known == null) { state.known = BigInt(known.main); repaintIfHere(); }
  }).catch(() => {});

  const openSend = (compound = false) => showSend({
    // an address's own page sends from that address, no From choice (iOS 7a8102b)
    source, fromAddress: opts.address, compound, lockedSource: true, navTitle: compound ? "Compound UTXOs" : "Send Kaspa",
    feeFooter: "If the network is busy, Fast or Priority pays a higher fee to help your withdrawal confirm sooner. Tap the fee amount to set a custom fee.",
    onClose: () => { paint(); loadHistory(); loadCoins(); },
  });

  const addressActions = () => showAddressActions({
    address: opts.address,
    onViewPrivateKey: () => gatePrivateKey({ title: "Chatting Address", source, address: opts.address, onBack: back }),
    onViewPublicKey: () => showPublicKey({ source, address: opts.address, note: "This is the public half of your chatting address. It identifies you and cannot spend anything.", onBack: back }),
    // The extension's home for the picker iOS shows in its Welcome Guide after an import.
    extraRows: opts.onChangeIdentity ? [{ label: "Change Chatting Address", subtitle: "Pick another address of this seed that already holds your identity.", icon: SF.person, onClick: () => showChattingAddressPicker({ onBack: back, onChanged: opts.onChangeIdentity }) }] : [],
  });

  function paint() {
    const total = balance();
    // its coins couldn't be read: no balance and no Send (KaPay iOS 0799cec)
    const unreadable = total == null && Boolean(state.coinsError) && !state.coinsLoading;
    const scroll = app.querySelector(".manage-scroll")?.scrollTop || 0;
    render(`
      <header class="navbar">
        <button class="nav-back" id="back" aria-label="Back">${ICONS.back}<span>Back</span></button>
        <div class="nav-title">Chatting Address</div>
        ${addressOptionsButtonHtml()}
      </header>
      <div class="manage-scroll">
        ${unreadable ? unreadableBalanceHtml() : balanceCardHtml({ label: "Chatting Address", sompi: total, fiatText: fiatTextFor(total, repaintIfHere), address: opts.address })}
        ${addressTabsHtml(state.tab)}
        ${addressTabContent(state, "Combines all UTXOs at this address into a single one, to reduce the number of inputs a future send needs.")}
      </div>
      ${showsSendReceive ? `<div class="ios-bottom-bar">
        <button class="ios-capsule with-icon" id="receive">${SF.qrcode}<span>Receive</span></button>
        <button class="ios-capsule with-icon" id="send" ${total === 0n || unreadable ? "disabled" : ""}>${SF.sendFill}<span>Send</span></button>
      </div>` : ""}`, "manage-chat");
    bindKachatTab(state, back);
    remember(() => paint());
    const scroller = app.querySelector(".manage-scroll");
    if (scroller) scroller.scrollTop = scroll;
    $("#back").onclick = opts.onBack;
    for (const tab of app.querySelectorAll("[data-tab]")) tab.onclick = () => { state.tab = tab.dataset.tab; paint(); };
    $("#address-options").onclick = addressActions;
    const receive = $("#receive");
    if (receive) receive.onclick = () => showQr({
      heading: "Chatting Address", address: opts.address, balanceSompi: total, backLabel: "Close", onBack: back,
      privacy: RECEIVE_NOTES.chatting, notes: [RECEIVE_NOTES.kaspaAndKusdt, RECEIVE_NOTES.chattingUse],
    });
    const send = $("#send");
    if (send) send.onclick = () => openSend(false);
    const balanceRetry = $("#balance-retry");
    if (balanceRetry) balanceRetry.onclick = loadCoins;
    bindTabsContent(state, { address: opts.address, repaint: paint, reloadHistory: loadHistory, reloadCoins: loadCoins, onCompound: () => openSend(true) });
  }

  paint();
  wallet.utxoLabels(opts.address).then((labels) => { state.labels = labels; repaintIfHere(); });
  loadHistory();
  loadCoins();
}

// --- Spending addresses: iOS ManageAddressesView -----------------------------------------------

// paints instantly next time (iOS kachat_spending_entries_cache) - the list carries its accountId, and
// is only painted for that account (audit 2026-12-05 C4: never another account's rows to rename or hide)
let listSnapshot = null;
const snapshotFor = (accountId) => (listSnapshot && accountId && listSnapshot.accountId === accountId ? listSnapshot : null);
const domainOwners = new Map(); // address -> holds a .kachat name

function displayLabel(row) { return row.label; }

// Under the chatting address (iOS 245a5d2; no "primary" - the send screen's From picks the
// address): unused ones first, newest first, so a freshly generated address lands right under the
// Chatting Address, then the used ones in number order (KaPay iOS 59593af). One still being checked
// counts as unused until its check says otherwise.
function sortRows(rows, usedMap) {
  const isUsed = (row) => row.balanceSompi > 0n || usedMap.get(row.address) === true;
  return [...rows].sort((a, b) => {
    const aUsed = isUsed(a);
    const bUsed = isUsed(b);
    if (aUsed !== bUsed) return aUsed ? 1 : -1;
    return aUsed ? a.index - b.index : b.index - a.index;
  });
}

/** The Total Balance card with what makes it up under a divider (K iOS 09c9e601, K-Desktop 6dfa609
 *  "Manage Addresses' total shows Chatting / Spending"): "--" for any part not known (caf31b5). */
function totalBalanceCardHtml({ totals, loading = false, fiatText = "" }) {
  const part = (sompi) => (sompi == null ? "--" : `${wallet.formatKas(sompi, 8)} KAS`);
  const amount = totals.total != null ? `${esc(groupedKas(totals.total))} KAS` : loading ? '<span class="spinner small-spin"></span>' : "-- KAS";
  return `
    <div class="bal-card">
      <div class="bal-card-label">Total Balance</div>
      <div class="bal-card-amount">${amount}</div>
      ${fiatText ? `<div class="bal-card-detail">${esc(fiatText)}</div>` : ""}
      <div class="wallet-balance-parts bal-card-parts">
        <div><span class="muted tiny">Chatting</span><span class="strong small mono-digits">${esc(part(totals.chatting))}</span></div>
        <div><span class="muted tiny">Spending</span><span class="strong small mono-digits">${esc(part(totals.spending))}</span></div>
      </div>
    </div>`;
}

export function showManageAddresses({ onBack, onChangeIdentity = null }) {
  // the chatting address leads the list (iOS 6333dd3): { address, balance }
  const snapshot = snapshotFor(shownAccount().id);
  if (!snapshot) listSnapshot = null;
  const state = { list: snapshot, loading: !snapshot, used: new Map(), busy: null, discovery: null, summary: "", error: "", chatting: null, allTotal: null };
  const back = () => { paint(); load(); };
  const here = () => app.dataset.screen === "manage-list";
  let actionsSheet = null;

  const visibleRows = () => (state.list?.rows || []).filter((r) => !r.hidden);

  const load = async () => {
    try {
      state.list = await wallet.spendingList();
      // §11: an address Manage kUSDT lists that was hidden comes back (K-Desktop reshowListedHidden)
      const listed = kusdtListedIndices();
      const comeBack = state.list.rows.filter((r) => r.hidden && listed.has(r.index));
      if (comeBack.length) {
        for (const r of comeBack) { try { await wallet.setSpendingHidden(r.index, false); } catch { /* stays hidden */ } }
        state.list = await wallet.spendingList();
      }
      listSnapshot = state.list;
      state.error = "";
      try {
        const main = (await wallet.cachedAddresses((await vault.readAccounts()).activeAccountId))?.main || null;
        if (main) {
          try {
            const balances = await wallet.balancesFor([main]);
            state.chatting = { address: main, balance: balances[main] ?? 0n };
          } catch {
            // unread, not 0 (KaPay iOS 0799cec): the last figure known (KaPay iOS 2da5f4b), else
            // the card says so; a balance read before stays
            const known = (await wallet.cachedBalances(state.list.accountId))?.main ?? null;
            if (state.chatting?.address !== main || state.chatting.balance == null) state.chatting = { address: main, balance: known };
          }
        }
      } catch { /* no chatting card */ }
    } catch (error) {
      state.error = error.message;
    }
    state.loading = false;
    if (here()) paint();
    probeUsed().then(tidyOnce).catch(() => {});
    probeDomains();
    probeChatting();
    probeQuantumSpent();
  };

  // The chain's word on each quantum-safe row, for spends made on another device or before a
  // restore (a spent mark is permanent), one row at a time as iOS does.
  const probeQuantumSpent = async () => {
    for (const row of state.list?.rows || []) {
      if (!row.quantum || row.spent) continue;
      if ((await wallet.quantumSpentState(row.address, state.list?.accountId)) !== true) continue;
      row.spent = true;
      if (here()) paint();
    }
  };

  // iOS: funded rows are used; the rest use what is known, then transactions-count 8 at a time,
  // lowest index first.
  const probeUsed = async () => {
    const rows = [...(state.list?.rows || [])].sort((a, b) => a.index - b.index);
    const queue = [];
    for (const row of rows) {
      if (row.balanceSompi > 0n) { state.used.set(row.address, true); continue; }
      const known = await wallet.knownUsedState(row.address);
      if (known != null) state.used.set(row.address, known); else if (!row.hidden) queue.push(row);
    }
    if (here()) paint();
    const worker = async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        const used = await wallet.addressUsed(row.address);
        state.used.set(row.address, used == null ? "checking" : used);
        if (here()) paint();
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
  };

  // Once per account (K iOS 46bde0ad hideEmptyUsedAddressesOnce, owner 2026-12-01): the empty used
  // addresses K listed by itself are hidden. Only from a live list, with every .kachat lookup answered
  // and kUSDT's addresses known: a name or kUSDT holder is never tidied away.
  const tidyOnce = async () => {
    const list = state.list;
    if (!list?.live || state.error || list.state?.tidied) return;
    if (kusdtAccount() !== state.chatting?.address || !kusdt().lastRefreshed) return;
    const shown = list.rows.filter((r) => !r.hidden);
    const registry = kachatRegistry();
    const names = registry ? await registry.readOwnersOfNames(shown.map((r) => r.address)) : { owners: new Set(), complete: true };
    if (!names.complete) return;
    const held = new Set([...names.owners].map((a) => String(a).toLowerCase()));
    const keep = new Set([...kusdtListedIndices()].map(Number));
    for (const row of shown) if (held.has(row.address.toLowerCase())) keep.add(row.index);
    const rows = list.rows.map((r) => ({ index: r.index, balanceSompi: r.balanceSompi, used: usedOf(r) }));
    if (!(await wallet.tidyEmptyUsedOnce(list.accountId, rows, keep))) return;
    const fresh = await wallet.spendingList().catch(() => null);
    if (!fresh || fresh.accountId !== list.accountId) return;
    state.list = fresh;
    listSnapshot = fresh;
    if (here()) paint();
  };

  // the chatting address's Used tag (its Contains username tag comes with probeDomains)
  const probeChatting = async () => {
    const address = state.chatting?.address;
    if (!address) return;
    if (state.chatting?.balance > 0n) state.used.set(address, true);
    else if (!state.used.has(address)) {
      const used = (await wallet.knownUsedState(address)) ?? (await wallet.addressUsed(address).catch(() => null));
      if (used != null) state.used.set(address, used);
    }
    if (here()) paint();
  };

  const probeDomains = async () => {
    // the addresses holding a .kachat name (K iOS 518fdc8c: the only name service), and the ones K hid
    // by itself: one that holds a username now comes back (K iOS 47463893, K-Desktop 65c3ef9)
    const list = state.list;
    const autoHidden = new Set((list?.state?.autoHidden || []).map(Number));
    const autoRows = (list?.rows || []).filter((r) => r.hidden && autoHidden.has(r.index));
    let back = [];
    try {
      const owners = await kachatRegistry()?.ownersOfNames([...visibleRows().map((r) => r.address), ...autoRows.map((r) => r.address), ...(state.chatting?.address ? [state.chatting.address] : [])]);
      const lowered = new Set([...(owners || [])].map((a) => String(a).toLowerCase()));
      for (const address of owners || []) domainOwners.set(address, true);
      const named = autoRows.filter((r) => lowered.has(r.address.toLowerCase())).map((r) => r.index);
      if (named.length && state.list === list) back = await wallet.releaseAutoHiddenNamed(list.accountId, named);
    } catch { /* not tagged */ }
    if (back.length && here()) { load(); return; }
    if (here()) paint();
  };

  const usedOf = (row) => {
    const used = row.balanceSompi > 0n ? true : state.used.get(row.address);
    return used === true || used === false ? used : null;
  };

  // Each address's own Received switch (K iOS b2d6775c receiveSwitchRow, K-Desktop 0642315
  // receiveSwitchOption), kept for the account by its chatting address. Only the ping - the bell's
  // red dot here, and the receive isn't listed in Notifications either (K iOS 46bde0ad, e99cde40).
  const main = () => state.chatting?.address || null;
  const receiveSwitchRow = (address, { isChatting = false } = {}) => {
    const on = isReceiveSwitchOn(main(), address);
    return {
      label: on ? "Turn Off Notifications" : "Turn On Notifications",
      subtitle: on
        ? (isChatting
          ? "Stops the bell's red dot when Kaspa is sent to this address outside a chat. It isn't listed in Notifications either."
          : "Stops the bell's red dot when Kaspa arrives on this address. It isn't listed in Notifications either.")
        : "Notifies you when Kaspa arrives on this address.",
      icon: on ? SF.bellSlash : SF.bell,
      onClick: () => {
        // the account on screen only: another window may have switched it meanwhile
        if (!main()) return;
        setReceiveSwitch(main(), address, !on);
        if (here()) paint();
      },
    };
  };
  const notifyTag = (address) => receiveNotifyTagHtml(isReceiveSwitchOn(main(), address));

  // The ⋮ keeps Send to Chatting Address and Hide (K iOS 824a30bb): Copy, Send, Receive and Rename
  // are the card's buttons; its Received switch between them (K iOS b2d6775c).
  const rowActions = (row, anchor) => {
    showMenuPanel(anchor, {
      label: displayLabel(row),
      rows: [
        // Send Kaspa from this address with the Chatting Address already the recipient (KaPay iOS
        // 17bda71); nothing to send from an empty one
        ...(state.chatting?.address ? [{
          label: "Send to Chatting Address", subtitle: "Moves Kaspa from this address to your Chatting Address.", icon: SF.arrowUpCircle,
          disabled: !(row.balanceSompi > 0n),
          onClick: () => showSend({
            source: { kind: "spending", index: row.index }, fromAddress: row.address, lockedSource: true, navTitle: "Send Kaspa",
            recipient: state.chatting.address,
            onClose: () => back(),
          }),
        }] : []),
        ...(main() ? [receiveSwitchRow(row.address)] : []),
        { label: "Hide Address", subtitle: "Removes it from this list. Re-enable it in Address Visibility.", icon: SF.eyeSlash, tint: "orange", onClick: () => hideAddress(row) },
      ],
    });
  };
  // The Chatting Address's ⋮: only its Received switch (K iOS b2d6775c chattingActionsSheet; it
  // can't be hidden or sent to itself).
  const chattingActions = (anchor) => {
    const address = state.chatting?.address;
    if (!address) return;
    showMenuPanel(anchor, { label: "Chatting Address", rows: [receiveSwitchRow(address, { isChatting: true })] });
  };
  /** A card's own buttons: Copy, Send, Receive, Rename. */
  const cardAction = (row, action) => {
    if (action === "copy") { copyText(row.address); noteGivenOut(row.index); }
    else if (action === "send" && row.balanceSompi > 0n) {
      showSend({ source: { kind: "spending", index: row.index }, fromAddress: row.address, lockedSource: true, navTitle: "Send Kaspa", onClose: () => back() });
    } else if (action === "receive") spendingReceive({ label: displayLabel(row), address: row.address, index: row.index, onBack: back });
    else if (action === "rename") renameAddress(row);
  };
  const chattingAction = (action) => {
    const address = state.chatting?.address;
    if (!address) return;
    if (action === "copy") copyText(address);
    else if (action === "send" && state.chatting.balance > 0n) {
      showSend({ source: { kind: "main" }, fromAddress: address, lockedSource: true, navTitle: "Send Kaspa", onClose: () => back() });
    } else if (action === "receive") {
      showQr({
        heading: "Chatting Address", address, balanceSompi: state.chatting.balance, backLabel: "Close", onBack: back,
        privacy: RECEIVE_NOTES.chatting, notes: [RECEIVE_NOTES.kaspaAndKusdt, RECEIVE_NOTES.chattingUse],
      });
    }
  };

  // In place, no pop-up (K iOS b49a021d InlineRename, K-Desktop 6b42f14): the card's name becomes a
  // field starting from the address's own label (empty when it has none), saved when it ends; empty
  // goes back to "Address #n".
  const renameAddress = (row) => startInlineRename(app.querySelector(`[data-open="${row.index}"]`), {
    key: `spending:${row.index}`,
    current: row.customLabel || "",
    placeholder: spendingIndexTitle(row.index),
    onChange: async (value) => {
      const text = String(value).trim();
      // shown at once; the reload below brings what was saved
      row.customLabel = text;
      row.label = text || spendingIndexTitle(row.index);
      try { await wallet.setSpendingLabel(row.index, text); } catch (error) { toast(error.message); }
      load();
    },
    onDone: () => paint(),
  });

  const hideAddress = async (row) => {
    if (refuseHidingKusdtListed(row.index)) { paint(); return; }
    try {
      // The balance is checked again on chain before hiding (iOS setSpendingAddressHidden).
      await wallet.setSpendingHidden(row.index, true);
      toast("Address hidden. Re-enable it in Address Visibility.");
      load();
    } catch (error) {
      toast(error?.message === SWITCHED_ELSEWHERE ? SWITCHED_ELSEWHERE : "This address can't be hidden.");
    }
  };

  // Address Actions, a pill at the bottom centre (K iOS 5.6 47463893, owner 2026-12-17; a + in the corner before): which
  // kind of address, saying plainly that kUSDT can't go to or from a quantum-protected one, then tidying the list and
  // Address Visibility. Discover Addresses is the button at the top right.
  const openNewAddress = () => {
    openActionPanel($("#new-address"), {
      label: "Address Actions",
      warning: "kUSDT can't be sent to or received on a quantum-protected address.",
      items: () => [
        { title: "Regular Address", hint: "Works with everything: Kaspa and kUSDT.", icon: SF.plusCircle, action: () => generate({ quantum: false }) },
        { title: "Quantum-Protected Address", hint: "Keeps its key hidden until it spends. Kaspa only.", icon: SF.shield, action: () => generate({ quantum: true }) },
        // the once-per-account tidy, on demand (K iOS 01fb2214, K-Desktop 46afccf)
        { title: "Hide Empty Used Addresses", hint: "Takes every used address with nothing on it off this list.", icon: SF.eyeSlash, startsGroup: true, action: () => hideEmptyNow() },
        { title: "Address Visibility", hint: "Choose which addresses show on this list.", icon: SF.checklistSmall, disabled: Boolean(state.discovery), action: () => showVisibility({ onBack: back }) },
      ],
    });
  };

  // Hide Empty Used Addresses (K iOS 5.6 01fb2214; K-Desktop 46afccf hideEmptyUsedNow): every used address
  // on the list that holds nothing, at once. Kept: one holding Kaspa (a node's answer now, not the list's),
  // kUSDT or a username, one whose use or balance isn't known yet, and the primary. Address Visibility
  // brings any back.
  let hidingEmpty = false;
  const hideEmptyNow = async () => {
    const list = state.list;
    if (hidingEmpty || !list?.accountId) return;
    hidingEmpty = true;
    try {
      const shown = list.rows.filter((r) => !r.hidden);
      const known = (r) => typeof usedOf(r) === "boolean" && r.balanceSompi != null;
      const checking = shown.some((r) => !known(r));
      const keep = new Set([...kusdtListedIndices()].map(Number));
      if (Number.isInteger(list.state?.activeIndex)) keep.add(list.state.activeIndex);
      let targets = shown.filter((r) => known(r) && usedOf(r) === true && BigInt(r.balanceSompi) === 0n && !keep.has(r.index));
      if (targets.length) {
        let balances = null;
        let names = null;
        try {
          balances = await wallet.balancesFor(targets.map((r) => r.address));
          const registry = kachatRegistry();
          names = registry ? await registry.readOwnersOfNames(targets.map((r) => r.address)) : { owners: new Set(), complete: true };
        } catch { balances = null; }
        if (state.list?.accountId !== list.accountId) return;
        if (!balances || !names?.complete) { toast("Couldn't reach the network. Try again in a moment."); return; }
        const held = new Set([...names.owners].map((a) => String(a).toLowerCase()));
        // one the node gave no figure for stays
        targets = targets.filter((r) => balances[r.address] != null && BigInt(balances[r.address]) === 0n && !held.has(r.address.toLowerCase()));
        if (targets.length && !(await wallet.hideSpendingIndices(list.accountId, targets.map((r) => r.index)))) {
          toast(SWITCHED_ELSEWHERE);
          return;
        }
      }
      if (!targets.length) {
        toast(checking ? "Still checking which addresses are used. Try again in a moment." : "No empty used addresses to hide.");
        return;
      }
      toast(checking ? `Addresses hidden: ${targets.length}. Some are still being checked.` : `Addresses hidden: ${targets.length}.`);
      await load();
    } finally {
      hidingEmpty = false;
    }
  };

  const discoveryHtml = () => {
    const d = state.discovery;
    if (!d) return state.summary ? `<p class="muted small strong sheet-summary">${esc(state.summary)}</p>` : "";
    return `
      <div class="discovery">
        <span class="spinner"></span>
        <div class="strong">${wallet.isQuantumIndex(d.checkingIndex) ? "Checking quantum-safe addresses" : `Checking address #${d.checkingIndex}`}</div>
        <div class="muted small">${d.foundCount ? `${d.foundCount} found so far` : "No addresses with a balance or username yet"}</div>
        <div class="muted tiny">Checks the first thousand addresses whatever the gaps, then keeps going while it keeps finding.</div>
        <button class="sheet-row center-text" id="keep-scanning"><span class="sheet-label">Close and Keep Scanning</span></button>
      </div>`;
  };
  // Discover Addresses at the top right (K iOS pulls the list down for it): the scan, its progress
  // in a sheet that closing doesn't stop.
  const openDiscover = () => {
    actionsSheet = showSheet({ title: "Discover Addresses", subtitle: "Finds addresses holding a balance or a username.", cancel: false, rows: [], footerHtml: discoveryHtml() });
    bindKeepScanning();
    if (!state.discovery) discover();
  };
  const refreshActions = () => {
    if (!actionsSheet?.isOpen()) return;
    actionsSheet.update({ rows: [], footerHtml: discoveryHtml() });
    bindKeepScanning();
  };
  const bindKeepScanning = () => {
    const keep = document.querySelector("#keep-scanning");
    if (keep) keep.onclick = () => actionsSheet.close();
  };

  async function generate({ quantum }) {
    if (state.busy) return;
    state.busy = quantum ? "generate-quantum" : "generate-regular";
    paint();
    let index = null;
    try {
      index = quantum ? await wallet.generateSpendingAddress() : await wallet.generateRegularSpendingAddress();
      // numbered on its own chain (iOS e001786): a quantum-safe slot is #0, #1, ...
      toast(`Address #${wallet.isQuantumIndex(index) ? index - wallet.QUANTUM_INDEX_BASE : index} is ready.`);
    } catch (error) {
      toast(error.message);
    }
    state.busy = null;
    await load();
    // handed out now: a payment before the bell's first look at it still rings (audit 2026-12-05 C1)
    const made = index != null && (state.list?.rows || []).find((r) => r.index === index);
    if (made && state.list.accountId === shownAccount().id) noteFreshAddress(state.chatting?.address || null, made.address);
  }

  async function discover() {
    state.discovery = { checkingIndex: 0, foundCount: 0 };
    state.summary = "";
    refreshActions();
    paint();
    let message;
    try {
      const found = await wallet.discoverSpendingAddresses((progress) => { state.discovery = progress; refreshActions(); });
      // another wallet's addresses of the same words too (K iOS 79dc29e8)
      await lookForOtherWallet(shownAccount().id);
      const others = hasOtherWalletFunds(otherWalletFound(shownAccount().id));
      message = !found && others ? OTHER_WALLET_TOAST : !found ? "No addresses with a balance or username found." : found === 1 ? "Found 1 address with a balance or username." : `Found ${found} addresses with a balance or username.`;
    } catch (error) {
      message = error.message;
    }
    state.discovery = null;
    // Sheet still open: the result shows in it. Closed: it arrives as a toast.
    if (actionsSheet?.isOpen()) { state.summary = message; refreshActions(); } else toast(message);
    load();
  }

  function paint() {
    // a card's name is being typed: the rename's end repaints (inline-rename.js)
    if (inlineRenameActive()) return;
    const rows = sortRows(visibleRows(), state.used);
    // every address of the account, hidden ones and the chatting address too (iOS 245a5d2); an
    // unknown balance - the chatting address's or any spending address's - makes the total "--",
    // never a short one (K-Desktop caf31b5)
    const chattingUnread = Boolean(state.chatting) && state.chatting.balance == null;
    const totals = state.list
      ? addressListTotals(state.chatting?.balance ?? null, state.list.rows.map((r) => r.balanceSompi))
      : { chatting: state.chatting?.balance ?? null, spending: null, total: null };
    const repaint = () => { if (here()) paint(); };
    const contains = (address) => (domainOwners.get(address) ? '<span class="domain-tag">Contains username</span>' : "");
    const chattingCard = state.chatting ? managedAddressCardHtml({
      attrs: 'id="open-chatting"',
      name: "Chatting Address",
      tagHtml: quantumTagHtml(),
      // its ⋮ has only its Received switch (K iOS b2d6775c)
      menuAttr: "data-chatting-menu",
      amountHtml: esc(addressCardKasText(state.chatting.balance)),
      worth: chattingUnread ? "" : fiatTextFor(state.chatting.balance, repaint),
      used: state.used.get(state.chatting.address) === true ? true : state.used.get(state.chatting.address) === false ? false : null,
      holds: state.chatting.balance > 0n,
      notifyTagHtml: notifyTag(state.chatting.address),
      extraHtml: contains(state.chatting.address),
      buttons: [
        { action: "copy", icon: "copy", title: "Copy" },
        { action: "send", icon: "send", title: "Send", disabled: !(state.chatting.balance > 0n) },
        { action: "receive", icon: "receive", title: "Receive" },
      ],
    }) : "";
    const busy = Boolean(state.discovery) || Boolean(state.busy?.startsWith?.("generate"));
    const scroll = app.querySelector(".manage-scroll")?.scrollTop || 0;
    render(`
      <header class="navbar">
        <button class="nav-back" id="back" aria-label="Back">${ICONS.back}<span>Back</span></button>
        <div class="nav-title">Manage Addresses</div>
        <div class="nav-right bar-circles">
          <button class="bar-circle" id="discover" aria-label="Discover Addresses" title="Discover Addresses">${state.discovery ? '<span class="spinner small-spin"></span>' : SF.discover}</button>
        </div>
      </header>
      <div class="manage-scroll">
        ${totalBalanceCardHtml({
          totals,
          loading: !state.list && !state.error,
          fiatText: totals.total != null ? fiatTextFor(totals.total, repaint) : "",
        })}
        ${otherWalletCardHtml(otherWalletFound(shownAccount().id))}
        ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
        ${state.loading && !state.list ? '<div class="center-text"><span class="spinner"></span></div>' : ""}
        ${chattingCard}
        ${state.list && !rows.length ? `
          <div class="km-empty"><span class="muted">${SF.creditcard}</span><div class="km-title">No Spending Addresses</div>
          <p class="muted small">Generate one below to start sending payments from a separate address than the one you chat from.</p></div>` : ""}
        ${rows.map((row) => `
          <div class="swipe-wrap" data-swipe="${row.index}">
            <button class="swipe-hide" tabindex="-1" aria-label="Hide Address">${SF.eyeSlashFill}<span>Hide</span></button>
            <div class="swipe-card">${managedAddressCardHtml({
              attrs: `data-open="${row.index}"`,
              name: displayLabel(row),
              tagHtml: quantumTagHtml({ quantum: row.quantum, spent: row.spent, funded: row.balanceSompi > 0n }),
              menuAttr: `data-menu="${row.index}"`,
              amountHtml: esc(addressCardKasText(row.balanceSompi)),
              worth: fiatTextFor(row.balanceSompi, repaint),
              used: usedOf(row),
              holds: row.balanceSompi > 0n,
              notifyTagHtml: notifyTag(row.address),
              extraHtml: contains(row.address),
              buttons: [
                { action: "copy", icon: "copy", title: "Copy" },
                { action: "send", icon: "send", title: "Send", disabled: !(row.balanceSompi > 0n) },
                { action: "receive", icon: "receive", title: "Receive" },
                { action: "rename", icon: "rename", title: "Rename" },
              ],
            })}</div>
          </div>`).join("")}
        <div class="fab-room"></div>
      </div>
      <button class="fab-pill" id="new-address" ${busy ? "disabled" : ""}>${busy ? '<span class="spinner small-spin"></span>' : SF.plus}<span>Address Actions</span></button>`, "manage-list");
    remember(() => paint());
    const scroller = app.querySelector(".manage-scroll");
    if (scroller) scroller.scrollTop = scroll;
    $("#back").onclick = onBack;
    $("#new-address").onclick = openNewAddress;
    $("#discover").onclick = openDiscover;
    const move = $("#other-wallet-move");
    if (move) move.onclick = () => showOtherWalletMove({ onClose: back });
    const chattingEl = $("#open-chatting");
    if (chattingEl) {
      chattingEl.onclick = (event) => {
        const menu = event.target.closest("[data-chatting-menu]");
        if (menu) { chattingActions(menu); return; }
        const button = event.target.closest("[data-card-action]");
        if (button) { if (!button.disabled) chattingAction(button.dataset.cardAction); return; }
        // its Send and Receive are on this card (K iOS 824a30bb)
        showManageAddress({ address: state.chatting.address, onBack: back, onChangeIdentity, showsSendReceive: false });
      };
      chattingEl.onkeydown = (event) => { if (event.key === "Enter" && event.target === chattingEl) chattingEl.click(); };
    }
    const byIndex = (index) => state.list.rows.find((r) => r.index === Number(index));
    const swipes = new Map();
    for (const wrap of app.querySelectorAll("[data-swipe]")) {
      swipes.set(wrap.dataset.swipe, bindSwipeToHide(wrap, { onHide: () => hideAddress(byIndex(wrap.dataset.swipe)) }));
    }
    for (const card of app.querySelectorAll("[data-open]")) {
      card.onclick = (event) => {
        if (swipes.get(card.dataset.open)?.wasSwiped()) return;
        const row = byIndex(card.dataset.open);
        const menu = event.target.closest("[data-menu]");
        if (menu) { rowActions(row, menu); return; }
        const button = event.target.closest("[data-card-action]");
        if (button) { if (!button.disabled) cardAction(row, button.dataset.cardAction); return; }
        showSpendingAddress({ row, onBack: back });
      };
      card.onkeydown = (event) => { if (event.key === "Enter" && event.target === card) card.click(); };
    }
  }

  // the list open when a look in the background ends
  stopOtherWallet?.();
  stopOtherWallet = onOtherWalletChange(() => { if (here() && !actionPanelIsOpen()) paint(); });
  paint();
  load();
}
let stopOtherWallet = null;

// --- one spending address: iOS SpendingAddressTransactionHistoryView ---------------------------

/** A spending address's own screen (its history first), by address - what a bell receipt opens
 *  (iOS 95e2cba); the list when it isn't one of this account's. */
export async function openSpendingAddress(address, onBack) {
  let row = null;
  try {
    row = (await wallet.spendingList()).rows.find((r) => r.address === String(address).toLowerCase()) || null;
  } catch {
    // its balance couldn't be read: said so with Try Again, not a screen showing 0 with Send off
    // (iOS OwnAddressHistorySheet .unreadable, KaPay iOS 0799cec)
    render(`${navHeader({})}<div class="manage-scroll pad">${unreadableBalanceHtml()}</div>`, "manage-spending");
    $("#back").onclick = onBack;
    $("#balance-retry").onclick = () => openSpendingAddress(address, onBack);
    return;
  }
  // a notification's page keeps Send / Receive (K iOS 824a30bb showsSendReceive)
  if (row) showSpendingAddress({ row, onBack, showsSendReceive: true });
  else showManageAddresses({ onBack });
}

function showSpendingAddress({ row, onBack, showsSendReceive = false }) {
  const source = { kind: "spending", index: row.index };
  const title = row.label;
  const state = {
    tab: "history", history: null, historyLoading: false, coins: null, coinsLoading: false, coinsError: "", labels: {},
    address: row.address,
  };
  const back = () => paint();
  const here = () => app.dataset.screen === "manage-spending";
  const repaintIfHere = () => { if (here()) paint(); };
  state.address = row.address;
  state.repaint = repaintIfHere;
  const { loadHistory, loadCoins } = loaders(state, row.address, repaintIfHere);
  const openSend = (compound = false) => showSend({
    // an address's own page sends from that address, no From choice (iOS 7a8102b)
    source, fromAddress: row.address, compound, lockedSource: true, navTitle: compound ? "Compound UTXOs" : "Send Kaspa",
    feeFooter: "If the network is busy, Fast or Priority pays a higher fee to help this confirm sooner. Tap the fee amount to set a custom fee.",
    onClose: () => { paint(); loadHistory(); loadCoins(); },
  });

  function paint() {
    const scroll = app.querySelector(".manage-scroll")?.scrollTop || 0;
    render(`
      <header class="navbar">
        <button class="nav-back" id="back" aria-label="Back">${ICONS.back}<span>Back</span></button>
        <div class="nav-title ellipsis">${esc(title)}</div>
        ${addressOptionsButtonHtml()}
      </header>
      <div class="manage-scroll">
        ${balanceCardHtml({ label: title, sompi: row.balanceSompi, fiatText: fiatTextFor(row.balanceSompi, repaintIfHere), address: row.address })}
        ${addressTabsHtml(state.tab)}
        ${addressTabContent(state, "Combines this address's UTXOs to reduce the inputs a future send needs. A single transaction can only merge so many at once, so if this address has a very large number, tap Compound again after it confirms to keep reducing.")}
      </div>
      ${showsSendReceive ? `<div class="ios-bottom-bar">
        <button class="ios-capsule with-icon" id="receive">${SF.qrcode}<span>Receive</span></button>
        <button class="ios-capsule with-icon" id="send" ${row.balanceSompi === 0n ? "disabled" : ""}>${SF.sendFill}<span>Send</span></button>
      </div>` : ""}`, "manage-spending");
    bindKachatTab(state, back);
    remember(() => paint());
    const scroller = app.querySelector(".manage-scroll");
    if (scroller) scroller.scrollTop = scroll;
    $("#back").onclick = onBack;
    $("#address-options").onclick = () => showAddressActions({
      address: row.address,
      onViewPrivateKey: () => gatePrivateKey({ title, source, address: row.address, onBack: back }),
      // a quantum-safe address keeps its key hidden until it spends: that's the point of it
      onViewPublicKey: wallet.isQuantumIndex(row.index) ? null : () => showPublicKey({ source, address: row.address, onBack: back }),
    });
    for (const tab of app.querySelectorAll("[data-tab]")) tab.onclick = () => { state.tab = tab.dataset.tab; paint(); };
    const receive = $("#receive");
    if (receive) receive.onclick = () => spendingReceive({ label: title, address: row.address, index: row.index, onBack: back });
    const send = $("#send");
    if (send) send.onclick = () => openSend(false);
    bindTabsContent(state, { address: row.address, repaint: paint, reloadHistory: loadHistory, reloadCoins: loadCoins, onCompound: () => openSend(true) });
  }

  paint();
  wallet.utxoLabels(row.address).then((labels) => { state.labels = labels; repaintIfHere(); });
  loadHistory();
  loadCoins();
}

// --- Address Visibility: iOS SpendingAddressVisibilityView -----------------------------------
//
// Pages of 50 with a #start - #end pager that never runs out: pages past the revealed range
// derive the next indexes, and checking one of those reveals it (the ones in between are hidden).
// The primary never toggles; an address holding Kaspa can be shown but not hidden.

function showVisibility({ onBack }) {
  // Two Kaspa Hub style cards first (iOS d7e6dd1): Quantum Addresses and Non-Quantum Addresses,
  // each with how many of its addresses Manage Addresses shows; a card opens that chain's
  // checklist, paging from the chain's own start and numbered from #0. Hide All and Done stay on
  // the cards and cover both chains.
  const PAGE = 50;
  const state = { chain: null, page: 0, rows: null, loading: true, list: null, used: new Map() };
  const here = () => app.dataset.screen === "visibility";
  const base = () => (state.chain === "quantum" ? wallet.QUANTUM_INDEX_BASE : 0);
  const local = (index) => (wallet.isQuantumIndex(index) ? index - wallet.QUANTUM_INDEX_BASE : index);

  const loadList = async () => {
    try { state.list = await wallet.spendingList(); } catch { state.list = null; }
  };

  const loadPage = async () => {
    state.loading = true;
    state.rows = null;
    paint();
    try {
      await loadList();
      const start = base() + state.page * PAGE;
      const addresses = await wallet.spendingAddressRange(start, PAGE);
      const balances = await wallet.balancesFor(Object.values(addresses));
      const st = state.list.state;
      state.rows = Object.entries(addresses).map(([index, address]) => {
        const i = Number(index);
        const quantum = wallet.isQuantumIndex(i);
        const revealed = quantum ? local(i) <= st.qMaxIndex : i <= st.maxIndex;
        return {
          index: i, address, revealed, quantum,
          spent: quantum && st.qSpent.includes(String(address).toLowerCase()),
          visible: revealed && !st.hidden.includes(i),
          primary: i === st.activeIndex,
          customLabel: wallet.customLabel(st, i),
          balanceSompi: balances[address] ?? 0n,
        };
      });
    } catch {
      state.rows = [];
    }
    state.loading = false;
    if (here()) paint();
    // Used / Unused, lazily, 8 at a time.
    const queue = (state.rows || []).filter((r) => r.balanceSompi === 0n);
    const page = state.page;
    const chain = state.chain;
    const worker = async () => {
      for (let row = queue.shift(); row; row = queue.shift()) {
        const known = await wallet.knownUsedState(row.address);
        const used = known ?? (await wallet.addressUsed(row.address));
        state.used.set(row.address, used);
        if (here() && state.page === page && state.chain === chain) paint();
      }
    };
    Promise.all(Array.from({ length: 8 }, worker));
  };

  const trailing = (row) => {
    if (row.balanceSompi > 0n) return `<span class="accent tiny">${esc((Number(row.balanceSompi) / 1e8).toFixed(4))} KAS</span>`;
    const used = state.used.get(row.address);
    if (used === true) return '<span class="used-badge used">Used</span>';
    if (used === false) return '<span class="muted tiny">Unused</span>';
    return '<span class="muted tiny">…</span>';
  };

  const toggle = async (row) => {
    if (row.revealed && row.visible && refuseHidingKusdtListed(row.index)) return;
    try {
      if (!row.revealed) await wallet.revealSpendingAddress(row.index);
      else await wallet.setSpendingHidden(row.index, row.visible);
    } catch (error) {
      toast(error.message);
      return;
    }
    await loadPage();
  };

  /** "n of m shown" for one chain's revealed addresses. */
  const shownText = (quantum) => {
    const rows = (state.list?.rows || []).filter((r) => Boolean(r.quantum) === quantum);
    if (!state.list) return "-";
    return `${rows.filter((r) => !r.hidden).length} of ${rows.length} shown`;
  };

  /** A chain's KAS, every address of it counted (KaPay iOS 3d126db): null until the list is in. */
  const chainSompi = (quantum) => (state.list ? (state.list.rows || []).filter((r) => Boolean(r.quantum) === quantum).reduce((sum, r) => sum + BigInt(r.balanceSompi || 0n), 0n) : null);
  // a chain's card (KaPay iOS 3d126db, connection-style): its icon, "n of m shown", its KAS
  const chainCard = (chain, icon, title, quantum) => {
    const sompi = chainSompi(quantum);
    return `
      <button class="conn-card" data-chain="${chain}">
        <span class="conn-card-icon">${icon}</span>
        <span class="conn-card-text"><span class="conn-card-title">${esc(title)}</span><span class="conn-card-summary">${esc(shownText(quantum))}</span></span>
        <span class="conn-card-trailing ${sompi != null && sompi > 0n ? "accent" : "muted"}">${sompi == null ? "" : `${esc(groupedKas8(sompi))} KAS`}</span>
        ${ICONS.chevron}
      </button>`;
  };

  function paintCards() {
    render(`
      <header class="navbar form-bar">
        <span></span>
        <div class="nav-title">Address Visibility</div>
        <button class="bar-text strong" id="done">Done</button>
      </header>
      <div class="manage-scroll">
        <div class="conn-cards vis-cards">
          ${chainCard("quantum", SHIELD_FILL, "Quantum Addresses", true)}
          ${chainCard("legacy", GRID_FILL, "Non-Quantum Addresses", false)}
        </div>
        <button class="ghost vis-hide-all" id="hide-all">Hide All</button>
      </div>`, "visibility");
    $("#done").onclick = onBack;
    for (const card of app.querySelectorAll("[data-chain]")) {
      card.onclick = () => { state.chain = card.dataset.chain; state.page = 0; loadPage(); };
    }
    // Hide All (confirmed): the list starts over with only the chatting address (iOS 245a5d2)
    // asked in K's panel, never the system alert (K audit 2026-12-08-5 L40)
    $("#hide-all").onclick = () => askInPanel({
      title: "Hide All Addresses?",
      note: "Every spending address leaves the list; only the chatting address stays. Their Kaspa still counts in your totals, and you can show any of them again here.",
      choices: [{ title: "Hide All", icon: SF.eyeSlash, tint: "danger", action: async () => {
        // Which addresses hold kUSDT has to be known first, or they'd be hidden too (K iOS e0ecf6ec,
        // K-Desktop caf31b5): looked up now when it isn't, refused if it still can't be. Then an
        // empty address comes off Manage kUSDT's list as well (K iOS 09c9e601, K-Desktop 6dfa609
        // clearShownEmpty), so only the kUSDT-listed ones holding kUSDT stay shown.
        const tokens = kusdt();
        const owner = kusdtAccount();
        if (tokens.heldHoldings() == null) { try { await tokens.refreshIfStale(); } catch { /* checked below */ } }
        if (kusdtAccount() !== owner) return;
        if (tokens.heldHoldings() == null || tokens.clearShownEmpty() === false) {
          toast("Your kUSDT balances couldn't be checked yet. Try Hide All again in a moment.");
          return;
        }
        try { await wallet.hideAllSpending(kusdtListedIndices()); } catch (error) { toast(error.message); }
        await loadList();
        if (here()) paint();
      } }],
    });
  }

  function paint() {
    if (state.chain == null) { paintCards(); return; }
    const start = state.page * PAGE;
    render(`
      ${navHeader({ title: state.chain === "quantum" ? "Quantum Addresses" : "Non-Quantum Addresses" })}
      <div class="manage-scroll flush">
        ${state.loading ? '<div class="center-text pad"><span class="spinner"></span></div>'
          : !state.rows?.length ? '<p class="muted center-text pad">These addresses couldn\'t be derived right now. Go back a page or reopen this screen to retry.</p>'
          : `<div class="plain-list">${state.rows.map((row) => `
                <button class="vis-row" data-vis="${row.index}">
                  <span class="${row.visible ? "accent" : "muted"}">${row.visible ? ICONS.circleCheck : ICONS.circle}</span>
                  <span class="tx-meta">
                    <span><span class="strong small mono-digits">#${local(row.index)}</span>${quantumShieldHtml(row)}${row.customLabel ? ` <span class="muted tiny">${esc(row.customLabel)}</span>` : ""}</span>
                    <span class="mono tiny muted">${esc(`${row.address.slice(0, 16)}…${row.address.slice(-6)}`)}</span>
                  </span>
                  ${trailing(row)}
                </button>`).join("")}</div>`}
      </div>
      <div class="pager">
        <button class="icon plain accent" id="prev" ${state.page === 0 ? "disabled" : ""} aria-label="Previous page">${SF.chevronLeft}</button>
        <span class="strong small mono-digits">#${start} - #${start + PAGE - 1}</span>
        <button class="icon plain accent" id="next" aria-label="Next page">${SF.chevronRight}</button>
      </div>`, "visibility");
    $("#back").onclick = () => { state.chain = null; paint(); };
    $("#prev").onclick = () => { if (state.page > 0) { state.page -= 1; loadPage(); } };
    $("#next").onclick = () => { state.page += 1; loadPage(); };
    for (const button of app.querySelectorAll("[data-vis]")) {
      button.onclick = () => toggle(state.rows.find((r) => r.index === Number(button.dataset.vis)));
    }
  }

  paint();
  loadList().then(() => { state.loading = false; if (here()) paint(); });
}

// --- Change Chatting Address: iOS ChattingAddressPickerView ------------------------------------
//
// For imported accounts: the phrase may already hold your identity at another index of its
// family - a .kachat name or a funded balance. Scans 50 at a time; lists an index when it holds
// Kaspa or a name, or is #0, or is the current one.

/** Each candidate's .kachat names (K iOS NameServicesClient.kachatNames(of:)): the registry's batch
 *  identity read, else one read per address; none where the registry isn't live. */
async function addKachatNames(rows) {
  const registry = kachatRegistry();
  if (!registry || !rows.length) return;
  let found = null;
  try { found = await registry.identities(rows.map((r) => r.address)); } catch { found = null; }
  for (const row of rows) {
    let identity = found?.get(String(row.address).toLowerCase()) ?? null;
    if (!found) { try { identity = await registry.identity(row.address); } catch { identity = null; } }
    row.kachatNames = Array.isArray(identity?.names) ? identity.names : [];
  }
}

function showChattingAddressPicker({ onBack, onChanged }) {
  const state = { rows: [], scanned: 0, scanning: false, current: 0, error: "", scansFurther: true };
  const pickerBack = () => { state.scanning = false; paint(); };

  const scan = async () => {
    state.scanning = true;
    state.error = "";
    paint();
    try {
      const { rows, currentIndex, scansFurther } = await wallet.scanIdentityAddresses(state.scanned, 50);
      state.current = currentIndex;
      state.scansFurther = scansFurther !== false;
      await addKachatNames(rows);
      state.rows.push(...rows);
      state.scanned += 50;
    } catch {
      state.error = "Could not derive addresses from these words. Please try again.";
    }
    state.scanning = false;
    if (app.dataset.screen === "identity-picker") paint();
  };

  const paint = () => {
    // .kachat names count too, and name the row first (K iOS ChattingAddressCandidate)
    const nameCount = (r) => r.kachatNames?.length || 0;
    const onlyName = (r) => (nameCount(r) === 1 ? kachatLabel(r.kachatNames[0]) : null);
    const shown = state.rows.filter((r) => r.balanceSompi > 0n || nameCount(r) > 0 || r.index === 0 || r.index === state.current);
    render(`
      ${navHeader({ title: "Chatting Address" })}
      <section class="screen manage">
        <div class="source-head">
          <h2>Choose Your Chatting Address</h2>
          <p class="muted">If these words already hold your identity at a different address - a .kachat name or a funded chatting balance - pick it here. Only addresses with a balance or names are shown.</p>
        </div>
        <div class="glass list">
          ${shown.map((row) => `
            <button class="list-row identity-row" data-index="${row.index}">
              <span class="identity-index">#${row.index}</span>
              <span class="tx-meta"><span class="mono small">${esc(row.address.slice(0, 10))}...${esc(row.address.slice(-6))}</span><span class="muted tiny">${esc(row.balanceSompi == null ? "--" : wallet.formatKas(row.balanceSompi, 8))} KAS</span></span>
              ${nameCount(row) ? `<span class="chip accent">${esc(onlyName(row) || `${nameCount(row)} names`)}</span>` : ""}
              <span class="${row.index === state.current ? "accent strong" : "muted strong"} tiny">${row.index === state.current ? "Current" : row.index === 0 ? "Default" : ""}</span>
              ${ICONS.chevron}
            </button>`).join("") || (state.scanning ? "" : '<div class="list-row muted">Nothing found yet.</div>')}
        </div>
        ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
        ${state.scanning
          ? `<p class="muted small center-text"><span class="spinner small-spin"></span> ${state.scansFurther ? `Scanning addresses ${state.scanned + 1} to ${state.scanned + 50}...` : "Checking this wallet's address..."}</p>`
          // a single-address wallet type (Chainge) has nothing further to scan (KaChat-Desktop Build 277)
          : !state.scanned ? ""
          : !state.scansFurther ? '<p class="muted small center-text">This wallet type has a single address, so there is nothing further to scan.</p>'
          : `<p class="muted small center-text">Scanned the first ${state.scanned} addresses.</p><button class="soft with-icon" id="further">${ICONS.search}<span>Scan Further</span></button>`}
      </section>`, "identity-picker");
    $("#back").onclick = onBack;
    const further = $("#further");
    if (further) further.onclick = scan;
    for (const button of app.querySelectorAll("[data-index]")) {
      const row = state.rows.find((r) => r.index === Number(button.dataset.index));
      button.onclick = () => showIdentityDetail({ row, current: state.current, onBack: pickerBack, onChanged });
    }
  };
  paint();
  scan();
}

function showIdentityDetail({ row, current, onBack, onChanged }) {
  const isCurrent = row.index === current;
  render(`
    ${navHeader({ title: "Chatting Address" })}
    <section class="screen manage">
      <h2>Address #${row.index}</h2>
      <button class="manage-address mono" id="copy">${esc(row.address)}</button>
      <p class="muted tiny center-text">Tap the address to copy it</p>
      <div class="glass list"><div class="list-row"><span>Balance</span><span>${esc(row.balanceSompi == null ? "--" : wallet.formatKas(row.balanceSompi, 8))} KAS</span></div></div>
      ${row.kachatNames?.length ? `
        <div class="section-header">.kachat Names (${row.kachatNames.length})</div>
        ${row.kachatNames.map((n) => `<div class="domain-card small-card"><span class="domain-name">${esc(kachatLabel(n))}</span></div>`).join("")}` : ""}
      <p class="error" id="error"></p>
      <div class="spacer"></div>
      <button id="set" ${isCurrent ? "disabled" : ""}>${isCurrent ? "Current Chatting Address" : "Set as Chatting Address"}</button>
    </section>`, "identity-detail");
  $("#back").onclick = onBack;
  $("#copy").onclick = () => copyText(row.address);
  $("#set").onclick = async () => {
    const button = $("#set");
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span>';
    try {
      // the account this window shows, refused if another window switched since (audit 2026-11-07)
      const accountId = shownActiveAccount(await vault.readAccounts()).id;
      const before = (await wallet.cachedAddresses(accountId))?.main
        || (await wallet.identityFor(accountId).catch(() => null))?.address || null;
      await vault.setIdentityIndex(accountId, row.index);
      const derived = await wallet.deriveAddresses();
      // what it owes a backup, its contacts and its bell feed move with it (audit 2026-11-07)
      await carryAccountData(before, derived.main);
      // Connected websites follow the account to its new chatting address (audit EXT-001).
      await followAccount(accountId);
      toast(`Chatting address set to #${row.index}.`);
      onChanged();
    } catch (error) {
      $("#error").textContent = error.message;
      button.disabled = false;
      button.textContent = "Set as Chatting Address";
    }
  };
}
