// Kaspa another wallet left on these words' other addresses, on screen (K iOS 79dc29e8 OtherWalletViews.swift; the rules are in
// other-wallet.js): the line under what an import opens, the card in Manage Addresses, and the move's Review. K iOS also asks
// in a pop-up after an import and on every refresh; here nothing opens by itself (owner, 2026-12-13), so the card says it, and
// one toast the first time.

import { esc, toast, unitText } from "./ui.js";
import * as wallet from "./wallet.js";
import * as vault from "./vault.js";
import * as bell from "./bell.js";
import { logWarn } from "./log.js";
import { netKey } from "./net.js";
import { otherWalletKey } from "./account-scope.js";
import { showSwipeUp, reviewAmountHtml, reviewCardHtml, reviewRowHtml, SWIPE_UP_LABELS } from "./send-steps.js";
import { reviewPartyHtml } from "./review-party.js";
import {
  otherWalletKeys, findOtherWalletFunds, buildOtherWalletMoves, planOtherWalletMove, movablePlaces, ecdsaPlaces, hasOtherWalletFunds,
  readFunds, fundsText, mergedFunds, otherWalletAmount, otherWalletFoundText, otherWalletImportText, otherWalletEcdsaText, OTHER_WALLET_TITLE,
} from "./other-wallet.js";

const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const TRAY = svg('<path d="M4 13.5h4.5l1 2h5l1-2H20V18a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18zM12 3.5V11M8.5 7.8 12 11.3l3.5-3.5"/>');
const WARN = svg('<path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.2v.1"/>');
export const OTHER_WALLET_TOAST = "Found Kaspa on another wallet's addresses.";

// --- looking ------------------------------------------------------------------------------------

async function look(secrets, accountId, still) {
  const keys = otherWalletKeys(await wallet.kaspa(), secrets);
  try {
    const own = new Set((await accountAddresses()).map((address) => address.toLowerCase()));
    return await findOtherWalletFunds(keys, {
      // no account yet during an import; the look right after it remembers for the account
      activity: (addresses) => wallet.everUsedAddresses(addresses, accountId),
      coins: (addresses) => wallet.coinsOn(addresses),
      isKnown: (address) => own.has(String(address).toLowerCase()), still,
    });
  } finally { keys.free(); }
}
/** Every account's Chatting Address in this browser: its Kaspa is its own. None before the first account. */
export async function accountAddresses() {
  let accounts = [];
  try { accounts = (await vault.readAccounts()).accounts; } catch { return []; }
  const all = await Promise.all(accounts.map((account) => wallet.identityFor(account.id).then((one) => one?.address || null, () => null)));
  return all.filter(Boolean).map(String);
}
/** The words about to be imported: null when it couldn't be checked, or `still()` went false. */
export async function lookBeforeImport({ mnemonic, passphrase }, still) {
  try { return await look({ mnemonic, passphrase }, null, still); } catch (error) { logWarn("[K] another wallet's addresses weren't checked:", error); return null; }
}

const openAccount = async () => { try { return (await vault.activeAccountSecrets()).id; } catch { return null; } };
async function findFor(accountId) {
  try {
    const secrets = await vault.accountSecretsById(accountId);
    if (!secrets?.mnemonic) return null;
    let open = true;
    const still = () => { openAccount().then((id) => { open = id === accountId; }); return open; };
    return await look({ mnemonic: secrets.mnemonic, passphrase: secrets.passphrase || "" }, accountId, still);
  } catch (error) {
    logWarn("[K] another wallet's addresses weren't checked:", error);
    return null;
  }
}

const storageKey = (accountId) => netKey(otherWalletKey(accountId));
const listeners = new Set();
/** `fn()` after what was found changed. Returns how to stop. */
export function onOtherWalletChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
/** What was found for this account, kept here until it's moved. */
export function otherWalletFound(accountId) {
  try { return accountId ? readFunds(localStorage.getItem(storageKey(accountId)) || "") : null; } catch { return null; }
}
export function noteOtherWalletFunds(funds, accountId) {
  const next = mergedFunds(otherWalletFound(accountId), funds);
  try { if (next) localStorage.setItem(storageKey(accountId), fundsText(next)); else localStorage.removeItem(storageKey(accountId)); } catch { /* looked for again */ }
  for (const fn of [...listeners]) { try { fn(); } catch { /* that screen's own */ } }
}

const running = new Map(); // accountId -> the look under way
/** Looks again for the account signed in. `{ isNew }`, or null when it couldn't be checked. */
export function lookForOtherWallet(accountId) {
  if (!accountId) return Promise.resolve(null);
  if (!running.has(accountId)) {
    running.set(accountId, (async () => {
      const funds = await findFor(accountId);
      if (!funds || (await openAccount()) !== accountId) return null;
      const before = hasOtherWalletFunds(otherWalletFound(accountId));
      noteOtherWalletFunds(funds, accountId);
      return { isNew: !before && hasOtherWalletFunds(otherWalletFound(accountId)) };
    })().catch(() => null).finally(() => running.delete(accountId)));
  }
  return running.get(accountId);
}
/** The same, by itself after an import and with the Wallet's own scan: one toast when it's news. */
export async function lookQuietly(accountId) {
  const result = await lookForOtherWallet(accountId);
  if (result?.isNew) toast(`${OTHER_WALLET_TOAST} See it in Manage Addresses.`);
}

// --- the words on screen ------------------------------------------------------------------------

/** Under what an import opens: what else these words hold, and an ECDSA wallet's Kaspa, which K can't move. */
export function otherWalletImportNoteHtml(funds) {
  if (!hasOtherWalletFunds(funds)) return "";
  const line = (text, icon, tone) => `<p class="other-wallet-line ${tone}">${icon}<span>${esc(text)}</span></p>`;
  return `${movablePlaces(funds).length ? line(otherWalletImportText(funds), TRAY, "accent") : ""}${ecdsaPlaces(funds).length ? line(otherWalletEcdsaText(funds), WARN, "warn") : ""}`;
}
/** Manage Addresses, under Total Balance, while there's Kaspa to bring in (its button: #other-wallet-move). */
export function otherWalletCardHtml(funds) {
  if (!hasOtherWalletFunds(funds)) return "";
  return `<section class="other-wallet-card" aria-label="${OTHER_WALLET_TITLE}"><h3>${OTHER_WALLET_TITLE}</h3>${movablePlaces(funds).length
    ? `<p>${esc(otherWalletFoundText(funds))}</p><button type="button" class="big other-wallet-move" id="other-wallet-move">Move to This Account</button>` : ""}${ecdsaPlaces(funds).length ? `<p>${esc(otherWalletEcdsaText(funds))}</p>` : ""}</section>`;
}

// --- the move -----------------------------------------------------------------------------------

const deps = {
  account: openAccount,
  find: findFor,
  note: noteOtherWalletFunds,
  found: otherWalletFound,
  coins: (addresses, options) => wallet.coinsOn(addresses, options),
  // unknown: the least fee
  feeRate: async () => { try { const rate = Number((await wallet.feeEstimate())?.normal?.feerate); return Number.isFinite(rate) && rate > 0 ? Math.min(rate, 10_000) : 0; } catch { return 0; } },
  freshAddress: () => wallet.freshSelfSendAddress(),
  usedFreshAddress: (address, owner) => { wallet.noteSelfSendUsed(address, owner).catch(() => {}); },
  submit: (move) => wallet.submitOtherWalletMove(move),
  markOwn: (txId, owner) => { wallet.identityFor(owner).then((one) => bell.noteOwnTransaction(one?.address, txId)).catch(() => {}); },
  async build({ owner, places, coins, to, feeRate }) {
    const secrets = await vault.accountSecretsById(owner);
    const kaspa = await wallet.kaspa();
    const keys = otherWalletKeys(kaspa, { mnemonic: secrets.mnemonic, passphrase: secrets.passphrase || "" });
    try {
      const paying = new Set(coins.map((coin) => coin.address));
      const signers = Object.fromEntries(places.filter((place) => paying.has(place.address)).map((place) => [place.address, { privateKey: keys.privateKeyHexAt(place.chain, place.index) }]));
      return buildOtherWalletMoves(kaspa, { coins, to, signers, feeRate });
    } finally { keys.free(); }
  },
};

/** The move: its Review, then its transactions. `onClose()`: Cancel and Done. */
export function showOtherWalletMove({ onClose }) {
  let plan = null;
  let loading = true;
  let sending = false;
  let errorText = "";
  let failedText = "";
  const label = (text) => `<span class="muted">${esc(text)}</span>`;
  const reviewHtml = () => {
    if (loading) return '<div class="center-text other-wallet-loading"><span class="spinner"></span></div>';
    const wrong = errorText ? `<p class="error-text small center-text" role="alert">${esc(unitText(errorText))}</p>` : "";
    if (!plan) return `${wrong}<p class="center-text"><button type="button" class="link-button small" id="other-wallet-again">Try Again</button></p>`;
    return `
      ${reviewAmountHtml({ eyebrow: "You're moving", amountText: otherWalletAmount(plan.amount) })}
      ${reviewCardHtml([
        reviewPartyHtml({ label: "To", name: "Fresh Quantum-Resistant Address", address: plan.to }),
        ...plan.from.map((row) => (row.address
          ? `${reviewPartyHtml({ label: "From", name: row.name, address: row.address })}<div class="ss-review-row other-wallet-leaves">${label("Leaves it")}<strong>${esc(otherWalletAmount(row.sompi))}</strong></div>`
          : reviewRowHtml(row.name, `<strong>${esc(otherWalletAmount(row.sompi))}</strong>`))),
        reviewRowHtml("Network Fee", `<strong>${esc(otherWalletAmount(plan.fee))}</strong>`),
        reviewRowHtml("Total", `<strong>${esc(otherWalletAmount(plan.amount + plan.fee))}</strong>`),
      ])}
      ${plan.count > 1 ? `<p class="muted small center-text">${esc(`It takes ${plan.count} transactions.`)}</p>` : ""}
      ${plan.notes.map((note) => `<p class="muted small center-text">${esc(note)}</p>`).join("")}
      ${wrong}`;
  };
  const swipe = showSwipeUp({
    screen: "other-wallet-move", title: "Move to This Account", onCancel: onClose, onDone: onClose, barTitle: "Swipe up to Send",
    labels: SWIPE_UP_LABELS.send, bodyHtml: reviewHtml(), enabled: false,
    getPreview: () => ({ amountSompi: plan?.amount ?? null, recipient: "Fresh Quantum-Resistant Address" }),
    getFailureMessage: () => failedText,
    onAction: send,
  });
  const paint = () => {
    if (!swipe.body?.isConnected) return;
    swipe.setBody(reviewHtml());
    swipe.setEnabled(Boolean(plan) && !loading && !sending);
    const again = swipe.body.querySelector("#other-wallet-again");
    if (again) again.onclick = load;
  };
  async function load() {
    loading = true;
    plan = null;
    paint();
    try { plan = await planOtherWalletMove(deps); errorText = ""; } catch (error) {
      if (!error?.code) logWarn("[K] another wallet's Kaspa couldn't be read:", error);
      errorText = String(error?.message || "").trim() || "Couldn't reach the network. Try again in a moment.";
    }
    loading = false;
    paint();
  }
  async function send() {
    if (!plan || sending) return;
    const mine = plan;
    sending = true;
    failedText = "";
    swipe.setBusy(true);
    try {
      const txid = await mine.send();
      swipe.setSent({ txid, amountSompi: mine.amount, recipient: "Fresh Quantum-Resistant Address", explorerUrl: wallet.explorerTxUrl(txid) }, '<p class="muted small center-text">It shows in Manage Addresses once it lands.</p>');
      sending = false;
      swipe.setBusy(false);
    } catch (error) {
      if (!error?.code) logWarn("[K] another wallet's Kaspa couldn't be moved:", error);
      const why = String(error?.message || "").trim() || "Send failed.";
      failedText = error?.sent > 0 ? `${error.sent} of ${mine.count} transactions went through. ${why}` : why;
      errorText = failedText;
      sending = false;
      swipe.setBusy(false);
      // Try Again starts from what's there by then, never the same signed transactions
      const kept = failedText;
      await load();
      if (plan) { errorText = kept; paint(); }
    }
  }
  load();
}
