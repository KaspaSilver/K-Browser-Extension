// Selling Kaspa (K iOS 09c9e601 SwapSellFromStep, K-Desktop 6dfa609 / e88ea0a ui/swap-sell-from.js;
// K iOS bbb15042 the order's From row): which of K's addresses the Kaspa goes from. Every address
// holding Kaspa, the Chatting Address and quantum ones too, or another wallet. Pure, so
// tools/test-ios-swaps-sell-buy.mjs runs it in plain node; src/swaps.js draws it. (Buy kUSDT's address
// step was here until Trestly closed, K iOS cf8b57dd, K-Desktop b9fb0de, owner 2026-12-07.)
// Also here: the refund address a ChangeNOW sale sends (K-Desktop 6dfa609 / 53c3faa) and the red notes
// on the order.

import { isQuantumIndex } from "../shared/engine/quantum.js";
import { kasTextFromSompi, groupedAmountText } from "../shared/engine/amounts.js";

/** "1,234.5 KAS". */
export function kasAmountLabel(sompi) {
  return `${groupedAmountText(kasTextFromSompi(sompi))} KAS`;
}

/** K's words, as K has them. */
export const SELL_FROM_TEXT = Object.freeze({
  sellTitle: "Sell Kaspa",
  sellQuestion: "Where are you selling from?",
  sellNote: "Your Kaspa is sent from this address.",
  sellCoinQuestion: "What do you want for your Kaspa?",
  continue: "Continue",
  // Swap selling Kaspa: From is a row on the order (K iOS bbb15042, K-Desktop 909f153)
  from: "From",
  choose: "Choose an Address",
  anotherWallet: "Another Wallet",
  anotherWalletHint: "The Kaspa is in a wallet outside K. You pay an address and QR code from there.",
  anotherWalletNote: "Swap gives you an address and QR code to pay from your other wallet. If ChangeNOW has to send the Kaspa back, it goes to your Chatting Address.",
});

/** A swap's own refusals (K e0ecf6ec, K-Desktop 53c3faa / caf31b5), word for word. */
export const SWAP_GUARD_TEXT = Object.freeze({
  // the payout isn't the address the swap previewed (K e0ecf6ec SwapService.executeSwap)
  payoutUnset: "K couldn't set up the address your Kaspa lands on. Nothing was sent. Try again.",
  // a locked send's address isn't the one its index derives now (K-Desktop 6dfa609 L7)
  lockedSourceNotInAccount: "This address isn't part of the account you're signed in to.",
  // K's send of the deposit that the network took without answering (K-Desktop caf31b5 #2)
  kasSendPendingTitle: "Sent — waiting for ChangeNOW",
  kasSendPendingNote: "The network didn't confirm this send, but it may have gone through. Don't send again: check the status first.",
});

const big = (value) => {
  try { return BigInt(value ?? 0); } catch { return 0n; }
};

/**
 * The addresses a sale can go from, in K's order: the Chatting Address, then every regular address
 * holding Kaspa (hidden ones too), then the quantum ones holding Kaspa.
 *
 * `chatting`: { address, balanceSompi } or null. `entries`: [{ index, address, label, balanceSompi,
 * hidden }] (saved or live). `quantumSpent(address)`: a spend from this device put its key on chain.
 * Each row: { target: { label, address, spendingIndex }, kasSompi, quantum: null | "protected" |
 * "revealedWithFunds", blocked: false }.
 */
export function sellFromChoices({ chatting = null, entries = [], quantumSpent = () => false } = {}) {
  const list = [];
  if (chatting?.address) {
    // an unknown balance stays unknown ("--"), never 0 KAS
    list.push({ target: { label: "Chatting Address", address: chatting.address, spendingIndex: null }, kasSompi: chatting.balanceSompi == null ? null : big(chatting.balanceSompi), quantum: null, blocked: false });
  }
  const sorted = [...(entries || [])].filter((e) => e?.address && Number.isInteger(e.index)).sort((a, b) => a.index - b.index);
  for (const e of sorted) {
    if (isQuantumIndex(e.index)) continue;
    if (chatting?.address && e.address === chatting.address) continue;
    const kas = big(e.balanceSompi);
    if (kas <= 0n) continue;
    list.push({ target: { label: e.label, address: e.address, spendingIndex: e.index }, kasSompi: kas, quantum: null, blocked: false });
  }
  for (const e of sorted) {
    if (!isQuantumIndex(e.index) || big(e.balanceSompi) <= 0n) continue;
    let spent = false;
    try { spent = Boolean(quantumSpent(e.address)); } catch { spent = false; }
    list.push({ target: { label: e.label, address: e.address, spendingIndex: e.index }, kasSompi: big(e.balanceSompi), quantum: spent ? "revealedWithFunds" : "protected", blocked: false });
  }
  return list;
}

/** The From address can't send what's typed (K iOS bbb15042 saleIsShort, K-Desktop 909f153): more
 *  than its Max (what one transaction can send after the network fee), or than it holds while Max
 *  isn't known. Null figures: nothing is said. */
export function saleIsShort({ typedSompi = null, maxSompi = null, heldSompi = null } = {}) {
  const most = maxSompi ?? heldSompi;
  return typedSompi != null && most != null && big(typedSompi) > big(most);
}
/** "The most Address #2 can send is 3 KAS, after the network fee." */
export function saleMostText(label, sompi) {
  return `The most ${label || "this address"} can send is ${kasAmountLabel(big(sompi))}, after the network fee.`;
}

/** A pick that can go on: one of the listed addresses (`target` is the sale's address, the Chatting
 *  Address when nothing is picked). */
export function hasValidSellPick({ target = null, choices = [] } = {}) {
  if (!target?.address) return false;
  return choices.some((c) => c.target.address === target.address && !c.blocked);
}

/** Nothing picked yet, or a pick no longer listed: the first address holding Kaspa, else the first
 *  listed. null: keep the pick as it is. */
export function defaultSellPick({ target = null, choices = [] } = {}) {
  if (hasValidSellPick({ target, choices })) return null;
  const usable = choices.filter((c) => !c.blocked);
  const pick = usable.find((c) => c.kasSompi != null && c.kasSompi > 0n) || usable[0];
  return pick ? pick.target : null;
}

/** A sale's Max that an ordinary send can pay (audit 2026-12-05 S1). The deposit is sent as an
 *  ordinary send of ChangeNOW's figure, whose fee is priced with a change output, so one-output Max
 *  (`maxPlan`: wallet.estimateMax's { amountSompi, totalSompi }) can't pay it. `feeFor(sompi)`: the
 *  fee in sompi an ordinary send of that amount pays (wallet.estimateFee), as send.js checks it:
 *  amount + fee within the coins. Each try takes the last fee off the coins, until it fits.
 *  -> sompi (0n: nothing can be sent), or null when it can't be worked out. */
export async function saleMaxThatPaysFee({ maxPlan, feeFor, tries = 4 } = {}) {
  const total = maxPlan?.totalSompi == null ? null : big(maxPlan.totalSompi);
  let amount = maxPlan?.amountSompi == null ? null : big(maxPlan.amountSompi);
  if (total == null || amount == null || total <= 0n) return null;
  for (let i = 0; i < tries; i += 1) {
    if (amount <= 0n) return 0n;
    const fee = await feeFor(amount);
    if (fee == null || big(fee) <= 0n) return null;
    if (amount + big(fee) <= total) return amount;
    amount = total - big(fee);
  }
  return null;
}

/** Why a sale's deposit isn't sent by itself (audit 2026-12-05 S1/S4): ChangeNOW asks for more than
 *  the From address can send after the fee (its figure may be up to 1% over what was typed), or it
 *  gives well under the quote. Said on the deposit screen; Send KAS from K stays. */
export function depositHeldText({ short = false, label = "", maxSompi = null, belowQuote = false, toText = "" } = {}) {
  const lines = [];
  if (short) {
    const name = label || "This address";
    lines.push(`ChangeNOW asks for more than ${name} can send${maxSompi != null ? ` (${kasAmountLabel(big(maxSompi))}, after the network fee)` : ""}. Add Kaspa to ${name}, or pay from another wallet.`);
  }
  if (belowQuote) lines.push(`ChangeNOW now gives ${toText ? `about ${toText}` : "less"}, well under the quote. Check it before you send.`);
  return lines.join(" ");
}

/** Where ChangeNOW refunds a Kaspa sale (K-Desktop 6dfa609 L6): the address sold from when it's a
 *  regular one, else the Chatting Address. None when Kaspa isn't what's sold (paid from elsewhere).
 *  `addressAt(index)`: this account's regular address there (K e0ecf6ec isOwnRegularAddress): a
 *  pick that isn't it (carried over from another account, or stale) is never a refund address,
 *  and the Chatting Address stands in. */
export function saleRefundAddress({ fromIsKas = false, target = null, chatting = "", addressAt = null } = {}) {
  if (!fromIsKas) return null;
  if (target?.address && target.spendingIndex != null && !isQuantumIndex(target.spendingIndex)) {
    const own = typeof addressAt === "function" ? String(addressAt(target.spendingIndex) || "") : String(target.address);
    if (own && own.toLowerCase() === String(target.address).toLowerCase()) return target.address;
  }
  return chatting || null;
}

/** The red note on the order when a ChangeNOW sale is bigger than the picked address holds
 *  (K-Desktop 6dfa609 L5), or null. `kasSompi` null while the address's Kaspa isn't known: nothing
 *  is said. */
export function sellShortfallText({ kasSends = false, kasSompi = null, typedSompi = null, label = "" } = {}) {
  if (!kasSends || kasSompi == null) return null;
  const kas = big(kasSompi);
  if (typedSompi == null || big(typedSompi) <= kas) return null;
  return `${label || "This address"} has ${kasAmountLabel(kas)}, less than this sale.`;
}

/** The address "Send KAS from K" sends a sale's deposit from (K sellSourceBySwapId): the send
 *  locked to it, the Chatting Address (unlocked) when none was kept (a sale from before). */
export function sellSendSource(target) {
  if (!target?.address) return { spendingIndex: null, address: null, locked: false };
  return { spendingIndex: target.spendingIndex ?? null, address: target.address, locked: true };
}

/** Whether a locked send's address isn't the one its index derives now (K-Desktop 6dfa609 L7
 *  lockedSourceMismatch): letter case aside; an unknown derivation is a mismatch. */
export function lockedSourceMismatch({ expectedAddress = "", derivedAddress = "" } = {}) {
  const expected = String(expectedAddress || "").trim().toLowerCase();
  if (!expected) return false;
  return String(derivedAddress || "").trim().toLowerCase() !== expected;
}

/** Whether `address` is this account's where the pick says it is (K e0ecf6ec isOwnRegularAddress):
 *  the Chatting Address (`spendingIndex` null, `chatting`) or the regular address `derivedAddress`
 *  derived at `spendingIndex`; never a quantum slot. */
export function isOwnRegularAddress({ address = "", spendingIndex = null, chatting = "", derivedAddress = "" } = {}) {
  const wanted = String(address || "").trim().toLowerCase();
  if (!wanted) return false;
  if (spendingIndex === null || spendingIndex === undefined) return Boolean(chatting) && String(chatting).toLowerCase() === wanted;
  if (!Number.isInteger(spendingIndex) || spendingIndex < 0 || isQuantumIndex(spendingIndex)) return false;
  return String(derivedAddress || "").toLowerCase() === wanted;
}
