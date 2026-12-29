// Send Kaspa - iOS WithdrawKaspaView, in steps (KaPay 05db583) ending on the swipe-up send screen
// (59593af), built from the step screens (send-steps.js) and the Send Kaspa pieces (send-pieces.js):
//   To      "Who are you sending to?": the recipient card - a kaspa: address, or a .kachat
//           username resolved as you type (K iOS 518fdc8c: the only name service); Paste,
//           Scan QR and Contacts pills (8118f09). A pay link (share.kdigitalfreedom.app, or kachat.app) fills in the request.
//   From    "Where are you sending from?": the addresses holding Kaspa in one list, ticked one or several
//           (K iOS 5.6 47463893); two or more are a Multi Send. Skipped when the From is fixed (an
//           address's own Send).
//   Amount  the app's own keypad: "To" / "From" chips, KAS or your currency, Max, and the From
//           address's Available under it. A request's amount is fixed: the request, no keypad.
//   Review  tap to send (a swipe on iOS): the amount, To, From and Total; only the fee (its Edit
//           opens the fee editor) and coin control can change, and a Max amount is worked out again
//           when they do. It sends on the tap, with no password (KaPay iOS 5848fb0), under the
//           BlockDAG; then Sent with the transaction, or Failed with the error and Try Again, or
//           "Not confirmed" with only Done when the network never answered (KaPay 953b255).
// A pre-filled recipient (Donate, a contact) or a payment request link opens on From (on the
// amount when From is fixed). Compound UTXOs - the recipient locked to the address itself, the
// amount Max - opens on the review.

import { bindActionPanel } from "./action-panel.js";
import { noteFreshAddress } from "./bell.js";
import { landOrWait, showStillWaiting } from "./slow-send-watch.js";
import { showRaiseFee } from "./raise-fee.js";
import { createFeeSection } from "./network-busy.js";
import * as wallet from "./wallet.js";
import * as vault from "./vault.js";
import { app, esc, render, $, toast, settings, ICONS, formatKas8, unitText } from "./ui.js";
import { requesterName } from "./names.js";
import { scanQr } from "./camera.js";
import { loadOwnAddresses, isOwnPaymentRequest, ownAddressLabel } from "./own-addresses.js";
import { openPanel } from "./kachat-ui.js";
import { KAS_UNIT } from "./net.js";
import { parsePaymentRequestLink, paymentRequestAmountText, paymentRequestAmountLabel, isAnyAmountRequest, paymentRequestUniversalLink } from "../shared/engine/payment-request.js";
import { SEND_OUTCOME_UNKNOWN, SEND_OUTCOME_UNKNOWN_MESSAGE, MAX_AMOUNT_CHANGED, MAX_AMOUNT_CHANGED_MESSAGE, MAX_SEND_INPUT_LIMIT } from "../shared/engine/transactions.js";
import { maxPinCurrent, selectionKey, lockedSourceMismatch, LOCKED_SOURCE_NOT_IN_ACCOUNT } from "./send-guards.js";
import { createPriceGuard } from "./price-age.js";
import { oneTransactionChunk, SEND_FEE_CHANGED } from "./send-coins.js";
import { logWarn } from "./log.js";
import { entryFor, entryName } from "./address-book.js";
import {
  FEE_TIERS, recipientCardHtml, recipientStatusHtml, recipientLookup, bindAddressBookButton, amountState, feeControlsHtml,
  coinSummary, trimmedKas, addressResolutionHtml,
} from "./send-pieces.js";

// checkmark.seal.fill / person.crop.circle: "Requested by", verified or not (K iOS RequestedByHeader)
const SEAL_FILL = '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.8l2.4 1.8 3-.2.9 2.9 2.5 1.7-1 2.8 1 2.8-2.5 1.7-.9 2.9-3-.2L12 22.2l-2.4-1.8-3 .2-.9-2.9-2.5-1.7 1-2.8-1-2.8 2.5-1.7.9-2.9 3 .2Z" fill="#30d158"/><path d="m8.4 12.3 2.4 2.4 4.8-5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PERSON_CIRCLE = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9.2"/><circle cx="12" cy="10" r="3"/><path d="M6.6 18.2c1.3-2 3.2-3 5.4-3s4.1 1 5.4 3"/></svg>';
import {
  createStepFlow, showStep, showSwipeUp, showFeeEditor, SWIPE_UP_LABELS, stepNoteHtml, stepChipsHtml,
  bindKeypad, applyKeypadKey, keypadAmountEntryHtml, paintKeypadAmountEntry, reviewAmountHtml, reviewRowHtml,
  reviewCardHtml, mountMultiPickList, MULTI_PICK_TEXT, loadOwnAddressRows, savedOwnAddresses,
} from "./send-steps.js";

import { reviewPartyHtml, fillReviewParties } from "./review-party.js";
import { isQuantumIndex } from "../shared/engine/quantum.js";

const ORDER = ["to", "from", "amount", "review", "fee"];
// Your Other Addresses' rows: plus.circle, and shield for a quantum-protected one
const OWN_ICON = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>',
  shield: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l8 3v6c0 5-3.4 8.8-8 10.4-4.6-1.6-8-5.4-8-10.4v-6z"/></svg>',
};
/** The From address's coins couldn't be read (iOS, KaPay iOS 0799cec). */
const COINS_UNREAD = "Couldn't load the coins at this address";
const QUANTUM_PAYS_ITSELF = "A quantum-protected address can't pay itself: this send puts its key on chain. Pick another one to send from.";
/** Why Max (or Compound) isn't the whole balance: one transaction spends at most 80 coins, and this
 *  address holds more (iOS maxCappedNote, KaPay iOS 1652437). */
const MAX_CAPPED_NOTE = `Max is what one transaction can carry: its largest ${MAX_SEND_INPUT_LIMIT} coins. Compound UTXOs combines the rest.`;
const COMPOUND_CAPPED_NOTE = `One transaction can combine ${MAX_SEND_INPUT_LIMIT} coins, so this combines the largest ${MAX_SEND_INPUT_LIMIT}. Compound again for the rest.`;
/** A quantum-protected address spends every coin it holds, since the send puts its key on chain (K iOS
 *  5d9bb760, K-Desktop d0adeed): no coins to pick, and the Review says which ones one transaction
 *  can't carry, and where a Compound's coins go. */
const coinsLeftBehindNote = (count) => `This address holds more coins than one transaction can spend: ${count} ${count === 1 ? "stays" : "stay"} behind the key this send puts on chain. Send ${count === 1 ? "it" : "them"} on in another transaction right after.`;
const QUANTUM_COMPOUND_NOTE = "Compounding puts this address's key on chain, so its coins move to a new quantum-protected address of this account.";
const NOT_ENOUGH_FOR_FEE = "Not enough Kaspa for this amount plus the network fee.";
/** Coin Control's word for a coin the last send spent (iOS CoinControlView.hotWalletReason). */
const HELD_REASON = "Just spent by a send";
/** A coin wallet.utxos({ withHeld }) marked held: listed greyed out, never picked. */
export const heldCoinReason = (coin) => (coin?.held ? HELD_REASON : null);
const short = (a) => `${a.slice(0, 14)}...${a.slice(-6)}`;

/**
 * @param {object} opts
 * @param {{kind:"main"}|{kind:"spending",index:number}} opts.source
 * @param {string} opts.fromAddress
 * @param {string} [opts.title]      a line under the question (Donate says who it is for)
 * @param {string} [opts.navTitle]   the steps' title: iOS "Send Kaspa"
 * @param {string} [opts.feeFooter]  (no longer shown: the review's fee card words it as iOS does)
 * @param {boolean} [opts.compound]
 * @param {string} [opts.recipient]  prefill (Donate, a contact), or a payment request link
 * @param {boolean} [opts.lockedSource] opened from one address's own page: that address only, no
 *                                    From step (iOS 7a8102b)
 * @param {Function} opts.onClose    cancel / done
 * @param {Function} [opts.onSent]   after a successful send, before Done: ({ txid })
 * @param {Function} [opts.onOutcomeUnknown] the send went out but the network's answer was lost: ({ txid })
 * @param {bigint} [opts.amountSompi] the amount filled in (kUSDT's Fund This Address: the shortfall)
 * @param {boolean} [opts.swapDeposit] a Swap sale's deposit to ChangeNOW, from its locked address:
 *                                    address, amount and From were settled on the order, so it opens
 *                                    on the Review, with no Back (K iOS bbb15042 isSwapDeposit)
 * @param {boolean} [opts.keepsAmount] a deposit made for exactly this amount: a raised fee never comes out of it
 * @param {string} [opts.recipientName] what the recipient is called on the Review (ChangeNOW)
 * @param {boolean} [opts.chooseFrom] the From step opens on Choose an Address: the Kaspa must leave
 *                                    from another address (Fund This Address for the Chatting Address)
 * @param {Function} [opts.beforeSend] async, right before the swipe sends: a reason (string) refuses
 *                                    the send, null lets it go
 */
export function showSend(opts) {
  const state = {
    recipientInput: opts.compound ? opts.fromAddress : (opts.recipient || ""),
    recipient: opts.compound ? { address: opts.fromAddress, domain: null } : null,
    recipientError: "",
    resolving: false,
    amountText: "",
    maxMode: false,
    fillingMax: false,
    maxPin: null,           // what Max was worked out from (coins, amount, fee): what the slide sends
    maxCapped: false,       // Max used only the largest 80 coins (KaPay iOS 1652437 maxCapped)
    coins: null,            // all spendable coins at the source
    heldCoins: [],          // the ones the last send holds: Coin Control greys them out
    coinsUnread: false,     // they couldn't be read: said so, never Available 0 (KaPay iOS 0799cec)
    selected: null,         // Set of coin keys, or null for Automatic
    tier: "normal",
    base: null,             // { policyKas, sdkBaseKas } for the current amount/coins
    customFeeKas: null,     // number when the user set their own
    estimating: false,
    feeError: "",           // the fee couldn't be worked out: no swipe (iOS feeError, KaPay iOS 0799cec)
    price: null,
    sending: false,
    error: "",
    currency: "usd",
    sourceLabel: null,
    chatting: opts.source?.kind === "spending" ? null : opts.fromAddress,
    // From as one list (K iOS 5.6 47463893): the ticked addresses, [{ kind, index, address, label, balanceSompi, quantum }];
    // two or more are a Multi Send
    picks: opts.source?.kind === "spending" ? [{ kind: "spending", index: opts.source.index, address: opts.fromAddress, label: null, balanceSompi: 0n }] : [],
    multiAvailable: null,   // what the ticked addresses can spend together
    multiPlan: null,        // the Review's plan: { key, leaving, feeSompi, change, ... }
    request: null,          // a pay link pasted, scanned or typed (EXT-023)
  };
  // Opened with a payment request link: its address is fixed, so there is no To step.
  let requestFromLink = false;
  // The amount field (KAS or your currency) - iOS KaspaFiatAmountState.
  const amountField = amountState();
  // no amount typed in your currency on an old price (K iOS StalePriceFiatGuard)
  const priceGuard = createPriceGuard({
    field: amountField, get: () => state.price, set: (p) => { state.price = p; },
    refresh: () => wallet.price(state.currency, { force: true }), onChange: () => paint(), alive: () => here(),
  });

  // --- derived --------------------------------------------------------------------------
  /** Several addresses may be ticked on a plain send; a payment request, one (K allowsSeveral). */
  const allowsSeveral = () => !opts.compound && !opts.lockedSource && !swapDeposit && !state.request;
  const isMulti = () => state.picks.length >= 2 && allowsSeveral();
  const spendableSompi = () => {
    if (isMulti()) return state.multiAvailable;
    if (!state.coins) return null;
    const list = state.selected ? state.coins.filter((c) => state.selected.has(c.key)) : state.coins;
    return list.reduce((sum, c) => sum + c.amount, 0n);
  };
  /** The coins a Max (or Compound) spends: the coin-control pick, else past 80 coins the largest 80
   *  (one transaction's worth, KaPay iOS 0799cec oneTransactionChunk; wallet.js picks the same ones
   *  for the send), else every coin. */
  const maxCoins = () => {
    if (!state.coins) return null;
    if (state.selected) return state.coins.filter((c) => state.selected.has(c.key));
    return oneTransactionChunk(state.coins) || state.coins;
  };
  const inputCount = () => Math.max(1, maxCoins()?.length || 0);
  /** Coins the last send spent are held at the From address (KaPay iOS 0799cec). */
  const coinsHeld = () => (isMulti() ? state.picks.some((pick) => wallet.heldCoinCount(pick.address) > 0) : wallet.heldCoinCount(opts.fromAddress) > 0);
  const tierMultiplier = () => FEE_TIERS.find((t) => t.id === state.tier)?.multiplier || 1;
  /** The least this send pays: K's Normal fee, or - when its change is too small to stand and folds
   *  into the fee - everything not sent (the network's floor fee plus the folded change), whichever
   *  is more. Adding the folded change on top of the Normal fee counted it twice and refused a send
   *  that fits (audit 2026-12-13 money M1). */
  const leastFeeKas = () => {
    if (!state.base) return null;
    const folded = Number(state.base.foldedKas) || 0;
    return folded > 0 ? Math.max(state.base.policyKas, (Number(state.base.sdkBaseKas) || 0) + folded) : state.base.policyKas;
  };
  const totalFeeKas = () => {
    // a quantum-safe source's change too small to stand is paid once as part of the fee, whatever
    // the speed: a faster one only raises it when the network's fee times the speed is more
    // (K-Desktop 8b1b75c sendKaspaTotalFeeKas; audit 2026-12-05 D5: Fast asked amount + 2 x the rest)
    const least = leastFeeKas();
    if (state.customFeeKas != null) return least == null ? state.customFeeKas : Math.max(state.customFeeKas, least);
    return state.base ? Math.max(state.base.policyKas * tierMultiplier(), least) : null;
  };
  const kasNumberToSompi = (kas) => wallet.kasToSompi(kas.toFixed(8));
  const totalFeeSompi = () => { const fee = totalFeeKas(); return fee == null ? null : kasNumberToSompi(fee); };
  /** Coins this send leaves at a quantum-protected From address, behind the key it puts on chain. */
  const coinsLeftBehind = () => {
    if (isMulti()) return Number(multiPlanNow()?.coinsLeftBehind) || 0;
    if (!isQuantumSource()) return 0;
    if (opts.compound) return Math.max(0, (state.coins?.length || 0) - MAX_SEND_INPUT_LIMIT);
    return Number((state.maxMode ? state.maxPin : state.base)?.coinsLeftBehind) || 0;
  };
  /** What the review's fee is for: a fee the send itself said it now costs (feeChanged) holds only
   *  while all of this stays as it was. */
  const reviewKey = () => [isMulti() ? picksKey() : opts.fromAddress, state.recipient?.address, state.amountText, totalFeeSompi(), selectionKey(selectedOutpoints())].join("|");
  /** The fee a send built at the swipe said it pays, above the review's estimate, for this review. */
  const risenFeeSompi = () => (state.feeRise && state.feeRise.key === reviewKey() ? state.feeRise.sompi : null);
  /** The fee the review shows: a Max's own (the engine raises a fee under the network floor), else
   *  what the send said it now costs, else the estimate at this speed. */
  const shownFeeSompi = () => (isMulti() ? (multiPlanNow()?.feeSompi ?? null) : state.maxMode && state.maxPin && !opts.compound ? state.maxPin.feeSompi : risenFeeSompi() ?? totalFeeSompi());
  /** The Normal fee for these coins: the network minimum the fee editor holds to. */
  const normalFeeSompi = () => { const least = leastFeeKas(); return least == null ? null : kasNumberToSompi(least); };
  const amountSompi = () => wallet.kasToSompi(state.amountText);
  const selectedOutpoints = () => (state.selected ? [...state.selected] : null);
  const price = () => state.price?.price || 0;
  /** The amount is more than the From address holds. */
  const exceedsBalance = () => {
    const amount = amountSompi();
    const available = spendableSompi();
    return amount != null && available != null && amount > available;
  };
  /** Sending to yourself is allowed (K iOS 289a5fed, owner 2026-12-09; audit 2026-11-27 had refused it
   *  as a fee for nothing), except a quantum-protected address paying itself: the send puts its key on
   *  chain, so what came back would sit on an exposed key. Compound UTXOs has its own To. */
  const quantumPaysItself = () => {
    const to = String(state.recipient?.address || "").trim().toLowerCase();
    if (opts.compound || !to) return false;
    if (isMulti()) return state.picks.some((pick) => pick.kind === "spending" && isQuantumIndex(pick.index) && pick.address.toLowerCase() === to);
    return isQuantumSource() && String(opts.fromAddress || "").toLowerCase() === to;
  };
  const canReview = () => {
    const amount = amountSompi();
    return Boolean(state.recipient) && !state.resolving && amount != null && amount > 0n && !exceedsBalance() && !state.fillingMax && !quantumPaysItself();
  };
  // The swipe waits for a settled amount and fee (iOS canSend, KaPay iOS 0799cec): a Max or fee
  // still being worked out, or a fee that couldn't be, would send something other than the review
  // shows. Fast and Priority are the Normal fee times their multiplier here, with no estimate of
  // their own to wait for.
  const tooManyPicked = () => !isMulti() && (state.maxMode || opts.compound) && (state.selected?.size || 0) > MAX_SEND_INPUT_LIMIT;
  const canSend = () => {
    if (state.sending || !state.recipient || state.resolving || state.fillingMax || quantumPaysItself()) return false;
    if (state.estimating || !state.base || state.feeError) return false;
    const amount = amountSompi();
    const fee = totalFeeKas();
    const available = spendableSompi();
    if (amount == null || amount <= 0n || fee == null || available == null) return false;
    // Coin Control's pick past what one transaction can spend: said under the fee, before the password
    if (tooManyPicked()) return false;
    // a Multi Send goes out as the plan on the Review says
    if (isMulti()) return Boolean(multiPlanNow());
    if (state.maxMode || opts.compound) return true;
    return amount + kasNumberToSompi(fee) <= available;
  };
  /** A typed amount the fee at this speed doesn't fit beside (iOS tippedFeeError, KaPay iOS
   *  1652437): said, not just a swipe that stays off. */
  const overBalance = () => {
    if (isMulti() || state.maxMode || opts.compound || state.estimating || state.feeError) return false;
    const amount = amountSompi();
    const fee = shownFeeSompi();
    const available = spendableSompi();
    return amount != null && amount > 0n && fee != null && available != null && amount <= available && amount + fee > available;
  };
  const isChattingSource = () => opts.source?.kind !== "spending";
  const isQuantumSource = () => !isChattingSource() && isQuantumIndex(opts.source.index);
  const pickTitle = (pick) => (pick?.kind === "spending" ? (pick.label || `Address #${pick.index}`) : "Chatting Address");
  const sourceTitle = () => (isMulti() ? `${state.picks.length} Addresses` : isChattingSource() ? "Chatting Address" : (state.sourceLabel || `Address #${opts.source.index}`));
  /** The recipient's name: the domain it resolved from, else its Contacts name. */
  const recipientName = () => {
    if (!state.recipient) return null;
    if (state.recipient.domain) return state.recipient.domain;
    if (state.ownPick && state.ownPick.address.toLowerCase() === state.recipient.address.toLowerCase()) return state.ownPick.name;
    const saved = entryFor(state.recipient.address);
    if (saved && String(saved.name || "").trim()) return entryName(saved);
    return opts.recipientName && state.recipient.address === opts.recipient ? opts.recipientName : null;
  };
  const screenTitle = () => (opts.compound ? "Compound UTXOs" : state.request ? "Payment Request" : (opts.navTitle || "Send Kaspa"));

  // --- the steps (iOS Step, initialStep, backStep(from:)) --------------------------------
  const afterRecipient = () => (opts.lockedSource ? "amount" : "from");
  const swapDeposit = Boolean(opts.swapDeposit && opts.lockedSource && opts.recipient && !opts.compound);
  /** Where Back goes from a step; null for the first one. */
  const backFrom = (id) => {
    if (id === "from") return requestFromLink ? null : "to";
    if (id === "amount") {
      if (!opts.lockedSource) return "from";
      return opts.compound || requestFromLink ? null : "to";
    }
    if (id === "review") return opts.compound || swapDeposit ? null : "amount";
    return null;
  };
  let handle = null;  // the step on screen: { el, refresh } (a swipe-up review adds `swipe`)
  const flow = createStepFlow(ORDER, (id, direction) => {
    handle = null;
    if (id === "to") drawTo(direction);
    else if (id === "from") drawFrom(direction);
    else if (id === "amount") drawAmount(direction);
    else if (id === "review") drawReview(direction);
    else if (id === "fee") drawFee(direction);
  });
  const go = (id) => {
    // Back to To from a pasted request: the recipient starts over (iOS go(to: .recipient)).
    if (id === "to" && state.request && !requestFromLink) clearRequest();
    flow.go(id);
  };
  const here = () => Boolean(handle?.el?.isConnected);
  /** Redraws what changed on the step showing (a lookup, a fee, a balance arriving). */
  const paint = () => {
    if (!here()) return;
    const id = flow.current;
    if (id === "to") paintRecipient();
    else if (id === "from") paintFromChoice();
    else if (id === "amount") paintAmount();
    else if (id === "review") paintReview();
  };
  const titleLine = () => (opts.title ? stepNoteHtml(opts.title) : "");

  // --- loading ----------------------------------------------------------------------------
  let loadingAddress = null; // whose coins are being read
  const load = async () => {
    const address = opts.fromAddress;
    loadingAddress = address;
    wallet.utxoLabels(address).then((labels) => { state.labels = labels; }).catch(() => {});
    state.coinsUnread = false;
    try {
      if (!(await readCoins(address))) return; // another address was picked meanwhile
    } catch (error) {
      if (address !== opts.fromAddress) return;
      logWarn("[KaPay] coins unreadable:", error);
      state.coinsUnread = true;
    } finally {
      if (loadingAddress === address) loadingAddress = null;
    }
    const currency = (await settings()).currency || "usd";
    state.currency = currency;
    wallet.price(currency).then((p) => { state.price = p; paint(); priceGuard.watch(); }).catch(() => {});
    if (opts.source?.kind === "spending" && !state.sourceLabel) {
      vault.readAccounts()
        .then((view) => wallet.spendingState(view.activeAccountId))
        .then((st) => { state.sourceLabel = wallet.labelFor(st, opts.source.index); paint(); })
        .catch(() => {});
    }
    if (isMulti()) { await (state.maxMode ? fillMax() : estimate()); paint(); return; }
    if (opts.compound || state.maxMode) await fillMax(); else await estimate();
    paint();
  };
  /** The From address's coins: the spendable ones, and the ones the last send holds (Coin Control
   *  lists those greyed out, KaPay iOS 1652437). False when another address was picked meanwhile. */
  const readCoins = async (address) => {
    const all = await wallet.utxos(address, { withHeld: true });
    if (address !== opts.fromAddress) return false;
    state.coins = all.filter((c) => !c.held);
    state.heldCoins = all.filter((c) => c.held);
    return true;
  };
  const loadChatting = async () => {
    if (state.chatting) return state.chatting;
    try { state.chatting = (await wallet.cachedAddresses((await vault.readAccounts()).activeAccountId))?.main || null; } catch { /* stays unknown */ }
    return state.chatting;
  };

  let estimateTimer = null;
  // Only the newest estimate answers: an older one landing late would put its amount's fee on
  // this one (and Max's own fee is never overwritten by one).
  let estimateSeq = 0;
  const scheduleEstimate = () => {
    clearTimeout(estimateTimer);
    const mine = ++estimateSeq;
    // being worked out from the key on, through the 400 ms wait (iOS isEstimatingFee)
    if (!state.maxMode && !opts.compound) state.estimating = true;
    estimateTimer = setTimeout(() => { if (mine === estimateSeq) estimate().then(paint); }, 400);
  };
  // --- Multi Send: the engine's plan for the ticked addresses (K iOS 5.6 planMultiSend) ----
  const picksKey = () => state.picks.map((pick) => pick.address).join(",");
  /** What it pays beyond the network's least: the speed or the typed fee, less that least. */
  const multiExtraSompi = () => {
    const total = totalFeeSompi();
    const least = normalFeeSompi();
    return total != null && least != null && total > least ? total - least : 0n;
  };
  const multiKey = () => [picksKey(), state.recipient?.address, amountSompi(), multiExtraSompi()].join("|");
  const multiPlanNow = () => (state.multiPlan && state.multiPlan.key === multiKey() ? state.multiPlan : null);
  const multiBase = (plan) => {
    const policy = Number(plan.feeSompi - plan.foldedSompi) / 1e8;
    // everything not sent is its fee: the least plus the change too small to stand
    return { policyKas: policy, sdkBaseKas: policy, foldedKas: Number(plan.foldedSompi) / 1e8, coinsLeftBehind: plan.coinsLeftBehind };
  };
  /** The plan at the least the network takes (its fee is the Normal one), then at the speed picked. */
  const estimateMulti = async (mine, current) => {
    const ask = { picks: state.picks, recipient: state.recipient?.address || opts.fromAddress };
    const amount = state.maxMode ? null : amountSompi();
    // nothing typed yet: the Review's step has nothing to price
    if (!state.maxMode && (amount == null || amount <= 0n)) return;
    const least = await wallet.planMulti({ ...ask, amountSompi: amount });
    if (mine !== current()) return;
    state.base = multiBase(least);
    const extra = multiExtraSompi();
    const plan = extra > 0n ? await wallet.planMulti({ ...ask, amountSompi: amount, extraFeeSompi: extra }) : least;
    if (mine !== current()) return;
    if (state.maxMode) setAmountKas(wallet.sompiToKasText(plan.amount));
    state.maxCapped = Boolean(state.maxMode && plan.isCapped);
    state.multiPlan = { ...plan, key: multiKey(), extraSompi: extra };
    state.feeError = "";
    state.estimatedFor = state.recipient?.address || null;
  };
  const estimate = async () => {
    if (isMulti() && !state.maxMode) {
      const mine = ++estimateSeq;
      state.estimating = true;
      try { await estimateMulti(mine, () => estimateSeq); } catch (error) {
        if (mine === estimateSeq) { state.multiPlan = null; state.feeError = friendlySendError(error); }
      } finally { if (mine === estimateSeq) state.estimating = false; }
      return;
    }
    if (state.maxMode || opts.compound) return;
    const mine = ++estimateSeq;
    state.estimating = true;
    try {
      const available = spendableSompi();
      let amount = amountSompi();
      if (amount == null || amount <= 0n) amount = 20_000_000n;
      // Never estimate more than the balance: that throws "insufficient" instead of a fee.
      if (available != null && amount >= available) amount = available > 100_000n ? available - 100_000n : 1n;
      const result = await wallet.estimateFee({
        address: opts.fromAddress,
        source: opts.source,
        destination: state.recipient?.address || null,
        amountKas: wallet.sompiToKasText(amount),
        selectedOutpoints: selectedOutpoints(),
      });
      if (mine !== estimateSeq) return;
      if (!(result?.policyKas > 0)) throw new Error("No spendable UTXOs");
      state.base = result;
      state.feeError = "";
      // the recipient this fee was priced for: another one at the Review prices it again
      state.estimatedFor = state.recipient?.address || null;
    } catch (error) {
      if (mine !== estimateSeq) return;
      // no made-up fee: the review says why and the swipe stays off (iOS feeError, KaPay iOS 0799cec)
      state.base = null;
      state.feeError = friendlySendError(error);
    } finally {
      if (mine === estimateSeq) state.estimating = false;
    }
  };

  // Max: the fee for spending EVERY coin Max uses, at the live rate, then amount = spendable -
  // fee exactly, so the send is one output and nothing is left for a dust change output. Worked
  // out again whenever the fee, its speed or the coins change (iOS setMaxAmount). A send's Max is
  // the engine's own plan (the coins at the address now), kept as the pin the slide sends: coins
  // that change before the swipe refuse the send instead of paying a different amount
  // (KaChat-Desktop sendKaspaPinnedMax). Compound keeps every coin and has no pin.
  let maxSeq = 0;
  const fillMax = async () => {
    // a request's amount is fixed: Max can't replace it (KaPay iOS 2da5f4b); an Any Amount one's isn't
    if (fixedRequest()) return;
    if (isMulti()) {
      clearTimeout(estimateTimer);
      estimateSeq += 1;
      const mine = ++maxSeq;
      state.maxMode = true;
      state.maxPin = null;
      state.estimating = true;
      state.fillingMax = true;
      state.error = "";
      paint();
      try { await estimateMulti(mine, () => maxSeq); } catch (error) {
        if (mine === maxSeq) { state.maxMode = false; state.multiPlan = null; setAmountKas(""); state.error = friendlySendError(error); }
      } finally { if (mine === maxSeq) { state.estimating = false; state.fillingMax = false; } }
      return;
    }
    // what Max can spend: past 80 coins, the largest 80
    const coins = maxCoins();
    if (coins == null) return;
    const available = coins.reduce((sum, c) => sum + c.amount, 0n);
    // a typed amount's estimate still waiting or on its way no longer applies
    clearTimeout(estimateTimer);
    estimateSeq += 1;
    // only the newest Max answers: a fee tapped twice must not leave the first one's pin
    const mine = ++maxSeq;
    state.maxPin = null;
    // Compound has no plan here: past 80 coins it combines the largest 80 (doSend's chunk)
    state.maxCapped = Boolean(opts.compound && !state.selected && state.coins && oneTransactionChunk(state.coins));
    state.estimating = true;
    state.fillingMax = true;
    paint();
    try {
      const base = await wallet.maxFee(inputCount(), { sourceIndex: opts.source?.kind === "spending" ? opts.source.index : null });
      if (mine !== maxSeq) return;
      state.base = base;
      state.feeError = "";
    } catch (error) {
      if (mine !== maxSeq) return;
      // the amount stays as it was and the swipe stays off (iOS setMaxAmount, KaPay iOS 0799cec)
      state.base = null;
      state.feeError = friendlySendError(error);
      state.estimating = false;
      state.fillingMax = false;
      return;
    }
    const fee = kasNumberToSompi(totalFeeKas());
    let amount = available - fee;
    if (!opts.compound && available > fee) {
      const selection = selectedOutpoints();
      try {
        const plan = await wallet.estimateMax({
          address: opts.fromAddress, destination: state.recipient?.address || null,
          selectedOutpoints: selection, totalFeeKas: wallet.sompiToKasText(fee),
        });
        if (mine !== maxSeq) return;
        state.maxPin = { ...plan, sourceAddress: opts.fromAddress, totalFeeSompi: fee, selectionKey: selectionKey(selection) };
        state.maxCapped = Boolean(plan.cappedAtInputLimit);
        amount = plan.amountSompi;
      } catch (error) {
        if (mine !== maxSeq) return;
        state.maxCapped = false;
        state.estimating = false;
        state.fillingMax = false;
        state.error = friendlySendError(error);
        setAmountKas("");
        state.maxMode = false;
        return;
      }
    }
    state.estimating = false;
    state.fillingMax = false;
    if (amount <= 0n) {
      state.error = available === 0n && coinsHeld() ? wallet.HELD_COINS_MESSAGE : "Balance too low after network fees.";
      setAmountKas("");
      state.maxMode = false;
      return;
    }
    setAmountKas(wallet.sompiToKasText(amount));
    state.maxMode = true;
    state.error = "";
  };
  const setAmountKas = (kasText) => {
    state.amountText = kasText;
    amountField.setKas(kasText, price());
  };

  // --- the recipient (iOS handleInputChange / resolveKNSDomain, f0f394d) -----------------
  const lookup = recipientLookup({
    read: () => state.recipientInput,
    resolve: (text) => wallet.resolveRecipient(text),
    onChange: (found) => {
      const before = state.recipient?.address || null;
      state.recipient = found.recipient;
      state.recipientError = found.error;
      state.resolving = found.resolving;
      paint();
      // Max follows the recipient (K audit 2026-12-17, K-Desktop f8c8dd7 refillSendKaspaMaxIfActive): its
      // output script is priced again, rather than the swipe bouncing once on a changed Max
      if (state.maxMode && !opts.compound && found.recipient?.address && found.recipient.address !== before) fillMax().then(() => paint()).catch(() => {});
    },
  });
  const recipientStatus = () => ({
    resolving: state.resolving,
    error: state.recipientError,
    resolvedAddress: state.recipient?.domain ? state.recipient.address : null,
    resolvedName: state.recipient?.domain || null,
    valid: Boolean(state.recipient && !state.recipient.domain),
  });
  /** A new recipient from Paste, Scan QR or Contacts: into the field, looked up at once. */
  const setRecipientText = (text) => {
    state.request = null;
    state.recipientInput = text;
    const input = handle?.el?.querySelector("#recipient");
    if (input) input.value = text;
    lookup.now();
  };

  // --- payment requests (EXT-023, iOS PaymentRequest.found(in:) -> apply, Desktop
  // applyPaymentRequestToSendKaspa): a pay link fills in the address and the exact
  // amount. A chat-payment request is sent as a plain transfer here (the extension has no chats):
  // its memo is shown to you only.
  /** `text` as a payment request link: applied, and true; else false. */
  const applyRequestLink = (text) => {
    const request = parsePaymentRequestLink(text);
    if (!request || opts.compound) return false;
    // one of your own requests opens as Your Payment Request, not as a send (K iOS
    // PaymentRequestSheetPresenter / OwnPaymentRequestView)
    if (isOwnPaymentRequest(request)) {
      showOwnPaymentRequest(request);
      state.recipientInput = "";
      const field = handle?.el?.querySelector("#recipient");
      if (field) field.value = "";
      return true;
    }
    state.request = request;
    // who made it: their .kachat name, checked on chain before the seal turns green (K iOS)
    state.requester = null;
    if (request.creator) {
      const creator = request.creator;
      requesterName(creator).then((found) => {
        if (state.request?.creator !== creator) return;
        state.requester = found;
        const box = handle?.el?.querySelector("#send-request");
        if (box) box.innerHTML = unitText(requestHtml()); else paint();
      });
    }
    state.recipientInput = request.address;
    const input = handle?.el?.querySelector("#recipient");
    if (input) input.value = request.address;
    // the exact amount is what's sent: the field goes back to KAS for it; Any Amount (K 5.6 c0c4ee64)
    // leaves the keypad empty for the payer
    amountField.fiat = false;
    if (isAnyAmountRequest(request)) { amountField.reset(); state.amountText = ""; } else setAmountKas(paymentRequestAmountText(request));
    // an earlier Max, finished or still being worked out, must not recalculate over it (KaPay iOS 2da5f4b)
    maxSeq += 1;
    state.fillingMax = false;
    state.maxMode = false;
    state.maxPin = null;
    state.maxCapped = false;
    state.error = "";
    lookup.now();
    scheduleEstimate();
    return true;
  };
  /** The request being paid when its amount is fixed; null for none or Any Amount (K 5.6 c0c4ee64). */
  const fixedRequest = () => (state.request && !isAnyAmountRequest(state.request) ? state.request : null);
  const clearRequest = () => {
    state.request = null;
    state.recipientInput = "";
    amountField.reset();
    state.amountText = "";
    state.maxMode = false;
    lookup.now();
  };
  const requestHtml = () => {
    const r = state.request;
    if (!r) return "";
    // "Requested by" over the requester's card (K iOS PaymentRequestSummary): the seal is green only
    // once their .kachat name resolves back to them on chain; your saved name for them otherwise
    const saved = r.creator ? entryFor(r.creator) : null;
    const who = state.requester;
    const verified = Boolean(who?.verified);
    const maker = r.creator
      ? `<div class="sk-status ${verified ? "good" : ""}">${verified ? SEAL_FILL : PERSON_CIRCLE}<span>Requested by</span></div>
         ${addressResolutionHtml({ address: r.creator, name: who?.name || (saved ? entryName(saved) : null) })}
         ${r.creator.toLowerCase() !== r.address.toLowerCase() ? '<div class="muted tiny">Signed by their chatting address. The payment goes to the address above.</div>' : ""}`
      : `<div class="sk-status bad">${ICONS.warning || ICONS.xCircle}<span>Not signed: who made this request can't be confirmed.</span></div>`;
    return `
      <div class="sk-card pay-request">
        <div class="sk-label">Requested</div>
        <div class="strong">${esc(paymentRequestAmountLabel(r, KAS_UNIT))}</div>
        ${r.memo ? `<div class="small">${esc(r.memo)}</div>` : ""}
        <div class="muted tiny">${r.toChattingAddress ? "Sent as a plain payment: the memo is for you only." : "Paid to their spending address."}</div>
        ${maker}
      </div>`;
  };

  // --- Step 1, To --------------------------------------------------------------------------
  const drawTo = (direction) => {
    const step = showStep({
      screen: "send-to",
      title: screenTitle(),
      question: "Who are you sending to?",
      bodyHtml: `
        ${titleLine()}
        ${recipientCardHtml({ input: state.recipientInput, status: recipientStatus(), ownAddresses: offersOwn() })}
        <div id="send-request">${requestHtml()}</div>`,
      onCancel: () => opts.onClose?.(),
      canContinue: () => Boolean(state.recipient) && !state.resolving,
      onContinue: () => go(afterRecipient()),
      direction,
    });
    handle = step;
    const input = step.body.querySelector("#recipient");
    input.oninput = () => {
      if (applyRequestLink(input.value)) return;
      state.recipientInput = input.value;
      // another recipient typed over a request's address: the request no longer applies
      if (state.request && input.value.trim().toLowerCase() !== state.request.address) state.request = null;
      lookup.schedule();
    };
    input.onkeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing || !state.recipient || state.resolving) return;
      event.preventDefault();
      go(afterRecipient());
    };
    step.body.querySelector("#paste").onclick = async () => {
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (applyRequestLink(text)) return;
        setRecipientText(text);
      } catch {
        toast("Clipboard unavailable - paste with ⌘V or Ctrl+V instead.");
      }
    };
    step.body.querySelector("#scan").onclick = async () => {
      const code = await scanQr({ title: "Scan QR Code", hint: "Point camera at a Kaspa address QR code" });
      if (!code || !here()) return;
      // a KaChat payment request first; else a payment URI's address, without its ?amount=... query
      if (applyRequestLink(String(code))) return;
      setRecipientText(String(code).trim().split("?")[0]);
    };
    bindAddressBookButton(step.body, (address) => setRecipientText(address));
    bindOwnAddresses(step.body);
    // The cursor in the field on arrival (iOS focusOnAppear), after what's already there.
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch { /* fine */ }
  };
  // Your Other Addresses (K iOS 5.6 47463893, owner 2026-12-17; K-Desktop sendKaspaOwnChoices): the ones holding Kaspa,
  // the most first, then Fresh Address. Never the one it's sent from when that's fixed; the Chatting Address only then,
  // being what a send leaves from otherwise.
  let ownEntries = null;
  let findingOwn = false;
  const offersOwn = () => !opts.compound && !state.request;
  const ownChoices = () => {
    const fixedFrom = opts.lockedSource ? String(opts.fromAddress || "").toLowerCase() : null;
    const held = (sompi) => `${trimmedKas(sompi)} ${KAS_UNIT}`;
    const funded = (sompi) => sompi != null && BigInt(sompi) > 0n;
    const items = [];
    if (fixedFrom && ownEntries?.main && ownEntries.main.toLowerCase() !== fixedFrom && funded(ownEntries.mainBalance)) {
      items.push({ title: "Chatting Address", hint: held(ownEntries.mainBalance), icon: OWN_ICON.plus, action: () => pickOwn(ownEntries.main, "Chatting Address") });
    }
    const spending = (ownEntries?.rows || []).filter((r) => funded(r.balanceSompi) && r.address.toLowerCase() !== fixedFrom)
      .sort((a, b) => (BigInt(b.balanceSompi) > BigInt(a.balanceSompi) ? 1 : BigInt(b.balanceSompi) < BigInt(a.balanceSompi) ? -1 : 0));
    for (const r of spending) {
      const label = r.label || `Address #${r.index}`;
      items.push({ title: label, hint: `${held(r.balanceSompi)}${r.quantum ? ` · ${r.spent ? "Not Quantum Protected" : "Quantum Protected"}` : ""}`, icon: r.quantum ? OWN_ICON.shield : OWN_ICON.plus, action: () => pickOwn(r.address, label) });
    }
    items.push({ title: "Fresh Address", hint: "Quantum Protected", startsGroup: items.length > 0, icon: OWN_ICON.plus, action: pickFresh });
    return items;
  };
  const pickOwn = (address, name, accountId = null) => {
    if (!here() || flow.current !== "to") return;
    state.ownPick = { address, name, accountId };
    setRecipientText(address);
  };
  /** Reserved once and given again until a send uses it, so picking it and leaving uses nothing up. */
  const pickFresh = async () => {
    if (findingOwn) return;
    findingOwn = true;
    const pill = () => handle?.el?.querySelector("#own-addresses");
    pill()?.classList.add("busy");
    const typed = state.recipientInput;
    let fresh = null;
    try { fresh = await wallet.freshSelfSendAddress(); } catch { fresh = null; }
    findingOwn = false;
    pill()?.classList.remove("busy");
    if (fresh?.reserved) loadChatting().then((main) => noteFreshAddress(main, fresh.address));
    // something else typed, or the step left, meanwhile
    if (!here() || flow.current !== "to" || state.recipientInput !== typed) return;
    if (!fresh) {
      const problem = handle.el.querySelector("#own-problem");
      if (problem) { problem.textContent = "Couldn't reach the network. Try again in a moment."; problem.hidden = false; }
      return;
    }
    pickOwn(fresh.address, "Fresh Address", fresh.accountId);
  };
  const bindOwnAddresses = (root) => {
    const pill = root.querySelector("#own-addresses");
    if (!pill) return;
    bindActionPanel(pill, { label: "Your Other Addresses", below: "auto", items: ownChoices });
    // the saved balances at once, the nodes' when they're in
    savedOwnAddresses().then((saved) => { ownEntries ??= saved; }).catch(() => {});
    loadOwnAddressRows().then((loaded) => { ownEntries = loaded; }).catch(() => {});
  };
  const paintRecipient = () => {
    const status = handle.el.querySelector("#recipient-status");
    if (!status) return;
    status.innerHTML = unitText(recipientStatusHtml({ input: state.recipientInput, status: recipientStatus() }));
    const request = handle.el.querySelector("#send-request");
    if (request) request.innerHTML = unitText(requestHtml());
    const own = handle.el.querySelector("#own-addresses");
    if (own) own.hidden = !offersOwn();
    handle.refresh();
  };

  // --- Step 2, From: the addresses holding Kaspa, one list (K iOS 5.6 47463893: "no pills") ----
  let fromList = null;
  const drawFrom = (direction) => {
    const back = backFrom("from");
    const several = allowsSeveral();
    const step = showStep({
      screen: "send-from",
      title: screenTitle(),
      question: "Where are you sending from?",
      className: "ss-from-step",
      bodyHtml: `${titleLine()}${stepNoteHtml(several ? MULTI_PICK_TEXT.several : MULTI_PICK_TEXT.single)}
        <div id="from-list"></div><p class="ss-note error" id="from-problem" hidden>${esc(QUANTUM_PAYS_ITSELF)}</p>`,
      onBack: back ? () => go(back) : null,
      onCancel: () => opts.onClose?.(),
      canContinue: () => state.picks.length > 0 && !quantumPaysItself(),
      onContinue: () => go("amount"),
      direction,
    });
    handle = step;
    const to = String(state.recipient?.address || "").trim().toLowerCase();
    // one picked for a request: the Chatting Address to start with
    if (!several && state.picks.length !== 1) state.picks = opts.fromAddress && !opts.chooseFrom ? [{ kind: isChattingSource() ? "main" : "spending", index: isChattingSource() ? null : opts.source.index, address: opts.fromAddress, label: state.sourceLabel, balanceSompi: 0n }] : [];
    // left without its coins by several ticked before (a request pasted since)
    if (state.picks.length === 1 && state.coins == null && !state.coinsUnread && loadingAddress !== opts.fromAddress) load();
    fromList = mountMultiPickList(step.body.querySelector("#from-list"), {
      single: !several,
      picks: state.picks,
      // a quantum-protected address can't pay itself; Fund This Address leaves the one it funds out
      exclude: [/^kaspa(test)?:p/.test(to) ? to : null, opts.chooseFrom ? to : null],
      onChange: (picks) => { if (!state.sending) applyPicks(picks); },
    });
    paintFromChoice();
  };
  const paintFromChoice = () => {
    const problem = handle?.el?.querySelector("#from-problem");
    if (problem) problem.hidden = !quantumPaysItself();
    handle?.refresh();
  };
  /** The ticks changed: one is an ordinary send from it; two or more a Multi Send; none, nothing to continue with. */
  const applyPicks = (picks) => {
    const wasMulti = isMulti();
    const before = picksKey();
    state.picks = picks;
    if (picks.length === 1) {
      const pick = picks[0];
      // ticking two let the last address's coins go: back on it, they're read again
      const same = !wasMulti && String(opts.fromAddress || "").toLowerCase() === pick.address.toLowerCase() && (state.coins != null || loadingAddress === pick.address);
      if (!same) {
        opts.source = pick.kind === "spending" ? { kind: "spending", index: pick.index } : { kind: "main" };
        opts.fromAddress = pick.address;
        state.sourceLabel = pick.kind === "spending" ? pick.label : null;
        if (pick.kind === "main") state.chatting = pick.address;
        resetForSource();
      }
    } else if (picks.length >= 2 && before !== picksKey()) {
      const maxed = state.maxMode;
      dropEstimates();
      // what the list says they hold, until the node's answer for what they can spend
      state.multiAvailable = picks.reduce((all, pick) => all + pick.balanceSompi, 0n);
      const key = picksKey();
      wallet.multiSendBalance(picks).then((sompi) => {
        if (picksKey() !== key) return;
        state.multiAvailable = sompi;
        paint();
      }).catch(() => {});
      if (maxed) setAmountKas("");
      scheduleEstimate();
    }
    paintFromChoice();
  };
  /** Fee estimate, Max and coin control follow the new address (coin control resets). */
  const dropEstimates = () => {
    // a Max still being worked out for the previous From counts for nothing
    maxSeq += 1;
    // the last address's fee estimate, waiting or on its way, is not this one's
    clearTimeout(estimateTimer);
    estimateSeq += 1;
    // and neither one, answering late, clears its spinner any more: cleared here, or Max and the
    // Review would stay "working out the fee" for good (audit 2026-11-13)
    state.estimating = false;
    state.fillingMax = false;
    state.maxCapped = false;
    state.coins = null;
    state.heldCoins = [];
    state.selected = null;
    state.customFeeKas = null;
    state.maxMode = false;
    state.maxPin = null;
    state.base = null;
    state.multiPlan = null;
    state.feeError = "";
    state.error = "";
  };
  const resetForSource = () => {
    dropEstimates();
    paint();
    load();
  };
  // --- Step 3, the amount on the keypad (iOS KaspaKeypadAmountEntry) ----------------------
  const chipsHtml = () => {
    const name = recipientName();
    return stepChipsHtml([
      { label: "To", value: name || state.recipient?.address || state.recipientInput, isAddress: !name },
      { label: "From", value: sourceTitle() },
    ]);
  };
  /** Under the typed amount: what's wrong with it, else what's available. */
  const amountFootnote = () => {
    if (quantumPaysItself()) return QUANTUM_PAYS_ITSELF;
    if (state.coinsUnread) return COINS_UNREAD;
    if (state.error) return state.error;
    if (exceedsBalance()) return coinsHeld() ? wallet.HELD_COINS_MESSAGE : isMulti() ? "This is more than the addresses you picked hold." : "This is more than the address you're sending from holds.";
    if (state.maxMode && state.maxCapped) return MAX_CAPPED_NOTE;
    const available = spendableSompi();
    return available != null ? `Available: ${trimmedKas(available)} ${KAS_UNIT}` : "";
  };
  const fiatText = (kas) => (price() ? wallet.formatFiat(kasNumberToSompi(kas), state.price) : "");
  const amountEntryOptions = () => ({
    typed: amountField.display,
    unit: amountField.fiat ? state.currency.toUpperCase() : KAS_UNIT,
    conversion: amountField.conversion(price(), fiatText),
    switchText: amountField.fiat ? KAS_UNIT : state.currency.toUpperCase(),
    canSwitch: price() > 0,
    stalePrice: priceGuard.stale(),
    showsMax: true,
    maxEnabled: Boolean(state.recipient) && (isMulti() ? state.multiAvailable != null : state.coins != null),
    estimatingMax: state.fillingMax,
    footnote: amountFootnote(),
    footnoteError: state.coinsUnread || Boolean(state.error) || exceedsBalance() || quantumPaysItself(),
  });
  const requestAmountHtml = () => `
    ${reviewAmountHtml({ eyebrow: "You're sending", amountText: `${trimmedKas(amountSompi() ?? 0n)} ${KAS_UNIT}`, fiatText: reviewFiat() })}
    ${requestHtml()}
    ${exceedsBalance() ? '<p class="ss-footnote error">This is more than the address you\'re sending from holds.</p>' : ""}`;
  const drawAmount = (direction) => {
    const back = backFrom("amount");
    const step = showStep({
      screen: "send-amount",
      title: screenTitle(),
      // A request's amount is fixed: no keypad, the request itself instead. Any Amount keeps the keypad.
      className: fixedRequest() ? "ss-amount-step" : "ss-keypad-step ss-amount-step",
      bodyHtml: `<div id="amount-chips">${chipsHtml()}</div>
        ${fixedRequest() ? `<div class="ss-review-stack" id="amount-request">${requestAmountHtml()}</div>` : keypadAmountEntryHtml(amountEntryOptions())}`,
      onBack: back ? () => go(back) : null,
      onCancel: () => opts.onClose?.(),
      continueTitle: "Review",
      canContinue: canReview,
      onContinue: () => go("review"),
      direction,
    });
    handle = step;
    if (!fixedRequest()) {
      bindKeypad(step.body, (key) => {
        if (fixedRequest() || state.sending) return false;
        // the price went out of date since: this key was meant for your currency, so it isn't typed as KAS
        if (priceGuard.backToKas()) { paintAmount(); return false; }
        const next = applyKeypadKey(key, amountField.display, amountField.fiat ? 2 : 8);
        if (next === amountField.display) return false;
        // A key press stops treating the amount as Max (iOS onKeyTyped), and a Max still being
        // worked out must not land over the typed amount (audit 2026-12-05 D2, as applyRequestLink)
        maxSeq += 1;
        state.fillingMax = false;
        state.maxPin = null;
        state.maxCapped = false;
        state.maxMode = false;
        state.error = "";
        state.amountText = amountField.onInput(next, price());
        scheduleEstimate();
        paintAmount();
        return true;
      });
    }
    bindAmountActions();
    priceGuard.watch();
  };
  const bindAmountActions = () => {
    const unitSwitch = handle.el.querySelector("#unit-switch");
    if (unitSwitch) unitSwitch.onclick = () => { if (!priceGuard.stale()) amountField.toggle(price()); else priceGuard.backToKas(); paintAmount(); };
    const max = handle.el.querySelector("#max");
    if (max) max.onclick = async () => { await fillMax(); paint(); };
  };
  const paintAmount = () => {
    const el = handle.el;
    el.querySelector("#amount-chips").innerHTML = unitText(chipsHtml());
    const request = el.querySelector("#amount-request");
    if (request) request.innerHTML = unitText(requestAmountHtml());
    else paintKeypadAmountEntry(el, amountEntryOptions());
    bindAmountActions();
    handle.refresh();
  };

  // --- Step 4, the review: the swipe-up screen ----------------------------------------------
  const feeText = () => {
    const fee = shownFeeSompi();
    return fee == null ? null : `${trimmedKas(fee)} ${KAS_UNIT}`;
  };
  const reviewFiat = () => {
    const sompi = amountSompi();
    return sompi != null && state.price?.price ? wallet.formatFiat(sompi, state.price) : "";
  };
  /** A Multi Send's From (K iOS 5.6): every address with what leaves it (they add up to Total), and where the rest goes. */
  const multiFromHtml = () => {
    const plan = multiPlanNow();
    if (!plan) return reviewRowHtml("From", esc(sourceTitle()));
    const name = (address) => pickTitle(state.picks.find((pick) => pick.address === address));
    const rest = plan.change <= 0n ? "" : plan.changeGoesToFresh
      ? `The other ${trimmedKas(plan.change)} ${KAS_UNIT} on ${name(plan.changeOwner)} moves to a new quantum-protected address of yours, because this send puts its key on chain.`
      : `What's left (${trimmedKas(plan.change)} ${KAS_UNIT}) goes back to ${name(plan.changeOwner)}.`;
    const idle = state.picks.length - plan.leaving.length;
    return `<div class="ss-review-row ss-multi-row"><span class="ss-review-label">From</span>
      <span class="ss-multi-from">${plan.leaving.map((leave) => `<span class="ss-multi-from-row"><span><strong>${esc(name(leave.address))}</strong><span class="mono tiny muted">${esc(short(leave.address))}</span></span><span class="ss-multi-from-amount">${esc(`${trimmedKas(leave.sompi)} ${KAS_UNIT}`)}</span></span>`).join("")}</span>
      ${rest ? `<span class="muted tiny">${esc(rest)}</span>` : ""}
      ${idle > 0 ? `<span class="muted tiny">${esc(`Addresses you picked that this amount doesn't need: ${idle}. Nothing leaves them.`)}</span>` : ""}</div>`;
  };
  const reviewHtml = () => {
    const sompi = amountSompi();
    const fee = shownFeeSompi();
    let total = '<span class="muted">—</span>';
    if (sompi != null && sompi > 0n && fee != null && !state.estimating) total = `<strong>${esc(`${trimmedKas(sompi + fee)} ${KAS_UNIT}`)}</strong>`;
    else if (state.estimating) total = '<span class="spinner small-spin"></span>';
    const amountText = sompi != null && sompi > 0n ? `${trimmedKas(sompi)} ${KAS_UNIT}` : (state.estimating || state.coins == null ? null : "—");
    return `
      ${reviewAmountHtml({ eyebrow: opts.compound ? "Consolidating" : "You're sending", amountText, fiatText: reviewFiat() })}
      ${reviewCardHtml([
        opts.compound
          ? reviewRowHtml("To", isQuantumSource() ? "A new quantum-protected address of this account" : "This address (consolidating)")
          : reviewPartyHtml({ label: "To", name: recipientName(), address: state.recipient?.address || "" }),
        isMulti() ? multiFromHtml() : reviewPartyHtml({ label: "From", fallbackName: sourceTitle(), address: opts.fromAddress }),
        reviewRowHtml("Total", total),
      ])}
      ${requestHtml()}
      ${feeControlsHtml({
        tier: state.tier,
        custom: state.customFeeKas != null,
        estimating: state.estimating,
        feeText: feeText(),
        showsCoinControl: !isQuantumSource() && !isMulti(),
        coinSummary: coinSummary(state.selected),
        editPill: true,
        short: feeSection.isShort({ tier: state.tier, custom: state.customFeeKas != null }),
      })}
      ${reviewNoteHtml()}`;
  };
  /** Under the fee: what's wrong, with Try Again when it's the fee (or the coins) that couldn't be
   *  worked out, which would otherwise keep the swipe off for good (KaPay iOS 1652437); else why
   *  Max or Compound isn't the whole balance. */
  const reviewNoteHtml = () => {
    const message = state.coinsUnread ? COINS_UNREAD : (state.error || state.feeError || (overBalance() ? NOT_ENOUGH_FOR_FEE : ""));
    if (message) {
      return `<p class="error-text small center-text">${esc(message)}</p>
        ${state.error && !state.coinsUnread ? "" : '<p class="center-text"><button class="link-button small" id="fee-retry">Try Again</button></p>'}`;
    }
    if (tooManyPicked()) return `<p class="error-text small center-text">${esc(`One transaction can spend ${MAX_SEND_INPUT_LIMIT} coins. Pick fewer in UTXO Selection.`)}</p>`;
    const behind = state.estimating ? 0 : coinsLeftBehind();
    const quantumNotes = [opts.compound && isQuantumSource() ? QUANTUM_COMPOUND_NOTE : "", behind ? coinsLeftBehindNote(behind) : ""].filter(Boolean);
    if (quantumNotes.length) return quantumNotes.map((note) => `<p class="ss-footnote">${esc(note)}</p>`).join("");
    if ((state.maxMode || opts.compound) && state.maxCapped && !state.estimating) {
      return `<p class="ss-footnote">${esc(opts.compound ? COMPOUND_CAPPED_NOTE : MAX_CAPPED_NOTE)}</p>`;
    }
    return "";
  };
  // one line on a quiet network (K iOS f4e704f4)
  const feeSection = createFeeSection({ onOpen: () => paintReview(), isShown: () => Boolean(handle?.swipe && handle.el?.isConnected) });
  const drawReview = (direction) => {
    // the recipient changed after the amount was typed: its own output script is priced again,
    // rather than the swipe being refused once for a fee the Review could have shown
    if (isMulti() && !state.maxMode && !multiPlanNow()) scheduleEstimate();
    else if (!state.maxMode && !opts.compound && state.base && state.estimatedFor !== (state.recipient?.address || null)) scheduleEstimate();
    const back = backFrom("review");
    const swipe = showSwipeUp({
      screen: "send-review",
      title: opts.compound ? "Compound UTXOs" : "Review",
      onBack: back ? () => go(back) : null,
      onCancel: () => opts.onClose?.(),
      barTitle: opts.compound ? "Swipe up to Consolidate" : "Swipe up to Send",
      labels: opts.compound ? SWIPE_UP_LABELS.consolidate : SWIPE_UP_LABELS.send,
      bodyHtml: reviewHtml(),
      enabled: canSend(),
      direction,
      getPreview: () => ({ amountSompi: amountSompi(), recipient: opts.compound ? null : (recipientName() || state.recipient?.address || null) }),
      getFailureMessage: () => state.error,
      onAction: doSend,
      onDone: () => opts.onClose?.(),
    });
    handle = { el: swipe.body, swipe, refresh() {} };
    bindReview();
  };
  const paintReview = ({ force = false } = {}) => {
    const swipe = handle?.swipe;
    if (!swipe || (swipe.sending && !force)) return;
    swipe.setBody(reviewHtml());
    bindReview();
    swipe.setEnabled(canSend());
  };
  const bindReview = () => {
    const body = handle.el;
    fillReviewParties(body);
    feeSection.bind(body);
    for (const button of body.querySelectorAll("[data-tier]")) {
      button.onclick = async () => {
        state.tier = button.dataset.tier;
        state.customFeeKas = null;
        if (state.maxMode || opts.compound) await fillMax();
        else if (isMulti()) { state.estimating = true; paint(); await estimate(); }
        paint();
      };
    }
    const retry = body.querySelector("#fee-retry");
    if (retry) retry.onclick = () => {
      // the coins read again, then the fee (or Max) worked out again
      state.feeError = "";
      state.coinsUnread = false;
      if (!state.maxMode && !opts.compound) state.estimating = true;
      paint();
      load();
    };
    const edit = body.querySelector("#fee-edit");
    if (edit) edit.onclick = () => { if (totalFeeSompi() != null) go("fee"); };
    const coins = body.querySelector("#coins");
    if (coins) coins.onclick = () => {
      showCoinControl({
        // the held ones too, greyed out (KaPay iOS 1652437)
        coins: [...(state.coins || []), ...(state.heldCoins || [])].sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0)),
        unavailable: heldCoinReason,
        selected: state.selected,
        labels: state.labels,
        onCancel: () => flow.go("review"),
        onDone: (selection) => {
          state.selected = selection;
          flow.go("review");
          // coins picked anew: a Max amount (or a Compound's, KaPay iOS 2da5f4b) is worked out again,
          // else the fee
          (state.maxMode || opts.compound ? fillMax() : estimate()).then(paint);
          paint();
        },
      });
    };
  };

  // --- the fee editor (iOS feeStep): the typed total, never under the Normal fee -------------
  const drawFee = (direction) => {
    // the fee the Review shows (K iOS totalFeeSompi, what its plan pays): a Multi Send's can hold more than was picked
    const shown = isMulti() ? shownFeeSompi() ?? totalFeeSompi() : totalFeeSompi();
    handle = showFeeEditor({
      screen: "send-fee",
      feeSompi: shown,
      minimumSompi: normalFeeSompi(),
      direction,
      onCancel: () => go("review"),
      onConfirm: async (sompi) => {
        // given back unchanged, it stays as it was: taken as typed, a Multi Send's would grow at every Confirm
        if (isMulti() && multiPlanNow() && BigInt(sompi) === shown) { go("review"); return; }
        state.customFeeKas = Number(sompi) / 1e8;
        go("review");
        if (state.maxMode || opts.compound) { await fillMax(); paint(); }
        else if (isMulti()) { state.estimating = true; paint(); await estimate(); paint(); }
      },
    });
  };

  // --- sending ---------------------------------------------------------------------------
  /** Your own Fresh Address was paid, or may have been: the next one is another. */
  const noteOwnUsed = () => {
    if (!opts.compound && state.ownPick?.accountId) wallet.noteSelfSendUsed(state.recipient.address, state.ownPick.accountId).catch(() => {});
  };
  const doSend = async () => {
    const swipe = handle?.swipe;
    if (!canSend()) {
      // the swipe-up screen shows this as Failed, with Try Again
      state.error = state.error || state.feeError || (totalFeeKas() == null || state.estimating || state.fillingMax ? "Still working out the network fee. Try again in a moment." : "Not enough Kaspa for this amount plus the network fee.");
      return;
    }
    state.sending = true;
    state.error = "";
    swipe?.setBusy(true);
    const fee = totalFeeKas();
    // the From address on the review: a key of any other address (another window switched
    // accounts meanwhile) is refused before anything is built
    const fromAddress = opts.fromAddress;
    const multi = isMulti() ? multiPlanNow() : null;
    const slowSources = multi
      ? Object.fromEntries(state.picks.map((pick) => [pick.address, pick.kind === "spending" ? pick.index : null]))
      : { [fromAddress]: opts.source?.kind === "spending" ? opts.source.index : null };
    try {
      // a last word from the screen that opened this send (a Swap deposit another window may have
      // paid meanwhile, audit 2026-12-05 S2): its reason refuses the send, nothing built
      const refused = opts.beforeSend ? await opts.beforeSend() : null;
      if (refused) throw new Error(String(refused));
      let result;
      if (opts.compound) {
        // the coins picked in Coin Control (KaPay iOS 2da5f4b); else past 80 coins, the largest 80
        // the amount was worked out from, in one transaction
        const picked = selectedOutpoints();
        const chunk = !picked && state.coins ? oneTransactionChunk(state.coins) : null;
        result = await wallet.compound(opts.source, fee.toFixed(8), { fromAddress, outpoints: picked || (chunk ? chunk.map((c) => c.key) : null) });
      } else if (multi) {
        // several addresses, one transaction (K iOS 5.6): built again from the coins of now, refused when it would pay
        // more than the Review or spend from other addresses
        result = await wallet.sendMulti({
          picks: state.picks, recipient: state.recipient.address, amountSompi: multi.amount, max: state.maxMode, extraFeeSompi: multi.extraSompi,
          expectedFeeSompi: multi.feeSompi, expectedFrom: new Set(multi.leaving.map((leave) => leave.address)),
        });
      } else if (state.maxMode) {
        const pin = state.maxPin;
        if (!maxPinCurrent(pin, { sourceAddress: fromAddress, totalFeeSompi: totalFeeSompi(), selection: selectedOutpoints() }) || pin.amountSompi !== amountSompi()) {
          // worked out for another fee, coin pick or address: never sent as it stands
          const changed = new Error(MAX_AMOUNT_CHANGED_MESSAGE);
          changed.code = MAX_AMOUNT_CHANGED;
          throw changed;
        }
        result = await wallet.send({
          source: opts.source, destination: state.recipient.address, max: true,
          totalFeeKas: fee.toFixed(8), selectedOutpoints: selectedOutpoints(),
          maxAmountSompi: pin.amountSompi, maxOutpoints: pin.outpoints, fromAddress,
          // on the tap alone, no password (KaPay iOS 5848fb0)
          askPassword: false,
        });
      } else {
        const tip = Math.max(0, fee - (state.base?.sdkBaseKas || 0));
        result = await wallet.send({
          source: opts.source, destination: state.recipient.address,
          amountKas: state.amountText, tipKas: tip.toFixed(8), selectedOutpoints: selectedOutpoints(), fromAddress,
          // what the review shows: a send rebuilt from other coins that would pay more stops
          expectedFeeSompi: shownFeeSompi(),
          askPassword: false,
        });
      }
      const txid = (result?.txids || [])[result?.txids?.length - 1] || "";
      // the payment is out: whatever the caller does next can't turn it into "Failed"
      try { opts.onSent?.({ txid }); } catch (error) { logWarn("[KaPay] after a send:", error); }
      noteOwnUsed();
      const sent = {
        txid,
        amountSompi: result?.amountSompi ?? result?.result?.summary?.amountSompi ?? amountSompi(),
        // the name it went to when it has one, as the Review said (K Sent: recipientName ?? address)
        recipient: opts.compound ? null : (recipientName() || state.recipient.address),
        explorerUrl: txid ? wallet.explorerTxUrl(txid) : null,
      };
      // on Sending until it's in a block, ten seconds at most, then Still Waiting with Raise the Fee (K iOS
      // 5.6 SlowSends). A Compound moves nothing out, so it isn't watched.
      let waiting = null;
      if (txid && !opts.compound) {
        try {
          waiting = await landOrWait({ txid, recipient: state.recipient.address, sources: slowSources, keepsAmount: swapDeposit || opts.keepsAmount === true });
        } catch { waiting = null; }
      }
      if (waiting && swipe) {
        showStillWaiting(swipe, {
          item: waiting, txid, sent, onLeave: () => opts.onClose?.(),
          onRaise: () => showRaiseFee({ id: waiting.id, onClose: () => opts.onClose?.() }),
        });
      } else swipe?.setSent(sent);
      swipe?.setBusy(false);
    } catch (error) {
      state.sending = false;
      // the password prompt was cancelled: nothing was sent, the review comes back as it was
      if (error?.code === wallet.SEND_CANCELLED) { swipe?.returnToForm(); return; }
      if (error?.code === MAX_AMOUNT_CHANGED && opts.compound) { compoundChanged(swipe); return; }
      if (error?.code === MAX_AMOUNT_CHANGED) { maxChanged(error, swipe); return; }
      if (error?.code === SEND_FEE_CHANGED || error?.code === wallet.MULTI_CHANGED) { feeChanged(error, swipe); return; }
      // it went out but the network's answer was lost: it may land, so the caller treats it as
      // sent (K iOS d88891ea onOutcomeUnknown: Swap's deposit isn't paid twice)
      if (error?.code === SEND_OUTCOME_UNKNOWN) { noteOwnUsed(); try { opts.onOutcomeUnknown?.({ txid: error.txid || error.txId || "" }); } catch { /* the caller's */ } }
      logWarn("[KaPay] send failed:", error);
      state.error = friendlySendError(error);
      swipe?.setBusy(false);
      // Try Again shows the review with the error under the fee.
      if (handle?.swipe === swipe) paintReview({ force: true });
    }
  };

  /** Nothing was sent: built from today's coins the send would pay more than the review showed
   *  (KaPay iOS 1652437 SendFeeChangedError). The review now shows the fee the send said it pays,
   *  with the error under it, and the next swipe pays exactly that. Working the estimate out again
   *  wouldn't do: it would give the same number and refuse again. Anything changed on the review
   *  (amount, recipient, speed, coins) drops it. */
  const feeChanged = (error, swipe) => {
    state.error = error.message;
    swipe?.returnToForm();
    if (isMulti()) {
      // who pays may have changed as well: the plan is worked out again
      state.multiPlan = null;
      (state.maxMode ? fillMax() : estimate()).then(() => { state.error = error.message; paint(); });
      return;
    }
    state.feeRise = { sompi: error.feeSompi, key: reviewKey() };
    if (handle?.swipe === swipe) paintReview({ force: true });
  };

  /** Nothing was sent: one of the coins a Compound was reviewed with is gone. The coins are read
   *  again and the review shows what's there now. */
  const compoundChanged = (swipe) => {
    state.error = MAX_AMOUNT_CHANGED_MESSAGE;
    const address = opts.fromAddress;
    readCoins(address).then((current) => {
      if (!current) return;
      // a picked coin that's gone leaves the pick, or every swipe would stop here again
      if (state.selected && state.coins) {
        const left = new Set(state.coins.map((coin) => coin.key));
        state.selected = new Set([...state.selected].filter((key) => left.has(key)));
        if (!state.selected.size) state.selected = null;
      }
      return fillMax().then(() => { state.error = MAX_AMOUNT_CHANGED_MESSAGE; paint(); });
    }).catch(() => {});
    swipe?.returnToForm();
    if (handle?.swipe === swipe) paintReview({ force: true });
  };

  /** Nothing was sent: Max no longer matched the coins or the fee. The review comes back with the
   *  new amount (the engine's, when it says) and the person slides again. */
  const maxChanged = (error, swipe) => {
    const selection = selectedOutpoints();
    if (Array.isArray(error.outpoints) && error.amountSompi != null && error.amountSompi > 0n) {
      state.maxPin = {
        outpoints: error.outpoints, amountSompi: error.amountSompi, feeSompi: error.feeSompi, coinsLeftBehind: coinsLeftBehind(),
        sourceAddress: opts.fromAddress, totalFeeSompi: totalFeeSompi(), selectionKey: selectionKey(selection),
      };
      setAmountKas(wallet.sompiToKasText(error.amountSompi));
      state.error = MAX_AMOUNT_CHANGED_MESSAGE;
      // the coins behind Available and Coin Control too (the pin above stays the engine's)
      const address = opts.fromAddress;
      readCoins(address).then((current) => { if (current) paint(); }).catch(() => {});
    } else {
      // checked here before anything was asked: Max is worked out again for what's on screen now
      fillMax().then(() => { if (state.maxMode) state.error = MAX_AMOUNT_CHANGED_MESSAGE; paint(); });
    }
    swipe?.returnToForm();
    if (handle?.swipe === swipe) paintReview({ force: true });
  };

  /** A send locked to one address is acted on by its index (or the chatting key): refused, before
   *  anything is typed, when that index's address isn't the one shown - an account switched under
   *  it (K-Desktop 6dfa609, audit 2026-11-28 L7). The send itself checks the key by address too. */
  async function checkLockedSource() {
    if (!opts.lockedSource || !opts.fromAddress) return;
    let derived = null;
    try {
      const view = await vault.readAccounts();
      const saved = await wallet.cachedAddresses(view.activeAccountId);
      if (opts.source?.kind === "spending") {
        const index = opts.source.index;
        derived = saved?.spending?.[index] || (await wallet.spendingAddressRange(index, 1))[index] || null;
      } else {
        derived = saved?.main || null;
      }
    } catch { derived = null; }
    if (!lockedSourceMismatch({ expectedAddress: opts.fromAddress, derivedAddress: derived })) return;
    toast(LOCKED_SOURCE_NOT_IN_ACCOUNT);
    opts.onClose?.();
  }

  // --- start -----------------------------------------------------------------------------
  if (!opts.compound && opts.amountSompi != null && BigInt(opts.amountSompi) > 0n) setAmountKas(wallet.sompiToKasText(BigInt(opts.amountSompi)));
  if (!opts.compound && state.recipientInput) {
    if (applyRequestLink(state.recipientInput)) requestFromLink = true;
    else lookup.now();
  }
  // iOS initialStep: Compound on the review; a request or a pre-filled recipient after To.
  // A Swap sale's deposit opens on the Review (K iOS bbb15042).
  flow.go(opts.compound || swapDeposit ? "review" : (state.request || state.recipientInput ? afterRecipient() : "to"));
  load();
  checkLockedSource();
  loadChatting().then(() => paint());
  // the recipient card marks one of your own addresses (iOS 56f004f); a request link it opened with
  // that turns out to be your own shows as Your Payment Request instead (K iOS)
  loadOwnAddresses().then((changed) => {
    if (state.request && isOwnPaymentRequest(state.request)) {
      const own = state.request;
      clearRequest();
      showOwnPaymentRequest(own);
      flow.go("to");
      return;
    }
    if (changed) paint();
  });
}

function friendlySendError(error) {
  // word for word: the swipe-up screen knows it by its message and shows "Not confirmed" with only
  // Done, since it may have gone through (KaPay 953b255)
  if (error?.code === SEND_OUTCOME_UNKNOWN) return SEND_OUTCOME_UNKNOWN_MESSAGE;
  const message = String(error?.message || error || "");
  if (/storage mass/i.test(message)) return "This amount can't be sent from these coins without leaving a tiny change output the network rejects. Try a slightly different amount, or Compound UTXOs first.";
  if (/insufficient/i.test(message)) return NOT_ENOUGH_FOR_FEE;
  // the node's "already spent by transaction ... in the mempool" (K audit 2026-12-17, K-Desktop 65c3ef9)
  if (/already spent by transaction/i.test(message) && /mempool/i.test(message)) return "An earlier payment from this address is still waiting for the network, so it can't pay again yet. Try again later, or pay from another address.";
  if (/not connected|timed out|timeout/i.test(message)) return "Couldn't reach the Kaspa network. Try again in a moment.";
  return message || "Send failed.";
}

// --- UTXO Selection (K iOS b0f0a4e6 renamed Coin Control): iOS CoinControlView --------------------------------------------------------

export function showCoinControl({ coins, selected, labels = {}, unavailable = () => null, onCancel, onDone }) {
  // Coins a send can't spend (`unavailable(coin)` says why) are listed greyed out and never picked,
  // so a selection can't be made of coins the send would refuse; coins spent since they were picked
  // drop out of the selection (KaPay iOS 1652437 CoinControlView).
  const available = coins.filter((c) => !unavailable(c));
  const availableKeys = new Set(available.map((c) => c.key));
  const picked = new Set([...(selected || [])].filter((key) => availableKeys.has(key)));
  let menuOpen = false;
  const paint = () => {
    const total = available.filter((c) => picked.has(c.key)).reduce((sum, c) => sum + c.amount, 0n);
    render(`
      <header class="navbar form-bar">
        <button class="bar-text" id="cancel">Cancel</button>
        <div class="nav-title">UTXO Selection</div>
        <button class="icon plain nav-menu accent" id="menu" aria-label="More">${ICONS.ellipsis}</button>
      </header>
      ${menuOpen ? `
        <div class="menu-sheet" role="menu">
          <button class="menu-item" id="select-all"><span>Select All</span></button>
          <button class="menu-item" id="clear"><span>Automatic (Clear Selection)</span></button>
        </div>` : ""}
      <section class="form">
        <div class="form-section">
          <div class="form-card">
            ${coins.length ? coins.map((coin) => {
              const reason = unavailable(coin);
              return `
              <button class="form-row coin${reason ? " unavailable" : ""}" data-key="${esc(coin.key)}" role="checkbox" aria-checked="${picked.has(coin.key)}"${reason ? " disabled" : ""}>
                <span class="${picked.has(coin.key) ? "accent" : "muted"}">${picked.has(coin.key) ? ICONS.circleCheck : ICONS.circle}</span>
                <span class="coin-meta">
                  ${labels[coin.key] ? `<span class="accent tiny strong">${esc(labels[coin.key])}</span>` : ""}
                  <span class="coin-amount">${esc(formatKas8(coin.amount))} KAS</span>
                  <span class="mono tiny muted">${esc(coin.transactionId.slice(0, 10))}...:${coin.index}</span>
                  ${reason ? `<span class="tiny warn-text">${esc(reason)}</span>` : ""}
                </span>
              </button>`;
            }).join("") : '<div class="form-row muted">No UTXOs found at this address.</div>'}
          </div>
          ${picked.size ? `<div class="form-footer">Selected: ${esc(formatKas8(total))} KAS (${picked.size} UTXO${picked.size === 1 ? "" : "s"})</div>` : ""}
        </div>
      </section>
      <div class="ios-bottom-bar"><button class="ios-capsule" id="confirm">${picked.size ? "Confirm Selection" : "Use Automatic Selection"}</button></div>`, "coins");
    $("#cancel").onclick = onCancel;
    $("#menu").onclick = () => { menuOpen = !menuOpen; paint(); };
    const selectAll = $("#select-all");
    if (selectAll) selectAll.onclick = () => { for (const c of available) picked.add(c.key); menuOpen = false; paint(); };
    const clear = $("#clear");
    if (clear) clear.onclick = () => { picked.clear(); menuOpen = false; paint(); };
    $("#confirm").onclick = () => onDone(picked.size ? new Set(picked) : null);
    for (const row of app.querySelectorAll(".coin")) {
      row.onclick = () => {
        const key = row.dataset.key;
        if (!availableKeys.has(key)) return;
        if (picked.has(key)) picked.delete(key); else picked.add(key);
        paint();
      };
    }
  };
  paint();
}

/** Your Payment Request (K iOS OwnPaymentRequestView): one of your own requests, opened - what it
 *  asks for, where it pays into, and Copy / Share to hand it out again. Nothing is sent. */
function showOwnPaymentRequest(request) {
  const memo = String(request.memo || "").trim();
  const link = paymentRequestUniversalLink(request);
  const handle = openPanel({
    title: "Your Payment Request", trailing: "Done", stack: true,
    body: `
      <div class="own-request">
        <div class="req-qr-amount">${esc(paymentRequestAmountLabel(request, KAS_UNIT))}</div>
        ${memo ? `<p class="muted center-text own-request-memo">${esc(memo)}</p>` : ""}
        <div class="ss-label own-request-label">${request.toChattingAddress ? "Paid to your chatting address" : "Paid to your spending address"}</div>
        ${addressResolutionHtml({ address: request.address, name: ownAddressLabel(request.address) })}
        <p class="muted small">${request.toChattingAddress
          ? "The payment lands in your chat with whoever pays, with the memo."
          : "Paid to a brand-new address of yours, used for this request only. The memo shows to whoever pays, but doesn't travel with the payment."}</p>
        <button type="button" class="ss-continue own-request-copy" id="own-copy">Copy Payment Request</button>
        ${navigator.share ? `<button type="button" class="req-share" id="own-share">${ICONS.share}<span>Share</span></button>` : ""}
      </div>`,
  });
  const copy = handle.panel.querySelector("#own-copy");
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(link); copy.textContent = "Copied"; } catch { toast("Clipboard unavailable."); }
  };
  const share = handle.panel.querySelector("#own-share");
  if (share) share.onclick = () => navigator.share({ url: link }).catch(() => {});
}
