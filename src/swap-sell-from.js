// Sell's first step and Buy kUSDT's address step (K iOS 09c9e601 SwapSellFromStep, K-Desktop
// 6dfa609 / e88ea0a ui/swap-sell-from.js): which address the Kaspa goes from, before the coin (Sell)
// or the order (Buy kUSDT). Pure, so tools/test-ios-swaps-sell-buy.mjs runs it in plain node;
// src/swaps.js draws it.
//
// - Sell (`anyCoin`): every address holding Kaspa, the Chatting Address and quantum ones too.
// - Buy kUSDT: every regular address holding Kaspa or kUSDT, hidden ones too, then the Chatting
//   Address (K efebfbf2, K-Desktop e88ea0a: allowed if the person picks it, but another address that
//   can pay is the default); funded quantum ones are listed with their tag but can't be picked
//   (kUSDT is never held on a quantum address).
// Also here: what Sell's coin list leaves out, the refund address a ChangeNOW sale sends (K-Desktop
// 6dfa609 / 53c3faa), the red notes on the order, Buying Kaspa with no kUSDT (K 4ada9c85, K-Desktop
// e4439c2) and Buy kUSDT's "How do you want to pay?" (K 7dcef32f, K-Desktop c739567).

import { isQuantumIndex } from "../shared/engine/quantum.js";
import { kasAmountLabel } from "../shared/engine/kusdt-trade.js";

/** What a KAS-for-kUSDT buy keeps back (1.5 KAS in the new coin, 0.3 KAS for the fee); the same
 *  figure as src/swaps.js KAS_KEPT_FOR_BUY. */
export const SELL_FROM_KAS_KEPT_FOR_BUY = 180_000_000n;

/** K's words, as K has them. */
export const SELL_FROM_TEXT = Object.freeze({
  sellTitle: "Sell Kaspa",
  buyKusdtTitle: "Buy kUSDT",
  sellQuestion: "Where are you selling from?",
  buyKusdtQuestion: "Which address pays for the kUSDT?",
  sellNote: "Your Kaspa is sent from this address.",
  buyKusdtNote: "Your Kaspa is sent from this address, and your kUSDT lands on that same address.",
  quantumBlocked: "kUSDT can't be held on a quantum-protected address, so it can't pay for kUSDT.",
  sellCoinQuestion: "What do you want for your Kaspa?",
  noKusdtFootnote: "To sell for kUSDT, pick a regular address: kUSDT can't be held on a quantum-protected one.",
  continue: "Continue",
  buyKusdtRowTitle: "Buy kUSDT",
  buyKusdtRowSubtitle: "Pay with Kaspa from one of your addresses. The kUSDT lands on that address.",
  // Swap > Kaspa with kUSDT (K 5d9bb760 SwapSellFromStep(kusdtSwap:)): the same regular addresses,
  // asked as the address the swap is made on, either way round
  kusdtSwapQuestion: "Which address do you want to swap with?",
  kusdtSwapNote: "Your Kaspa and kUSDT both come from and land on this address.",
  // Swap > Kaspa with Other Cryptos selling Kaspa: From is a row on the order (K iOS bbb15042,
  // K-Desktop 909f153)
  from: "From",
  choose: "Choose an Address",
  anotherWallet: "Another Wallet",
  anotherWalletHint: "The Kaspa is in a wallet outside K. You pay an address and QR code from there.",
  anotherWalletNote: "Swap gives you an address and QR code to pay from your other wallet. If ChangeNOW has to send the Kaspa back, it goes to your Chatting Address.",
});

/** A swap's own refusals (K e0ecf6ec, K-Desktop 53c3faa / caf31b5), word for word. */
export const SWAP_GUARD_TEXT = Object.freeze({
  // ChangeNOW is mainnet only (K iOS 1c54aa68, audit 2026-12-10-5 M2): a kaspatest: payout or refund
  // would be lost, and real coins could be paid in
  mainnetOnly: "Swapping with other cryptos is only available on mainnet.",
  // the payout isn't the address the swap previewed (K e0ecf6ec SwapService.executeSwap)
  payoutUnset: "K couldn't set up the address your Kaspa lands on. Nothing was sent. Try again.",
  // the card buy's address isn't this account's (K e0ecf6ec isOwnRegularAddress)
  // a locked send's address isn't the one its index derives now (K-Desktop 6dfa609 L7)
  lockedSourceNotInAccount: "This address isn't part of the account you're signed in to.",
  // K's send of the deposit that the network took without answering (K-Desktop caf31b5 #2)
  kasSendPendingTitle: "Sent — waiting for ChangeNOW",
  kasSendPendingNote: "The network didn't confirm this send, but it may have gone through. Don't send again: check the status first.",
});

const big = (value) => {
  try { return BigInt(value ?? 0); } catch { return 0n; }
};

/** "Needs more than 1.8 KAS to buy kUSDT." under a row with too little for a buy. */
export function needsMoreToBuyText(kept = SELL_FROM_KAS_KEPT_FOR_BUY) {
  return `Needs more than ${kasAmountLabel(kept)} to buy kUSDT.`;
}

/**
 * The step's rows, in K's order: Sell's Chatting Address first, then every regular address holding
 * Kaspa or kUSDT (hidden ones too), then Buy kUSDT's Chatting Address (K efebfbf2), then the
 * quantum ones holding Kaspa.
 *
 * `chatting`: { address, balanceSompi } or null. `entries`: [{ index, address, label, balanceSompi,
 * hidden }] (saved or live). `unitsOf(address)`: its kUSDT units. `quantumSpent(address)`: a spend
 * from this device put its key on chain. Each row: { target: { label, address, spendingIndex,
 * units }, kasSompi, quantum: null | "protected" | "revealedWithFunds", blocked }.
 */
export function sellFromChoices({ anyCoin = false, chatting = null, entries = [], unitsOf = () => 0n, quantumSpent = () => false } = {}) {
  const units = (address) => { try { return big(unitsOf(address)); } catch { return 0n; } };
  const list = [];
  const chattingRow = chatting?.address ? {
    target: { label: "Chatting Address", address: chatting.address, spendingIndex: null, units: units(chatting.address) },
    // an unknown balance stays unknown ("--"), never 0 KAS with a Needs-more note under it
    kasSompi: chatting.balanceSompi == null ? null : big(chatting.balanceSompi), quantum: null, blocked: false,
  } : null;
  if (anyCoin && chattingRow) list.push(chattingRow);
  const sorted = [...(entries || [])].filter((e) => e?.address && Number.isInteger(e.index)).sort((a, b) => a.index - b.index);
  for (const e of sorted) {
    if (isQuantumIndex(e.index)) continue;
    if (chatting?.address && e.address === chatting.address) continue;
    const kas = big(e.balanceSompi);
    const u = units(e.address);
    if (kas <= 0n && u <= 0n) continue;
    list.push({ target: { label: e.label, address: e.address, spendingIndex: e.index, units: u }, kasSompi: kas, quantum: null, blocked: false });
  }
  if (!anyCoin && chattingRow) list.push(chattingRow);
  for (const e of sorted) {
    if (!isQuantumIndex(e.index) || big(e.balanceSompi) <= 0n) continue;
    let spent = false;
    try { spent = Boolean(quantumSpent(e.address)); } catch { spent = false; }
    list.push({
      target: { label: e.label, address: e.address, spendingIndex: e.index, units: 0n },
      kasSompi: big(e.balanceSompi), quantum: spent ? "revealedWithFunds" : "protected", blocked: !anyCoin,
    });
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

/** A pick that can go on: one of the listed addresses, not a blocked (quantum) one (`target` is the
 *  swap's address, the Chatting Address when nothing is picked). */
export function hasValidSellPick({ target = null, choices = [] } = {}) {
  if (!target?.address) return false;
  return choices.some((c) => c.target.address === target.address && !c.blocked);
}

/** Nothing picked yet, or a pick no longer listed: the first address that can buy (more than a buy
 *  keeps back), else the first one that can be picked. For Buy kUSDT that's another address before
 *  the Chatting Address (listed last), which is kept only once the person `picked` it or when
 *  nothing else can pay (K efebfbf2). null: keep the pick as it is. */
export function defaultSellPick({ anyCoin = false, target = null, picked = false, choices = [], kept = SELL_FROM_KAS_KEPT_FOR_BUY } = {}) {
  if (hasValidSellPick({ target, choices }) && (anyCoin || picked)) return null;
  const usable = choices.filter((c) => !c.blocked);
  const enough = anyCoin ? 0n : kept;
  const pick = usable.find((c) => c.kasSompi != null && c.kasSompi > enough) || usable[0];
  return pick ? pick.target : null;
}

/** Sell's coin list offers kUSDT from any regular address, the Chatting Address too (K efebfbf2),
 *  never a quantum one. */
export function sellOffersKusdt(target) {
  if (!target?.address) return false;
  return target.spendingIndex == null || !isQuantumIndex(target.spendingIndex);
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

/**
 * The red note on the order when the picked address can't cover it, or null:
 * - buying kUSDT with no more than what a buy keeps back (owner, 2026-11-28);
 * - a ChangeNOW sale bigger than the address holds (K-Desktop 6dfa609 L5).
 * `kasSompi` null while the address's Kaspa isn't known: nothing is said.
 */
export function sellShortfallText({ kusdt = false, kasSends = false, kasSompi = null, typedSompi = null, label = "", kept = SELL_FROM_KAS_KEPT_FOR_BUY } = {}) {
  if (!kasSends || kasSompi == null) return null;
  const name = label || "This address";
  const kas = big(kasSompi);
  if (kusdt) {
    if (kas > kept) return null;
    return `${name} has ${kasAmountLabel(kas)}. Buying kUSDT needs more than ${kasAmountLabel(kept)} on this address, so this purchase can't be done.`;
  }
  if (typedSompi == null || big(typedSompi) <= kas) return null;
  return `${name} has ${kasAmountLabel(kas)}, less than this sale.`;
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

/** Buying Kaspa with kUSDT, with none to pay (K 4ada9c85, owner 2026-11-29). */
export const NO_KUSDT_TEXT = Object.freeze({
  none: "You don't have any kUSDT. Buy kUSDT first, then use it to buy Kaspa.",
  failed: "K couldn't check your kUSDT balance. Try again in a moment, or buy kUSDT first.",
  buyKusdt: "Buy kUSDT",
});

/** Buying Kaspa with kUSDT (`kusdt`, KAS not the side sent) from an address that holds none, once
 *  balances are known for the signed-in account (K TokenWallet.holdingsKnown: looked up at least
 *  once): Buy Kaspa stays off and Buy kUSDT is offered (K 4ada9c85 lacksKusdtToPay). `units`: the
 *  picked address's kUSDT. */
export function lacksKusdtToPay({ kusdt = false, kasIsSendSide = false, holdingsKnown = false, units = null } = {}) {
  return Boolean(kusdt) && !kasIsSendSide && Boolean(holdingsKnown) && big(units) === 0n;
}

/** The order's red note in its place: the last kUSDT lookup failed, or there's none. */
export function noKusdtNoteText({ failed = false } = {}) {
  return failed ? NO_KUSDT_TEXT.failed : NO_KUSDT_TEXT.none;
}

/** "Where should your Kaspa land?" with kUSDT (K 4ada9c85 pickHoldingAddressIfNeeded): the picked
 *  address (`pickedAddress`, the Chatting Address when none is) holds no kUSDT but another listed
 *  one does: the one holding most. `choices`: [{ label, address, spendingIndex, units }]. Returns
 *  { pick } (null pick = the Chatting Address), or null to leave it as it is. Never over an address
 *  the person tapped (`pickedByPerson`, K-Desktop caf31b5 #1). */
export function kusdtHoldingPick({ choices = [], pickedAddress = null, pickedByPerson = false } = {}) {
  if (pickedByPerson) return null;
  const list = Array.isArray(choices) ? choices : [];
  const picked = list.find((c) => c?.address && c.address === pickedAddress);
  if (big(picked?.units) > 0n) return null;
  let best = null;
  for (const c of list) {
    if (!c?.address || big(c.units) <= 0n) continue;
    if (!best || big(c.units) > big(best.units)) best = c;
  }
  if (!best) return null;
  return { pick: best.spendingIndex == null ? null : best };
}

/** Buy kUSDT's first question (K 7dcef32f buyKusdtHowScreen, owner 2026-11-29): with Kaspa, or
 *  with a debit card where the card buy is offered (mainnet, K DebitCardBuy.isOffered). */
export const BUY_KUSDT_HOW_TEXT = Object.freeze({
  title: "Buy kUSDT",
  question: "How do you want to pay for kUSDT?",
  kaspaTitle: "Pay with Kaspa",
  kaspaSubtitle: "From one of your addresses. The kUSDT lands on that same address.",
  cardTitle: "Pay with Debit Card",
  cardSubtitle: "Pay by card on Trestly's site.",
  // the Buy sheet's Buy kUSDT row where the card is offered
  sheetSubtitleWithCard: "Pay with Kaspa or a debit card. The kUSDT lands on one of your addresses.",
});

/** Buy kUSDT's first step: the choice where the card is offered, else the Kaspa address step. */
export function buyKusdtFirstStep(cardOffered = false) {
  return cardOffered ? "buyKusdtHow" : "buyKusdt";
}

/** The Buy sheet's Buy kUSDT row subtitle (K BuyKaspaSheet). */
export function buyKusdtRowSubtitle(cardOffered = false) {
  return cardOffered ? BUY_KUSDT_HOW_TEXT.sheetSubtitleWithCard : SELL_FROM_TEXT.buyKusdtRowSubtitle;
}

/** Whether ChangeNOW may be given these Kaspa addresses (K iOS 1c54aa68 changeNowKaspaAddressesAllowed):
 *  never off mainnet, and a Kaspa payout and a Kaspa refund must each be a mainnet kaspa: address. */
export function changeNowKaspaAddressesAllowed({ mainnet, payout, payoutIsKaspa, refund = null, refundIsKaspa = false }) {
  if (!mainnet) return false;
  // the network part only: each address was checked where it was made
  const isMainnetKaspa = (address) => String(address || "").trim().toLowerCase().startsWith("kaspa:");
  if (payoutIsKaspa && !isMainnetKaspa(payout)) return false;
  if (refund && refundIsKaspa && !isMainnetKaspa(refund)) return false;
  return true;
}
