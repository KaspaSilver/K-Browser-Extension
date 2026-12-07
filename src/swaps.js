// Swap, Buy and Sell - K iOS SwapView / SwapService, after K-Desktop ui/swaps.js, in the extension's
// panels: ChangeNOW for every coin. kUSDT through Trestly's pool, the debit card buy and their Swap and
// Buy choices are gone since Trestly closed (K iOS cf8b57dd, K-Desktop b9fb0de, owner 2026-12-07); past
// Trestly swaps still show in Buy/Sell History.
//
// - The Wallet's Swap (K 5d9bb760, owner 2026-12-01; K-Desktop d0adeed) is ChangeNOW's order itself: a
//   coin picker on either side, Kaspa always one of them, and a flip. Buying Kaspa, its Swap then asks
//   "Where should your Kaspa land?" and that step's Swap makes the exchange; selling Kaspa, From is a
//   row on the order (one of your addresses, with Max after the network fee, or Another Wallet) and
//   Swap makes the exchange there, its Send Kaspa Review opening by itself (K iOS bbb15042, K-Desktop
//   909f153). Done at the top right.
// - The Wallet's Buy is Buy Kaspa with Crypto (showSwap start "buy"): "What do you want to
//   pay with?" (USD Coin and Tether folded by network, then the rest), "Where should your Kaspa land?"
//   (a fresh address, the default, or one of yours, the Chatting Address too), then the order.
// - Sell (K 09c9e601, K-Desktop 6dfa609 / e88ea0a): "Where are you selling from?" (every address
//   holding Kaspa, the Chatting Address and quantum ones too), then "What do you want for your
//   Kaspa?", then the order. Send KAS from K sends from that address; ChangeNOW refunds to it, or to
//   the Chatting Address.
// - The order: You Pay / You Get, either typed, and its Buy Kaspa / Sell Kaspa button. It goes on to
//   its deposit screen (the QR, the address, the amount, the tag if needed, Send KAS from K when Kaspa
//   goes in, the transaction ID), checked every 10 s while it shows, then Purchase / Sale Complete
//   with Add to Portfolio.
// - Buy/Sell History has Select (Select All, Delete) and Done; a finished swap's details start with a
//   big Add to Portfolio, the same two steps as a transaction's (src/portfolio.js).
// - Nothing is sent automatically. Whichever coin is given up, the person pays it into the ChangeNOW
//   deposit address themselves (a QR), or sends Kaspa from K. Buying KAS pays out to the next
//   never-used LEGACY spending address by default, so exchange-received coins can't be chain-linked to
//   everyday spending.
// Before the first step, ChangeNOW's agreement (iOS SwapAgreementsView), per chatting address.
//
// The ChangeNOW API key never ships in the extension: every call goes to KaChat-Desktop's hosted
// relay (desktop.kachat.app/nc-proxy/), which adds the server's key to the four swap calls only
// (owner, 2026-10-23). Each call names this extension's ID (x-kachat-extension); the relay takes it
// only from an ID on its KAPAY_EXTENSION_IDS list (KaChat-Desktop Build 261). Until this ID is
// listed, or when the server has no key, Swap says "Swap is not available right now".

import { esc, toast, ICONS } from "./ui.js";
import { stepQuestionHtml, stepNoteHtml, choicePillsHtml, mountOwnAddressList } from "./send-steps.js";
import { sompiFromUserText } from "./amounts.js";
import { groupAmountInputsIn } from "./grouped-amount.js";
import { openPanel } from "./kachat-ui.js";
import { askInPanel } from "./action-panel.js";
import { ext } from "./browser.js";
import * as wallet from "./wallet.js";
import * as vault from "./vault.js";
import { drawKaspaQr } from "../shared/engine/qr.js";
import {
  KAS, CURATED_COINS, USDC_POLYGON, GROUPED_TICKERS, PINNED_GROUP_TICKERS, SWAP_UNAVAILABLE_TITLE,
  sameCoin, coinByKey, cleanSwapAmount, createChangeNowClient, createSwapQuoter, rateLine,
  displayTicker, changeNowFromAmountText, recordDepositSend, swapAmountText,
} from "../shared/ui/swap-quote.js";
import { readSwapHistory, updateSwapHistory, onSwapHistoryChange, noteChangeNowStatus } from "./swap-history.js";
import { swapHeldUnderKeys } from "./portfolio-swap-keys.js";
import { SWAP_PORTFOLIO_TEXT } from "./swap-portfolio.js";
import { WALLET_SWAP_TEXT, sideCoinPick, sideCoinQuestion, deleteSwapsTitle, DELETE_SWAPS_MESSAGE } from "./swap-start.js";
import {
  SELL_FROM_TEXT, SWAP_GUARD_TEXT, sellFromChoices, hasValidSellPick, defaultSellPick,
  saleRefundAddress, sellShortfallText, sellSendSource, lockedSourceMismatch, isOwnRegularAddress,
  saleIsShort, saleMostText, saleMaxThatPaysFee, depositHeldText, kasAmountLabel,
} from "./swap-sell-from.js";
import { quantumTagHtml } from "./manage.js";
import "./swaps.css";
import { getEndpoint } from "../shared/engine/endpoints.js";
import { extraIdName, checkPayoutExtraId, withPayoutExtraId, payoutExtraIdKept, swapAnswerMatches, swapAnswerBelowQuote } from "./swap-extra-id.js";

const RELAY_ORIGIN = "https://desktop.kachat.app";
const RELAY_ROOT = `${RELAY_ORIGIN}/nc-proxy/`;
const RELAY_PERMISSION = { origins: [`${RELAY_ORIGIN}/*`] };
// ChangeNOW's agreement (K iOS SwapAgreementsView), per chatting address. Its key is the one both
// agreements were kept under (K 5.4, 518fdc8c), so an account that agreed then isn't asked again;
// Trestly's agreement was beside it until Trestly closed (K iOS cf8b57dd). The one before K 5.4
// ("kachat-swap-disclaimer-agreed-v1") isn't read: the text changed.
const AGREEMENTS_KEY = "kachat-swap-agreements-v2";

/** The agreement (iOS SwapAgreementsView): a third party K doesn't run. */
const AGREEMENTS = Object.freeze({
  changenow: {
    title: "ChangeNOW",
    subtitle: "Coins on other networks",
    text: "Swaps between Kaspa and coins on other networks (Bitcoin, Ethereum, USDC, USDT and others) are made by ChangeNOW, a third-party exchange. K only asks ChangeNOW for a quote and a deposit address and shows the swap's status; ChangeNOW does the exchange and sends the coins. K isn't responsible for failed, delayed or lost swaps. If one doesn't go through, contact ChangeNOW's support.",
    termsTitle: "Read ChangeNOW's Terms of Use",
    checkbox: "I understand ChangeNOW is a third party, not K, and I agree to ChangeNOW's Terms of Use.",
  },
});
/** "12.5" for an exact sompi amount, as typed. */
const typedKas = (sompi) => {
  const whole = sompi / 100_000_000n;
  const frac = String(sompi % 100_000_000n).padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
};
const COIN_LOGOS = new Set(["btc", "eth", "sol", "xrp", "bnb", "trx", "hype", "doge", "ltc", "ada", "bch", "etc", "usdc", "usdt", "zec", "xmr"]);

const SWAP = '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h15M15 4l4 4-4 4"/><path d="M20 16H5M9 12l-4 4 4 4"/></svg>';
const CHEVRON_DOWN = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const TRASH = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 6.5h17M18.5 6.5V19a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2V6.5M8.5 6.5V4.5a1.5 1.5 0 0 1 1.5-1.5h4a1.5 1.5 0 0 1 1.5 1.5v2"/></svg>';
const FLIP = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 20V4M4 8l4-4 4 4"/><path d="M16 4v16M12 16l4 4 4-4"/></svg>';
const CHART_PIE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.18 15.9A10 10 0 1 1 8.1 2.82"/><path d="M22 12A10 10 0 0 0 12 2v10Z"/></svg>';

/// Deposit QRs already drawn, by their text (K 01f71184 swapQRCache, K-Desktop 14489c5): the
/// deposit page is drawn again with every 10 s status check, and each draw made the QR afresh, so it
/// blinked blank until the new one was ready. Made once, then copied in.
const swapQrCache = new Map();
function paintSwapQrs(root) {
  for (const qr of root.querySelectorAll("[data-swap-qr]")) {
    const text = qr.dataset.swapQr;
    if (!text) continue;
    const cached = swapQrCache.get(text);
    if (cached) {
      try {
        qr.width = cached.width;
        qr.height = cached.height;
        qr.getContext("2d")?.drawImage(cached, 0, 0);
        continue;
      } catch { /* drawn afresh below */ }
    }
    drawKaspaQr(qr, text, { dark: "#06110f", light: "#ffffff" }).then(() => {
      try {
        const copy = document.createElement("canvas");
        copy.width = qr.width;
        copy.height = qr.height;
        copy.getContext("2d")?.drawImage(qr, 0, 0);
        if (swapQrCache.size >= 20) swapQrCache.delete(swapQrCache.keys().next().value);
        swapQrCache.set(text, copy);
      } catch { /* drawn again next time */ }
    }).catch(() => {});
  }
}

/** Sell's address step (K 09c9e601 SwapSellFromStep): the saved list at once, the node's reused for
 *  20 s (K-Desktop 6dfa609 L12). */
const SELL_FROM_REUSE_MS = 20_000;

/** A relay refusal that means "not for this caller / no key", not a ChangeNOW answer. */
const isRelayRefusal = (error) => error?.unavailable || (error?.status === 403 && /only relayed/i.test(String(error?.message || error?.body || "")));

// The relay's tools/relay-rules.mjs EXTENSION_ID_HEADER.
const relayFetch = (url, init) => fetch(url, { ...init, headers: { ...init?.headers, "x-kachat-extension": ext.runtime.id } });
const relayUrl = (url) => {
  const parsed = new URL(url);
  return `${RELAY_ROOT}${encodeURIComponent(parsed.origin)}${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
};
const client = createChangeNowClient({ fetchImpl: relayFetch, urlFor: relayUrl });
const quoter = createSwapQuoter(client);
/** The client for one create whose payout carries an extra ID (swap-extra-id.js). */
const clientWithPayoutExtraId = (extraId) => createChangeNowClient({ fetchImpl: (url, init) => relayFetch(url, withPayoutExtraId(init, extraId)), urlFor: relayUrl });

function coinIcon(coin) {
  if (coin.ticker === "kas") return '<img class="swap-coin-icon" src="icons/kaspa-logo.png" alt="" />';
  if (COIN_LOGOS.has(coin.ticker)) return `<img class="swap-coin-icon" src="coins/coin_${esc(coin.ticker)}.png" alt="" />`;
  return `<span class="swap-coin-icon swap-coin-text">${esc(coin.ticker.toUpperCase())}</span>`;
}
const capitalize = (t) => String(t || "").toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (m, sep, ch) => sep + ch.toUpperCase());
const statusClass = (s) => (s === "finished" ? "accent" : s === "failed" || s === "refunded" ? "error-text" : "kl-orange");
const dateText = (ms) => new Date(Number(ms) || Date.now()).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
const shortMiddle = (v) => (String(v || "").length > 20 ? `${String(v).slice(0, 12)}...${String(v).slice(-6)}` : String(v || ""));
/** "25 USDT → 1,250.5 KAS": both amounts trimmed and grouped, never eight places of zeros (K 46bde0ad
 *  swapAmountText, audit 2026-12-01-2 L39). */
const historyLine = (swap) => `${esc(swapAmountText(swap.fromAmount))} ${esc(displayTicker(swap.fromTicker))} → ${esc(swapAmountText(swap.toAmount))} ${esc(displayTicker(swap.toTicker))}`;
const SWAP_FAILED = "Swap failed";
/** The order page (You Pay / You Get): the "form" step, or the Wallet's Swap's first screen. */
const isOrderStep = (step) => step?.kind === "form" || step?.kind === "swapOther";
/** Every coin the Wallet's Swap can put on a side (K everyCoin(includingKaspa: true)): Kaspa, USD
 *  Coin's and Tether's networks, then the rest. */
const sideCoins = () => [KAS, ...PINNED_GROUP_TICKERS.flatMap((t) => CURATED_COINS.filter((c) => c.ticker === t)), ...CURATED_COINS.filter((c) => !GROUPED_TICKERS[c.ticker])];
/** The Swap that is open: a closed one lets the previewed payout go only while no other shows one. */
let openSwap = null;
/** Which service ran it (K b49a021d): a past kUSDT swap went through Trestly's pool on Kaspa. */
const providerName = (swap) => (swap.provider === "trestly" ? "Trestly" : "ChangeNOW");
/** A swap that has ended one way or another: nothing more to ask ChangeNOW (K d88891ea). */
const SWAP_END_STATES = new Set(["finished", "failed", "refunded", "expired"]);
/** Whether the network accepted a transaction: true, false (the REST API doesn't know it) or null
 *  (no answer). A past kUSDT swap's Refresh Status asks this, never ChangeNOW (K b49a021d, K-Desktop
 *  1cbe77e). */
async function transactionAccepted(txId) {
  const base = String(getEndpoint("kaspaApi") || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(base) || !/^[0-9a-fA-F]{64}$/.test(String(txId || ""))) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${base}/transactions/${encodeURIComponent(txId)}?inputs=false&outputs=false&resolve_previous_outpoints=no`, { headers: { Accept: "application/json" }, cache: "no-store", signal: controller.signal });
    if (response.status === 404) return false;
    if (response.status !== 200) return null;
    return (await response.json())?.is_accepted === true;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The Wallet's Swap (K 5d9bb760 "swapOther"): ChangeNOW's order, Kaspa bought to start with.
 *  `onClose()`: once the person closes it. */
export function showSwapStart({ onClose = null } = {}) {
  return showSwap({ start: "swapOther", onClose });
}

/** Opens Swap or Buy/Sell at `start` (K SwapView Start): "swapOther" (the Wallet's Swap, above),
 *  "buy", "sell" (its address first, K 09c9e601) or "history". `coin` ("ticker:network") goes to
 *  buying Kaspa with it. `deposit`: a ChangeNOW order's id, opened on its deposit screen (back from
 *  Send KAS from K). `onClose()`: once the person closes it, not when a lock or an account switch
 *  takes it away. */
export async function showSwap({ start = "buy", coin = null, deposit = null, onClose = null } = {}) {
  const accountId = (await vault.readAccounts()).activeAccountId;
  const main = (await wallet.cachedAddresses(accountId))?.main || "";
  const scoped = (key) => `${key}:${String(main).toLowerCase()}`;
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(scoped(key)) ?? "null") ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(scoped(key), JSON.stringify(value)); } catch { /* storage blocked */ } };

  const picked = coinByKey(coin);
  const state = {
    availability: "checking", // checking | on | off | permission
    agreed: read(AGREEMENTS_KEY, false) === true,
    checks: { changenow: false },
    // Where the screen is (K SwapView Start + its path): the start, then the steps after it,
    // { kind: "sellCoin" | "destination" | "form" | "deposit" | "complete", id? }.
    flowStart: ["swapOther", "buy", "sell", "history"].includes(start) ? start : "buy",
    flowPath: [],
    // the Wallet's Swap (K 5d9bb760 SwapMode "other": a coin on either side), or null (Buy and Sell)
    mode: null,
    selecting: false,         // Buy/Sell History's Select
    selected: new Set(),
    coinQuery: "",            // the coin step's search
    coinExpanded: new Set(),  // the folded tickers opened there
    destination: "fresh",     // the "where" step: "fresh" | "chosen"
    kasIsSendSide: false,
    otherCoin: picked || USDC_POLYGON,
    amountText: "", receiveAmountText: "", editedSide: "send",
    payoutText: "",
    payoutExtraText: "",      // the payout's destination tag / memo, for a coin that has one
    payoutOverride: null,     // { index, address } picked instead of the next legacy slot (index null: the Chatting Address)
    nextPayout: null,         // { index, address }: checked on chain and held for this swap (wallet.js)
    payoutError: "",          // none could be checked: K's words, shown on the "where" step
    estimate: { status: "idle" },
    create: { status: "idle", result: null, message: "" }, // idle | creating | success | failed (message: why)
    saleFrom: null,           // { label, address, spendingIndex }: the address a sale goes from (Sell: the Chatting Address unless picked)
    // Sell's address step: { chatting, entries, spent, live, at, loading }
    sellFrom: null,
    saleFromKas: null,        // { address, sompi }: the sale's address's KAS
    // the Wallet's Swap selling Kaspa (K iOS bbb15042, K-Desktop 909f153): From is picked on the
    // order, one of K's addresses (saleFrom) or another wallet - nothing to start with
    saleFromAnotherWallet: false,
    saleMax: null,            // { address, sompi }: what one transaction can send from there after its fee
    history: readSwapHistory(main),
    heldKeys: null,           // what the portfolios hold now (their rows' sourceTxIds), once read
  };
  if (picked) {
    state.flowStart = "buy";
    state.flowPath = [{ kind: "destination" }];
  }
  if (deposit && state.history.some((x) => x.id === deposit)) {
    state.flowStart = "history";
    const finished = String(state.history.find((x) => x.id === deposit).status || "").toLowerCase() === "finished";
    state.flowPath = [{ kind: finished ? "complete" : "deposit", id: deposit }];
  }
  // Every change is made on the saved list as it is now (swap-history.js), never on this screen's copy.
  let changingHistory = false;
  const changeHistory = (change) => {
    changingHistory = true;
    try { state.history = updateSwapHistory(main, change); } finally { changingHistory = false; }
  };
  const fromCoin = () => (state.kasIsSendSide ? KAS : state.otherCoin);
  const toCoin = () => (state.kasIsSendSide ? state.otherCoin : KAS);
  const payoutAddress = () => state.payoutOverride?.address || state.nextPayout?.address || "";
  /** The Wallet's Swap selling Kaspa: its From is asked on the order (K iOS bbb15042). */
  const asksSaleSource = () => state.mode === "other" && state.kasIsSendSide;
  const hasSaleSource = () => state.saleFromAnotherWallet || Boolean(state.saleFrom);
  /** The address a sale goes from: the Chatting Address unless another was picked. The Wallet's Swap
   *  has none until its From is picked. */
  const saleTarget = () => state.saleFrom || (asksSaleSource() ? null : main ? { label: "Chatting Address", address: main, spendingIndex: null } : null);
  /** The picked address, the Chatting Address too once picked; none picked falls back to it in
   *  saleTarget() (K-Desktop 6dfa609). */
  const setSaleFrom = (target) => {
    state.saleFrom = !target ? null : { label: target.label, address: target.address, spendingIndex: target.spendingIndex ?? null };
  };
  /** The Fresh Address preview (K refreshToAddress): checked on chain and held while Buy/Sell shows
   *  it (wallet.js nextSwapPayoutAddress); none could be checked: K's words instead, and no swap
   *  pays an address that wasn't shown. */
  const loadNextPayout = async () => {
    try {
      state.nextPayout = await wallet.nextSwapPayoutAddress();
      state.payoutError = "";
    } catch (error) {
      state.nextPayout = null;
      state.payoutError = String(error?.message || SWAP_GUARD_TEXT.payoutUnset);
    }
    // found once Swap had closed: not held for a screen that's gone
    if (gone() && !openSwap) releasePayoutHold();
  };
  /** Leaving Buy/Sell lets the previewed slot go (a swap made reserved its own already). */
  const releasePayoutHold = () => { try { wallet.releaseFreshSlot(wallet.FRESH_SLOT_PURPOSE.swapPayout, accountId); } catch { /* nothing held */ } };
  let handle = null;
  let ended = false;
  /** Swap is closed. What was still under way then (a ChangeNOW exchange being made) only files what
   *  came of it - Buy/Sell History, the bell; it never touches the Swap opened since, which has its
   *  own state (K 46bde0ad changeNowSession). */
  const gone = () => ended || !handle?.isOpen();
  let estimateTimer = null;
  let estimateToken = 0;
  // orders made here whose deposit Review didn't open by itself, and why (audit 2026-12-05 S1, S4)
  const heldDeposits = new Map();
  // Send KAS from K is on its way to Send Kaspa (audit 2026-12-05 S5)
  let sendingKas = false;

  // --- availability: the relay's /__swap probe, and this extension's access to the relay ---
  const probe = async () => {
    let allowed = false;
    try { allowed = await ext.permissions.contains(RELAY_PERMISSION); } catch { allowed = false; }
    if (!allowed) { state.availability = "permission"; paint(); return; }
    try {
      const response = await fetch(`${RELAY_ROOT}__swap`, { cache: "no-store" });
      state.availability = response.ok && (await response.text()).trim() === "on" ? "on" : "off";
    } catch {
      state.availability = "off";
    }
    paint();
  };
  const unavailable = (error) => {
    if (!isRelayRefusal(error)) return false;
    state.availability = "off";
    paint();
    return true;
  };

  // --- live quote (iOS rescheduleEstimate) ---
  const reschedule = () => {
    clearTimeout(estimateTimer);
    const token = ++estimateToken;
    // cleaned as every amount field is: "1,5" is 1.5, never 15 (K audit 2026-11-24 #3)
    const typed = cleanSwapAmount(state.editedSide === "send" ? state.amountText : state.receiveAmountText);
    if (!(Number(typed) > 0)) { state.estimate = { status: "idle" }; paintForm(); return; }
    const from = fromCoin();
    const to = toCoin();
    const side = state.editedSide;
    // the last quote was for another amount: Swap stays off through the wait, so no exchange is made
    // for an amount never quoted (audit 2026-12-05 S3)
    state.estimate = { status: "loading" };
    paintForm();
    estimateTimer = setTimeout(async () => {
      if (token !== estimateToken) return;
      state.estimate = { status: "loading" };
      paintForm();
      try {
        const quote = await quoter.quote({ side, from, to, amountText: typed });
        if (token !== estimateToken) return;
        if (side === "send") state.receiveAmountText = quote.getText; else state.amountText = quote.sendText;
        state.estimate = { status: "success", fromAmount: quote.fromAmount, toAmount: quote.toAmount };
      } catch (error) {
        if (token !== estimateToken) return;
        if (unavailable(error)) return;
        state.estimate = { status: "failed", message: leastAmountText(error, from) || error?.message || "Unavailable" };
      }
      paintForm();
    }, 500);
  };
  // --- a sale's Available and Max (K iOS 6b99c6dd, bbb15042) ---
  /** The sale's address's KAS, or null until read. */
  const saleFromKasSompi = () => (state.saleFromKas && state.saleFromKas.address === saleTarget()?.address ? state.saleFromKas.sompi : null);
  /** A sale's Max: what its From address can send in one transaction after the fee, or null until read. */
  const saleMaxSompi = () => (state.saleMax && state.saleMax.address === saleTarget()?.address ? state.saleMax.sompi : null);
  /** More typed than the sale's From address can send (K bbb15042 saleIsShort). */
  const saleShortNow = () => {
    if (!asksSaleSource() || state.saleFromAnotherWallet || !state.saleFrom) return false;
    return saleIsShort({ typedSompi: sompiFromUserText(cleanSwapAmount(state.amountText)), maxSompi: saleMaxSompi(), heldSompi: saleFromKasSompi() });
  };
  /** "Available" beside You Send on the Wallet's Swap's sale: its From address's KAS. */
  const saleAvailableText = () => {
    if (!asksSaleSource()) return null;
    const kas = state.saleFrom ? saleFromKasSompi() : null;
    return kas == null ? null : kasAmountLabel(kas);
  };
  /** Reads a sale's address's KAS: what it can spend now (K-Desktop d115548: covenant-bound, held and
   *  just-spent coins can't go), checked against the sale (K-Desktop 6dfa609 L5). */
  const refreshSaleBalances = async () => {
    const address = state.kasIsSendSide ? saleTarget()?.address : null;
    if (!address) return;
    let sompi = null;
    try { sompi = await wallet.spendableSompiAt(address); } catch { sompi = null; }
    if (sompi == null || saleTarget()?.address !== address) return;
    state.saleFromKas = { address, sompi };
    paintForm();
    // a sale's Max: what one transaction can send from there after its fee (K bbb15042 readSaleMax).
    // Any address prices the same, so its own stands in for ChangeNOW's, not known until the exchange.
    if (!asksSaleSource()) return;
    // The deposit is an ordinary send of ChangeNOW's figure, its fee priced with a change output:
    // Max is what such a send can pay, not one-output Max (audit 2026-12-05 S1).
    let max = 0n;
    if (sompi > 0n) {
      try {
        max = await saleMaxThatPaysFee({
          maxPlan: await wallet.estimateMax({ address }),
          feeFor: async (amount) => {
            const fee = await wallet.estimateFee({ address, amountKas: typedKas(amount) });
            return fee?.policyKas > 0 ? sompiFromUserText(fee.policyKas.toFixed(8)) : null;
          },
        });
      } catch { max = null; }
    }
    if (saleTarget()?.address !== address) return;
    state.saleMax = { address, sompi: max };
    paintForm();
  };
  /** A sale's From, picked on the order: one of K's addresses, or `target` null for another wallet. */
  const setSaleSource = (target) => {
    clearSwapFailure();
    state.saleFromAnotherWallet = !target;
    setSaleFrom(target);
    refreshSaleBalances();
    paintForm();
  };
  /** Max: "You Send" becomes all that can go. */
  const setMaxAmount = () => {
    // a sale's: what its From address can send after the network fee (K bbb15042)
    const max = asksSaleSource() ? saleMaxSompi() : null;
    if (max == null || max <= 0n) return;
    state.amountText = typedKas(max);
    state.editedSide = "send";
    reschedule();
  };

  /** The other coin (iOS SwapService.otherCoin's didSet): a created exchange and a typed tag go. */
  const setOtherCoin = (picked) => {
    if (!picked) return;
    if (!sameCoin(picked, state.otherCoin)) {
      clearCreated();
      state.payoutExtraText = "";
      // an address typed for another network isn't one for this coin (K 46bde0ad, audit 2026-12-01-2
      // L5: an Ethereum address stayed for USDT on BNB Smart Chain)
      if (picked.network !== state.otherCoin.network) state.payoutText = "";
    }
    state.otherCoin = picked;
    clearQuoted();
    reschedule();
    refreshSaleBalances();
  };
  /** The created exchange's deposit card goes once the coin or direction changes: it belongs to
   *  the exchange made (K iOS clearCreatedSwap, audit 2026-11-24 #2). */
  const clearCreated = () => { if (state.create.status !== "creating") state.create = { status: "idle", result: null, message: "" }; };
  const clearQuoted = () => { if (state.editedSide === "send") state.receiveAmountText = ""; else state.amountText = ""; };
  /** The last attempt's failure, said on the step that made it, goes once something changes or the step
   *  shows again: it was about that attempt (K 46bde0ad clearSwapFailure, audit 2026-12-01-2 M1). */
  const clearSwapFailure = () => { if (state.create.status === "failed") state.create = { status: "idle", result: null, message: "" }; };
  /** Why the swap asked for on this step didn't go: in red over the step's own button (K 46bde0ad
   *  SwapFailureNote). */
  const failSwap = (message) => { state.create = { status: "failed", result: null, message: String(message || SWAP_FAILED) }; paintStep(); };
  const failureNoteHtml = () => (state.create.status === "failed"
    ? `<p class="swap-failure" role="alert">${ICONS.warning}<span>${esc(state.create.message || SWAP_FAILED)}</span></p>` : "");
  /** Something is being made or sent: the step that asked keeps what it was asked with. */
  const creating = () => state.create.status === "creating";
  /** The arrows between the two amounts: the other way round (K flipDirection). */
  const flipDirection = () => {
    state.kasIsSendSide = !state.kasIsSendSide;
    clearCreated();
    clearQuoted();
    reschedule();
    refreshSaleBalances();
  };

  // --- create / status (iOS executeSwap, refreshSwapStatusAsync) ---
  const execute = async () => {
    if (creating()) return;
    const amountStr = cleanSwapAmount(state.amountText);
    if (!(Number(amountStr) > 0)) return;
    // only an amount that was quoted (audit 2026-12-05 S3): its quote is kept to check ChangeNOW's
    // answer against (S4)
    if (state.estimate.status !== "success") return;
    const quotedToAmount = state.estimate.toAmount;
    const from = fromCoin();
    const to = toCoin();
    // everything the exchange is asked with is taken now: nothing typed or picked while ChangeNOW
    // answers changes it (K 46bde0ad, audit 2026-12-01-2 L8)
    // a sale: its Kaspa goes from the address picked (Send KAS from K), and ChangeNOW refunds to it
    // when it's a regular one of this account, else to the Chatting Address (K-Desktop 6dfa609 L6,
    // 53c3faa). Paid from another wallet there's no send, and a refund goes to the Chatting Address
    // (K iOS bbb15042).
    const soldFrom = from.ticker === "kas" && !(asksSaleSource() && state.saleFromAnotherWallet) ? saleTarget() : null;
    if (asksSaleSource() && (!hasSaleSource() || saleShortNow())) return;
    // what the From address can send (what it holds while that isn't known), to check ChangeNOW's
    // figure against (audit 2026-12-05 S1)
    const soldFromMax = soldFrom && asksSaleSource() ? saleMaxSompi() ?? saleFromKasSompi() : null;
    const payoutText = state.payoutText.trim();
    if (to.ticker !== "kas" && !payoutText) { failSwap(`Enter an address to receive the ${to.displayName}`); return; }
    const payoutExtra = checkPayoutExtraId(to, state.payoutExtraText);
    if (payoutExtra.error) { failSwap(payoutExtra.error); return; }
    state.create = { status: "creating", result: null, message: "" };
    paintStep();
    try {
      const soldFromOwn = soldFrom?.spendingIndex != null ? await wallet.swapPayoutAddressAt(soldFrom.spendingIndex).catch(() => "") : "";
      const refundAddress = saleRefundAddress({ fromIsKas: from.ticker === "kas", target: soldFrom, chatting: main, addressAt: () => soldFromOwn });
      let address = payoutText;
      if (to.ticker === "kas") {
        // the next never-used legacy slot, reserved now that the swap is real - unless one was
        // picked. It must be exactly the one previewed (K e0ecf6ec, K-Desktop 53c3faa): none shown,
        // or another one, and nothing is created.
        try {
          if (state.payoutOverride) {
            // one of this account's own, where the pick says it is
            const index = state.payoutOverride.index;
            const derivedAddress = index == null ? "" : await wallet.swapPayoutAddressAt(index).catch(() => "");
            if (!isOwnRegularAddress({ address: state.payoutOverride.address, spendingIndex: index, chatting: main, derivedAddress })) throw new Error(SWAP_GUARD_TEXT.payoutUnset);
            address = state.payoutOverride.address;
          } else {
            const previewed = String(state.nextPayout?.address || "").trim();
            if (!previewed) throw new Error(SWAP_GUARD_TEXT.payoutUnset);
            const reserved = await wallet.reserveSwapPayoutAddress(state.nextPayout);
            if (!reserved?.address || reserved.address.toLowerCase() !== previewed.toLowerCase()) throw new Error(SWAP_GUARD_TEXT.payoutUnset);
            address = reserved.address;
            // a fresh address the Kaspa lands on: the bell starts it at 0, so the payout rings even
            // when it lands before the bell's first look (audit 2026-12-05 C1)
            import("./bell.js").then((bell) => bell.noteFreshAddress(main, reserved.address)).catch(() => {});
          }
        } catch (error) {
          // another slot, none that could be checked, or not the one shown: nothing is created
          const refused = error?.code === wallet.PAYOUT_CHANGED || error?.code === wallet.FRESH_SLOT_UNAVAILABLE || error?.message === SWAP_GUARD_TEXT.payoutUnset;
          if (!refused) throw error;
          // the preview is worked out again (K refreshToAddress); PAYOUT_CHANGED may name none
          if (error?.code === wallet.PAYOUT_CHANGED && error.next?.address) { state.nextPayout = error.next; state.payoutError = ""; }
          else if (!state.payoutOverride) await loadNextPayout();
          if (!gone()) failSwap(error.message);
          return;
        }
      }
      // closed while the address was set up: ChangeNOW isn't asked (K 46bde0ad, audit 2026-12-01-3 W1)
      if (gone()) return;
      const response = await (payoutExtra.value ? clientWithPayoutExtraId(payoutExtra.value) : client).create(from, to, amountStr, address, null, refundAddress);
      if (!response?.payinAddress) {
        if (!gone()) failSwap("ChangeNOW didn't return a deposit address");
        return;
      }
      // ChangeNOW's answer must be the exchange asked for: its payout address, both coins and the
      // amount; otherwise its deposit address isn't shown (K iOS 518fdc8c, audit 2026-11-24 #6)
      if (!swapAnswerMatches(response, { from, to, amount: amountStr, payoutAddress: address, refundAddress })) {
        if (!gone()) failSwap("ChangeNOW's answer doesn't match this swap, so K didn't show its deposit address. Nothing was sent.");
        return;
      }
      // a payout to an exchange account without its tag can't be credited: no deposit address unless
      // ChangeNOW kept it
      if (!payoutExtraIdKept(payoutExtra.value, response)) {
        if (!gone()) failSwap(`ChangeNOW didn't take the ${extraIdName(to)}. Don't pay into this swap; try again.`);
        return;
      }
      // the deposit's own tag / memo: without it ChangeNOW can't credit the deposit
      const payinExtraId = response.payinExtraId != null ? String(response.payinExtraId).trim() : "";
      const payinExtraIdName = extraIdName(from) || "Extra ID";
      // what ChangeNOW's exchange asks for, not the typed figure (within 1% of it): the deposit
      // screen shows it and Send KAS from K sends it, Kaspa rounded up to a sompi (K-Desktop caf31b5 #5)
      const fromAmount = changeNowFromAmountText(response.fromAmount, amountStr, from.ticker === "kas" ? 8 : 18);
      const order = {
        id: String(response.id), fromTicker: from.ticker, fromNetwork: from.network, toTicker: to.ticker, toNetwork: to.network,
        fromAmount, toAmount: response.toAmount != null ? String(response.toAmount) : "",
        payinAddress: String(response.payinAddress), payoutAddress: address,
        payinExtraId, payinExtraIdName, payoutExtraId: payoutExtra.value, payoutExtraIdName: extraIdName(to) || "",
        status: response.status || "new", createdAt: Date.now(), addedToPortfolio: false,
        // the address a sale was picked on: Send KAS from K sends from it, locked (K 09c9e601
        // sellSourceBySwapId). Kept on the order: Buy/Sell closes under Send Kaspa and opens again after.
        ...(soldFrom?.address ? { soldFrom: { label: soldFrom.label, address: soldFrom.address, spendingIndex: soldFrom.spendingIndex ?? null } } : {}),
      };
      // into the history of the account it was made for, closed or not: its deposit can be paid there
      changeHistory((list) => { if (list.some((x) => x.id === order.id)) return false; list.unshift(order); });
      if (gone()) return;
      // the deposit screen is the exchange made - its coins, amount and payout - never the coins picked
      // later (K iOS 518fdc8c, audit 2026-11-24 #2)
      state.create = { status: "success", result: { id: order.id }, message: "" };
      state.payoutExtraText = "";
      state.amountText = ""; state.receiveAmountText = ""; state.editedSide = "send";
      state.estimate = { status: "idle" };
      state.payoutOverride = null;
      state.destination = "fresh";
      state.nextPayout = null;
      // its deposit screen (K: a ChangeNOW exchange made goes on to SwapDepositScreen)
      state.flowPath.push({ kind: "deposit", id: String(response.id) });
      paint();
      // sold from one of K's addresses: straight on to the Review that sends it once this has shown,
      // nothing to check again (K iOS bbb15042, K-Desktop 909f153) - unless ChangeNOW asks for more
      // than the address can send (its figure may be up to 1% over what was typed), or gives well under
      // the quote: the deposit screen says so instead (audit 2026-12-05 S1, S4)
      const short = soldFromMax != null && (sompiFromUserText(fromAmount) ?? 0n) > soldFromMax;
      const belowQuote = swapAnswerBelowQuote(response, quotedToAmount);
      if (order.soldFrom && (short || belowQuote)) {
        heldDeposits.set(order.id, depositHeldText({
          short, label: order.soldFrom.label, maxSompi: soldFromMax,
          belowQuote, toText: order.toAmount ? `${swapAmountText(order.toAmount)} ${to.displayName}` : "",
        }));
        paint();
        return;
      }
      if (order.soldFrom) setTimeout(() => { const now = currentStep(); if (!gone() && now.kind === "deposit" && now.id === order.id) sendKasFromK(order.id); }, 600);
    } catch (error) {
      if (gone()) return;
      if (isRelayRefusal(error)) {
        // ChangeNOW can't be reached any more: said on the order, so a step past it goes back there
        state.create = { status: "idle", result: null, message: "" };
        if (state.mode === "other") state.flowPath = [];
        unavailable(error);
        return;
      }
      failSwap(leastAmountText(error, from) || error?.message || SWAP_FAILED);
    }
  };
  /** ChangeNOW's refusal of too small an amount, as a sentence with its minimum (K iOS bbb15042:
   *  "Send at least 8.59 KAS."), or null. */
  const leastAmountText = (error, coin) => {
    const least = Number(error?.leastAmount);
    if (!(least > 0)) return null;
    return `Send at least ${least.toLocaleString("en-US", { maximumFractionDigits: 8 })} ${coin?.ticker === "kas" ? "KAS" : coin?.displayName || ""}.`.replace(" .", ".");
  };
  const refreshStatus = async (id) => {
    // a past kUSDT swap asks the network whether its transaction was accepted (K b49a021d)
    const trestly = state.history.find((s) => s.id === id && s.provider === "trestly");
    if (trestly) {
      const accepted = await transactionAccepted(id);
      if (accepted == null) return null;
      if (!accepted) return trestly.status;
      if (trestly.status !== "finished") changeHistory((list) => { const swap = list.find((x) => x.id === id); if (!swap) return false; swap.status = "finished"; });
      return "finished";
    }
    try {
      const response = await client.status(id);
      const status = response?.status || null;
      if (!status) return null;
      // saved only when it moved (K d88891ea); a finished one keeps what really moved, not the quote
      // (K 46bde0ad, audit 2026-12-01-3 W5)
      changeHistory((list) => noteChangeNowStatus(list.find((s) => s.id === id), response));
      return status;
    } catch (error) {
      unavailable(error);
      return null;
    }
  };

  // --- rendering ---
  /** One side of the order. The coin was picked on its own step (K 824a30bb), except on the Wallet's
   *  Swap, whose coin is picked on either side here (`side` "pay" | "get", K 5d9bb760 onCoinTap). */
  const amountCard = ({ label, coin, value, field, quoting, editable = true, available = null, max = false, side = null, extra = "", locked = false }) => `
    <div class="sk-card swap-card">
      <div class="swap-card-head"><span class="sk-label">${esc(label)}</span>${available ? `<span class="muted tiny swap-available">Available: ${esc(available)}</span>` : ""}</div>
      <div class="swap-card-row">
        ${quoting ? '<span class="swap-quoting"><span class="spinner small-spin"></span></span>'
          : `<input class="swap-amount" type="text" inputmode="decimal" placeholder="0.00" aria-label="${esc(label)}" data-swap-field="${field}" value="${esc(value)}" autocomplete="off"${editable && !locked ? "" : ' readonly tabindex="-1"'} />`}
        ${max ? '<button type="button" class="bar-text accent strong swap-max" data-swap-max>Max</button>' : ""}
        ${side ? `<button type="button" class="swap-badge swap-badge-pick" data-swap-side="${side}" aria-label="${esc(`${coin.displayName}. ${sideCoinQuestion(side)}`)}">${coinIcon(coin)}<span>${esc(coin.displayName)}</span>${CHEVRON_DOWN}</button>`
    : `<span class="swap-badge">${coinIcon(coin)}<span>${esc(coin.displayName)}</span></span>`}
      </div>
      ${extra}
    </div>`;
  /** A sale's From row, under the Kaspa being paid (K iOS bbb15042 saleSourceRow): the address picked,
   *  or another wallet. A click picks. */
  const saleSourceRowHtml = (busy) => {
    const f = state.saleFrom;
    const value = state.saleFromAnotherWallet ? `<span class="strong small">${esc(SELL_FROM_TEXT.anotherWallet)}</span>`
      : f ? `<span class="strong small ellipsis">${esc(f.label)}</span><span class="mono tiny muted">${esc(shortMiddle(f.address))}</span>`
        : `<span class="strong small accent">${esc(SELL_FROM_TEXT.choose)}</span>`;
    return `<button type="button" class="swap-sale-from" data-swap-sale-from${busy ? " disabled" : ""}><span class="muted small">${esc(SELL_FROM_TEXT.from)}</span><span class="swap-sale-from-value">${value}</span>${CHEVRON_DOWN}</button>`;
  };
  /** What From means for this sale: the address can't send it, or where a refund goes when the Kaspa
   *  comes from outside K. */
  const saleSourceNoteHtml = () => {
    if (saleShortNow()) return `<p class="swap-max-note swap-shortfall">${esc(saleMostText(state.saleFrom.label, saleMaxSompi() ?? saleFromKasSompi() ?? 0n))}</p>`;
    return state.saleFromAnotherWallet ? `<p class="muted tiny swap-max-note">${esc(SELL_FROM_TEXT.anotherWalletNote)}</p>` : "";
  };
  const rateText = () => (state.estimate.status === "success"
    ? rateLine({ fromAmount: state.estimate.fromAmount, toAmount: state.estimate.toAmount, fromLabel: state.kasIsSendSide ? "KAS" : state.otherCoin.displayName, toLabel: state.kasIsSendSide ? state.otherCoin.displayName : "KAS" })
    : state.estimate.status === "failed" ? (state.estimate.message || "Unavailable") : "N/A");
  /** A deposit's tag / memo, where it can't be missed: without it the deposit can't be credited. */
  const payinExtraHtml = (name, value) => (value ? `
      <span class="strong small kl-orange">${ICONS.warning} Include this ${esc(name)}</span>
      <button class="mono small strong swap-mono" data-swap-copy-extra="${esc(value)}" data-swap-extra-name="${esc(name)}">${esc(value)}</button>
      <span class="muted tiny">ChangeNOW's deposit address is shared. Send without this ${esc(name)} and the deposit can't be credited to your swap.</span>` : "");
  /** The order (K 824a30bb): You Pay / You Get, the payout when selling, the rate, then Buy Kaspa /
   *  Sell Kaspa (Swap on the Wallet's Swap). A sale's address was picked first (K 09c9e601), or on
   *  the Wallet's Swap is its From row here (K bbb15042). A red note where the picked address can't
   *  cover it (K-Desktop 6dfa609 L5). */
  const formHtml = () => {
    const busy = creating();
    const loading = state.estimate.status === "loading";
    const other = state.mode === "other";
    // a sale for another coin needs where that coin goes before anything moves on (K 46bde0ad
    // hasPayoutAddress, audit 2026-12-01-2 M1)
    const hasPayout = toCoin().ticker === "kas" || Boolean(state.payoutText.trim());
    const asksFrom = asksSaleSource();
    const canSwap = state.estimate.status === "success" && !busy && hasPayout
      && (!asksFrom || (hasSaleSource() && !saleShortNow()));
    const target = state.kasIsSendSide ? saleTarget() : null;
    // (the Wallet's Swap's sale says it under its own From row)
    const shortfall = state.kasIsSendSide && !other ? sellShortfallText({
      kasSends: true, kasSompi: saleFromKasSompi(),
      typedSompi: sompiFromUserText(cleanSwapAmount(state.amountText)), label: target?.label,
    }) : null;
    const note = asksFrom ? saleSourceNoteHtml() : shortfall ? `<p class="swap-max-note swap-shortfall">${esc(shortfall)}</p>` : "";
    return `
      ${amountCard({ label: "You Pay", coin: fromCoin(), value: state.amountText, field: "send", quoting: state.editedSide === "get" && loading, available: saleAvailableText(), max: asksFrom && !busy && (saleMaxSompi() ?? 0n) > 0n, side: other ? "pay" : null, extra: asksFrom ? saleSourceRowHtml(busy) : "", locked: asksFrom && busy })}
      ${note}
      ${state.mode ? `<div class="swap-flip-row${note ? " after-note" : ""}"><button type="button" class="swap-flip" data-swap-flip aria-label="Swap Direction" title="Swap Direction" ${busy ? "disabled" : ""}>${FLIP}</button></div>` : ""}
      ${amountCard({ label: "You Get", coin: toCoin(), value: state.receiveAmountText, field: "get", quoting: state.editedSide === "send" && loading, side: other ? "get" : null, locked: asksFrom && busy })}
      ${changeNowFormHtml()}
      <div class="swap-foot">
        ${failureNoteHtml()}
        <button class="big swap-go" data-swap-create ${canSwap ? "" : "disabled"}>${busy ? '<span class="spinner small-spin"></span>' : state.mode ? esc(WALLET_SWAP_TEXT.title) : state.kasIsSendSide ? "Sell Kaspa" : "Buy Kaspa"}</button>
      </div>
      <a class="muted tiny center-text swap-powered" href="https://changenow.io/terms-of-use/changenow-terms" target="_blank" rel="noopener noreferrer">Powered by ChangeNOW</a>`;
  };
  const changeNowFormHtml = () => `
      ${toCoin().ticker !== "kas" ? `<div class="sk-card"><input class="swap-payout" data-swap-payout placeholder="Receive ${esc(toCoin().displayName)} at" value="${esc(state.payoutText)}" autocomplete="off" autocapitalize="off" spellcheck="false" /></div>` : ""}
      ${extraIdName(toCoin()) ? `<div class="sk-card">
        <input class="swap-payout" data-swap-payout-extra placeholder="${esc(extraIdName(toCoin()))} (if the address needs one)" value="${esc(state.payoutExtraText)}" autocomplete="off" autocapitalize="off" spellcheck="false" />
        <span class="muted tiny">An exchange account needs its ${esc(extraIdName(toCoin()))}, or the payout can't reach it.</span>
      </div>` : ""}
      <div class="sk-card"><div class="sk-from-row"><span class="muted tiny">Rate</span><span class="small ${state.estimate.status === "failed" ? "error-text" : ""}">${esc(rateText())}</span></div></div>`;
  /** Buy/Sell History (K 5d9bb760): rows have no trash; Select (top left) picks orders, with Select All
   *  and Delete along the bottom. A tap opens an order's details, or while selecting picks it. */
  const historyHtml = () => {
    if (!state.history.length) return '<p class="muted center-text pad">No swaps yet.</p>';
    const all = state.selected.size === state.history.length;
    return `<div class="swap-history">${state.history.map((swap) => {
      const picked = state.selecting && state.selected.has(swap.id);
      return `
          <button class="glass swap-history-row${picked ? " picked" : ""}" ${state.selecting ? `data-swap-select="${esc(swap.id)}" aria-pressed="${picked}"` : `data-swap-open="${esc(swap.id)}"`}>
            ${state.selecting ? `<span class="ss-source-check" aria-hidden="true">${picked ? ICONS.checkmark : ""}</span>` : ""}
            <span class="tx-meta swap-history-copy"><span class="strong small">${historyLine(swap)}</span><span class="muted tiny">${esc(dateText(swap.createdAt))} · ${esc(providerName(swap))}</span></span>
            <span class="small strong ${statusClass(swap.status)}">${esc(capitalize(swap.status))}</span>
          </button>`;
    }).join("")}</div>
      ${state.selecting ? `<div class="swap-foot swap-select-bar" role="toolbar" aria-label="Selected swaps">
        <button class="bar-text accent strong" data-swap-select-all>${all ? "Deselect All" : "Select All"}</button>
        <button class="bar-text strong swap-select-delete" data-swap-select-delete ${state.selected.size ? "" : "disabled"}>${TRASH}<span>Delete${state.selected.size ? ` (${state.selected.size})` : ""}</span></button>
      </div>` : ""}`;
  };
  const endSelect = () => { state.selecting = false; state.selected = new Set(); };

  // --- the steps (K SwapView Start + path) ---
  const currentStep = () => (state.flowPath.length ? state.flowPath[state.flowPath.length - 1] : { kind: state.flowStart });
  const stepTitle = (step) => {
    switch (step.kind) {
      // the Wallet's Swap (K 5d9bb760): every one of its screens is titled Swap
      case "swapOther": return WALLET_SWAP_TEXT.title;
      case "destination": return state.mode === "other" ? WALLET_SWAP_TEXT.title : "Buy Kaspa";
      case "buy": return "Buy Kaspa";
      case "sell": case "sellCoin": return SELL_FROM_TEXT.sellTitle;
      case "history": return "Buy/Sell History";
      case "form": return state.mode ? WALLET_SWAP_TEXT.title : state.kasIsSendSide ? `Sell Kaspa for ${state.otherCoin.displayName}` : `Buy Kaspa with ${state.otherCoin.displayName}`;
      case "deposit": return "Send Payment";
      case "complete": return state.history.find((x) => x.id === step.id)?.toTicker === "kas" ? "Purchase Complete" : "Sale Complete";
      default: return "Buy/Sell";
    }
  };
  /** A deposit and a completion are finished: no Back, only Done. */
  const finishedStep = (step) => step.kind === "deposit" || step.kind === "complete";

  /** What to pay with (Buy) or what to get (Sell), K SwapCoinChoiceList: USD Coin and Tether folded
   *  by network, then the rest; search, since the list is long. */
  const coinChoiceRows = () => {
    const every = [...PINNED_GROUP_TICKERS.flatMap((t) => CURATED_COINS.filter((c) => c.ticker === t)),
      ...CURATED_COINS.filter((c) => !GROUPED_TICKERS[c.ticker])];
    return coinRowsOf(every, state.coinQuery, state.coinExpanded);
  };
  /** `every` as the list shows it: searched, or with a coin on several networks folded under one row. */
  const coinRowsOf = (every, search, expanded) => {
    const query = search.trim().toLowerCase();
    if (query) {
      return every.filter((c) => c.displayName.toLowerCase().includes(query) || c.ticker.toLowerCase().includes(query)).map((coin) => ({ kind: "coin", coin }));
    }
    const rows = [];
    const seen = new Set();
    for (const c of every) {
      const siblings = every.filter((x) => x.ticker === c.ticker);
      if (GROUPED_TICKERS[c.ticker] && siblings.length > 1) {
        if (seen.has(c.ticker)) continue;
        seen.add(c.ticker);
        rows.push({ kind: "group", ticker: c.ticker, count: siblings.length, coin: c });
        if (expanded.has(c.ticker)) for (const x of siblings) rows.push({ kind: "network", coin: x });
      } else rows.push({ kind: "coin", coin: c });
    }
    return rows;
  };
  const coinChoiceListHtml = (rows = coinChoiceRows(), expanded = state.coinExpanded) => rows.map((row) => {
    if (row.kind === "group") {
      const open = expanded.has(row.ticker);
      return `<button type="button" class="glass swap-choice-row" data-swap-choice-group="${esc(row.ticker)}" aria-expanded="${open}">
          ${coinIcon(row.coin)}<span class="tx-meta swap-choice-copy"><span class="strong small">${esc(GROUPED_TICKERS[row.ticker])}</span><span class="muted tiny">${esc(`${row.ticker.toUpperCase()} on ${row.count} networks`)}</span></span>
          <span class="muted swap-choice-chevron${open ? " open" : ""}">${CHEVRON_DOWN}</span>
        </button>`;
    }
    const c = row.coin;
    return `<button type="button" class="glass swap-choice-row${row.kind === "network" ? " indented" : ""}" data-swap-choice="${esc(`${c.ticker}:${c.network}`)}">
        ${coinIcon(c)}<span class="tx-meta swap-choice-copy"><span class="strong small">${esc(c.displayName)}</span><span class="muted tiny">${esc(c.ticker.toUpperCase())}</span></span>
        <span class="muted">${ICONS.chevron}</span>
      </button>`;
  }).join("");
  const coinChoiceHtml = (question) => `
    <div class="swap-step">
      ${stepQuestionHtml(question)}
      <label class="ab-search"><span class="muted">${ICONS.search}</span><input data-swap-choice-search placeholder="Search coins" value="${esc(state.coinQuery)}" autocomplete="off" /></label>
      <div class="swap-choice-list" data-swap-choice-list>${coinChoiceListHtml()}</div>
    </div>`;

  /** Buying: "Where should your Kaspa land?" (K SwapDestinationStep): a fresh address (the default:
   *  the purchase stays apart from your username and chats) or one of yours, the Chatting Address too. */
  const destinationHtml = () => {
    const choosing = state.destination === "chosen";
    const fresh = state.nextPayout?.address || "";
    // the Wallet's Swap: this step's button makes the exchange (K 5d9bb760 executes:); where it
    // lands stays as asked while it does (K 46bde0ad, audit 2026-12-01-2 L8)
    const executes = state.mode === "other";
    const busy = executes && creating();
    const off = busy || (choosing && !state.payoutOverride) || (!choosing && !fresh && (executes || state.payoutError));
    return `
      <div class="swap-step${busy ? " busy" : ""}">
        ${stepQuestionHtml("Where should your Kaspa land?")}
        ${choicePillsHtml([
          { id: "swap-dest-fresh", title: "Fresh Address", on: !choosing },
          { id: "swap-dest-choose", title: "Choose an Address", on: choosing },
        ])}
        ${choosing ? '<div data-swap-dest-list></div>' : `<div class="sk-card swap-dest-fresh">
          <p class="small muted">A new address that has never been used, so this purchase stays apart from your username and chats.</p>
          ${fresh ? `<span class="mono tiny swap-mono">${esc(fresh)}</span>` : state.payoutError ? `<span class="small kl-orange">${esc(state.payoutError)}</span>` : '<div class="center-text"><span class="spinner small-spin"></span></div>'}
        </div>`}
        <div class="swap-foot">
          ${executes ? failureNoteHtml() : ""}
          <button class="big" data-swap-continue ${off ? "disabled" : ""}>${busy ? '<span class="spinner small-spin"></span>' : executes ? esc(WALLET_SWAP_TEXT.title) : "Continue"}</button>
        </div>
      </div>`;
  };
  // --- Sell's first step (K 09c9e601 SwapSellFromStep, K-Desktop 6dfa609 / e88ea0a): which address
  // the Kaspa goes from - every address holding Kaspa, the Chatting Address and quantum ones too. The
  // saved balances show at once, the node's replace them.
  const applySellFrom = (st, loaded) => {
    if (!loaded) return;
    st.chatting = loaded.chatting || st.chatting;
    st.entries = Array.isArray(loaded.entries) ? loaded.entries : st.entries;
    st.spent = loaded.spent instanceof Set ? loaded.spent : st.spent;
  };
  /** Manage Addresses' last figures, from storage: { chatting, entries, spent }. */
  const savedSellFromEntries = async () => {
    const [addresses, balances, spending] = await Promise.all([
      wallet.cachedAddresses(accountId).catch(() => null),
      wallet.cachedBalances(accountId).catch(() => null),
      wallet.spendingState(accountId).catch(() => null),
    ]);
    const entries = Object.entries(addresses?.spending || {}).map(([key, address]) => {
      const index = Number(key);
      return {
        index, address, label: spending ? wallet.labelFor(spending, index) : "",
        balanceSompi: balances?.spending?.[key] ?? 0n, hidden: Boolean(spending?.hidden?.includes(index)),
      };
    }).filter((e) => Number.isInteger(e.index) && e.address);
    const spent = new Set((spending?.qSpent || []).map((a) => String(a).toLowerCase()));
    return { chatting: main ? { address: main, balanceSompi: balances?.main ?? null } : null, entries, spent };
  };
  /** The node's: every revealed address with its balance (Manage Addresses' list). */
  const liveSellFromEntries = async () => {
    const list = await wallet.spendingList();
    if (list.accountId !== accountId) return null;
    let mainSompi = null;
    try { mainSompi = main ? ((await wallet.balancesFor([main]))[main] ?? null) : null; } catch { mainSompi = null; }
    return {
      chatting: main && mainSompi != null ? { address: main, balanceSompi: mainSompi } : null,
      entries: list.rows.map((r) => ({ index: r.index, address: r.address, label: r.label, balanceSompi: r.balanceSompi, hidden: r.hidden })),
      spent: new Set(list.rows.filter((r) => r.spent).map((r) => String(r.address).toLowerCase())),
    };
  };
  const onSellFromStep = (st) => state.sellFrom === st && currentStep().kind === "sell";
  const loadSellFromLive = async (st) => {
    st.loading = true;
    let loaded = null;
    try { loaded = await liveSellFromEntries(); } catch { loaded = null; }
    if (state.sellFrom !== st) return;
    applySellFrom(st, loaded);
    st.loading = false;
    st.live = true;
    st.at = Date.now();
    if (onSellFromStep(st)) paint();
    if (state.sellFrom === st) redrawSaleSheet?.();
  };
  const sellFromData = () => {
    let st = state.sellFrom;
    if (!st) {
      // the Chatting Address is always there, its balance once known
      st = { chatting: main ? { address: main, balanceSompi: null } : null, entries: [], spent: new Set(), live: false, at: 0, loading: false };
      state.sellFrom = st;
      savedSellFromEntries().then((saved) => {
        if (state.sellFrom !== st || st.live) return;
        applySellFrom(st, saved);
        if (onSellFromStep(st)) paint();
        redrawSaleSheet?.();
      }).catch(() => {});
    }
    if (!st.loading && (!st.live || Date.now() - st.at > SELL_FROM_REUSE_MS)) loadSellFromLive(st);
    return st;
  };
  const sellFromRows = () => {
    const st = sellFromData();
    const choices = sellFromChoices({
      chatting: st.chatting, entries: st.entries,
      quantumSpent: (address) => st.spent.has(String(address).toLowerCase()),
    });
    return { st, choices };
  };
  const sellFromHtml = () => {
    const { st, choices } = sellFromRows();
    // nothing picked yet, or a pick no longer listed: the first address holding Kaspa (K
    // pickDefaultIfNeeded)
    const pick = defaultSellPick({ target: saleTarget(), choices });
    if (pick) setSaleFrom(pick);
    const current = saleTarget()?.address;
    const canContinue = hasValidSellPick({ target: saleTarget(), choices });
    const rows = choices.map((c, i) => {
      const on = c.target.address === current;
      const tag = c.quantum ? quantumTagHtml({ quantum: true, spent: c.quantum === "revealedWithFunds", funded: true }) : "";
      return `<button type="button" class="ss-source-row swap-sell-from-row${on ? " current" : ""}" data-swap-sell-from="${i}" aria-pressed="${on}">
          <span class="ss-source-copy"><span class="ss-source-name"><span class="ellipsis">${esc(c.target.label)}</span>${tag}</span><span class="mono tiny muted">${esc(shortMiddle(c.target.address))}</span></span>
          <span class="ss-source-balance swap-sell-from-balances"><span class="${c.kasSompi != null && c.kasSompi > 0n ? "" : "muted"}">${esc(c.kasSompi == null ? "-- KAS" : kasAmountLabel(c.kasSompi))}</span></span>
          <span class="ss-source-check" aria-hidden="true">${on ? ICONS.checkmark : ""}</span>
        </button>`;
    }).join("");
    return `
      <div class="swap-step">
        ${stepQuestionHtml(SELL_FROM_TEXT.sellQuestion)}
        ${stepNoteHtml(SELL_FROM_TEXT.sellNote)}
        <div class="ss-address-list">${rows}${st.loading ? '<div class="ss-list-loading"><span class="spinner"></span></div>' : ""}</div>
        <div class="swap-foot">
          <button class="big" data-swap-sell-continue ${canContinue ? "" : "disabled"}>${esc(SELL_FROM_TEXT.continue)}</button>
        </div>
      </div>`;
  };
  /** The rows the open step shows, for a click (the same list it was drawn from). */
  const sellFromChoiceAt = (index) => (currentStep().kind === "sell" ? sellFromRows().choices[index] || null : null);

  const coinOf = (ticker, network) => {
    if (ticker === "kas") return KAS;
    // a past Trestly swap's kUSDT reads "kUSDT"
    return coinByKey(`${ticker}:${network}`) || { ticker, network, displayName: displayTicker(ticker) };
  };
  const groupedFigure = (text) => {
    const raw = String(text ?? "");
    const [whole, decimals] = raw.split(".");
    if (!/^\d+$/.test(whole || "")) return raw;
    // the exact figure, without trailing zeros (K 46bde0ad, audit 2026-12-01-2 L39)
    const frac = decimals?.replace(/0+$/, "") || null;
    return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac != null ? `.${frac}` : ""}`;
  };
  /** Where an order stands, in the deposit screen's words, from Waiting for payment on. */
  const depositStatusHtml = (swap, to) => {
    const status = String(swap.status || "").toLowerCase();
    const problem = ["failed", "refunded", "expired", "verifying"].includes(status);
    const lines = {
      confirming: ["Payment received", "Waiting for it to confirm."],
      exchanging: ["Exchanging", "ChangeNOW is converting your coins."],
      sending: [`Sending your ${to.displayName}`, "Almost done."],
      failed: ["Failed", "ChangeNOW couldn't finish this order. Check it on ChangeNOW."],
      refunded: ["Refunded", "ChangeNOW sent the coins back."],
      expired: ["Expired", "Nothing arrived in time. Start a new order."],
      verifying: ["Verifying", "ChangeNOW is checking this order."],
    };
    const [title, detail] = lines[status] || ["Waiting for payment", "Send the amount above. This screen updates by itself."];
    return `<div class="sk-card swap-deposit-status${problem ? " problem" : ""}">
        ${problem ? `<span class="kl-orange">${ICONS.warning}</span>` : '<span class="spinner small-spin"></span>'}
        <span class="tx-meta"><span class="strong small">${esc(title)}</span><span class="muted tiny">${esc(detail)}</span></span>
      </div>`;
  };
  /** A ChangeNOW order's deposit (K SwapDepositScreen): what to send and where, the status, the
   *  transaction ID. Drawn from the exchange made, never the coins picked now (K audit 2026-11-24 #2). */
  const depositHtml = (id) => {
    const swap = state.history.find((x) => x.id === id);
    if (!swap) return '<div class="center-text pad"><span class="spinner"></span></div>';
    const from = coinOf(swap.fromTicker, swap.fromNetwork);
    const to = coinOf(swap.toTicker, swap.toNetwork);
    const payin = String(swap.payinAddress || "");
    return `
      <div class="swap-deposit">
        <div class="center-text swap-deposit-head">
          <div class="strong">${esc(`Send ${groupedFigure(swap.fromAmount)} ${from.displayName}`)}</div>
          <div class="muted small">${esc(to.ticker === "kas" ? "to buy Kaspa" : `to sell it for ${to.displayName}`)}</div>
        </div>
        ${depositStatusHtml(swap, to)}
        ${payin ? `<button class="swap-qr-button" data-swap-copy="${esc(payin)}" aria-label="Copy deposit address"><canvas class="swap-qr" data-swap-qr="${esc(payin)}" width="180" height="180"></canvas></button>` : ""}
        <div class="sk-card swap-deposit-card"><span class="muted tiny">Deposit Address</span><span class="mono tiny swap-mono">${esc(payin)}</span>
          <button class="bar-text accent strong" data-swap-copy="${esc(payin)}">Copy Address</button></div>
        <div class="sk-card swap-deposit-card"><span class="muted tiny">Amount to Send</span><span class="strong">${esc(`${groupedFigure(swap.fromAmount)} ${from.displayName}`)}</span>
          <button class="bar-text accent strong" data-swap-copy-amount="${esc(swap.fromAmount)}">Copy Amount</button></div>
        ${swap.payinExtraId ? `<div class="sk-card swap-result">${payinExtraHtml(swap.payinExtraIdName || "Extra ID", swap.payinExtraId)}</div>` : ""}
        ${from.ticker === "kas" ? depositSendKasHtml(swap) : ""}
        <div class="sk-card swap-deposit-card"><span class="muted tiny">Transaction ID</span><span class="mono tiny swap-mono">${esc(swap.id)}</span>
          <div class="swap-links">
            <button class="bar-text accent strong" data-swap-copy-id="${esc(swap.id)}">Copy ID</button>
            <a class="bar-text accent strong" href="https://changenow.io/exchange/txs/${encodeURIComponent(swap.id)}" target="_blank" rel="noopener noreferrer">View on ChangeNOW</a>
          </div></div>
        ${swap.toAmount ? `<p class="muted tiny center-text">${esc(`You get about ${swapAmountText(swap.toAmount)} ${to.displayName}, sent to ${shortMiddle(swap.payoutAddress)}.`)}</p>` : ""}
      </div>`;
  };
  /** "Send KAS from K", only while the order waits for its deposit and K hasn't sent it; once sent,
   *  that transaction instead (K d88891ea: the deposit could be paid twice before ChangeNOW saw it). */
  const depositSendKasHtml = (swap) => {
    // sent, but the network never answered (K-Desktop caf31b5 #2): its status to check, never the button
    if (swap.kasSendUnconfirmed) {
      const txid = String(swap.kasSendTxId || "");
      return `<div class="sk-card swap-deposit-card"><span class="muted tiny">${esc(SWAP_GUARD_TEXT.kasSendPendingTitle)}</span>${txid ? `<span class="mono tiny swap-mono">${esc(txid)}</span>
          <button class="bar-text accent strong" data-swap-copy-txid="${esc(txid)}">Copy</button>` : ""}
          <span class="muted tiny">${esc(SWAP_GUARD_TEXT.kasSendPendingNote)}</span>
          <button class="bar-text accent strong" data-swap-check-status="${esc(swap.id)}">Check Status</button></div>`;
    }
    if (swap.kasSendTxId) {
      const txid = swap.kasSendTxId === "sent" ? "" : swap.kasSendTxId;
      return `<div class="sk-card swap-deposit-card"><span class="muted tiny">Sent from K</span>${txid ? `<span class="mono tiny swap-mono">${esc(txid)}</span>
          <button class="bar-text accent strong" data-swap-copy-txid="${esc(txid)}">Copy</button>` : '<span class="small">Sent</span>'}</div>`;
    }
    // paid from another wallet (or an order from before K kept where a sale came from): no send here,
    // only the address and QR code (K iOS bbb15042 canSendFromK)
    if (!swap.soldFrom?.address) return "";
    const status = String(swap.status || "new").toLowerCase();
    if (status !== "new" && status !== "waiting") return "";
    // why the Review didn't open by itself (audit 2026-12-05 S1, S4)
    const held = heldDeposits.get(swap.id);
    return `${held ? `<p class="swap-max-note swap-shortfall" role="note">${esc(held)}</p>` : ""}<button class="big" data-swap-send-kas="${esc(swap.id)}">Send KAS from K</button>`;
  };
  /** Whether a portfolio holds the swap now, under its swap key or one of its Kaspa transactions (K
   *  5d9bb760 swapKeysInPortfolios, 46bde0ad isInPortfolio): an entry deleted in Portfolio can be added
   *  again. Until that's read, what was noted when it was added. */
  const swapHeld = (swap) => (state.heldKeys ? swapHeldUnderKeys(swap, state.heldKeys) : swap?.addedToPortfolio === true);
  const readHeldKeys = async () => {
    try {
      const core = await import("./portfolio-core.js");
      await core.loadStore();
      state.heldKeys = core.allSourceTxIds();
    } catch { /* what was noted stands */ }
  };
  const portfolioButtonHtml = (swap) => {
    const held = swapHeld(swap);
    return `<button class="big swap-portfolio${held ? " added" : ""}" data-swap-add-portfolio="${esc(swap.id)}" ${held ? "disabled" : ""}>${held ? ICONS.checkmark : CHART_PIE}<span>${esc(held ? SWAP_PORTFOLIO_TEXT.added : SWAP_PORTFOLIO_TEXT.title)}</span></button>`;
  };
  const completeHtml = (id) => {
    const swap = state.history.find((x) => x.id === id);
    const from = swap ? coinOf(swap.fromTicker, swap.fromNetwork) : null;
    const to = swap ? coinOf(swap.toTicker, swap.toNetwork) : null;
    return `
      <div class="swap-finish">
        <span class="swap-finish-mark">${ICONS.checkBig}</span>
        <div class="strong">${esc(swap?.toTicker === "kas" ? "Purchase Complete" : "Sale Complete")}</div>
        ${swap ? `<p class="muted small center-text">${esc(`You paid ${groupedFigure(swap.fromAmount)} ${from.displayName}`)}${swap.toAmount ? `<br>${esc(`You got about ${swapAmountText(swap.toAmount)} ${to.displayName}`)}` : ""}</p>` : ""}
        ${swap ? portfolioButtonHtml(swap) : ""}
        <button class="ghost" data-swap-done>Done</button>
      </div>`;
  };
  /** The pair picked on the coin step (K choosePair): Kaspa is always one side, so which side it's
   *  on sets the direction. Buying goes on to "where", selling straight to the order. */
  const choosePair = (coinPicked, kasSends) => {
    preparePair(coinPicked, kasSends);
    state.flowPath.push({ kind: kasSends ? "form" : "destination" });
    paint();
  };
  /** The pair set up without moving on (K preparePair). */
  const preparePair = (coinPicked, kasSends) => {
    state.kasIsSendSide = kasSends;
    state.amountText = ""; state.receiveAmountText = ""; state.editedSide = "send";
    state.payoutOverride = null;
    state.destination = "fresh";
    setOtherCoin(coinPicked);
  };
  /** The Wallet's Swap (K 5d9bb760 SwapView(start: .swapOther)): the order, Kaspa bought to start
   *  with. No address carries over. */
  const beginWalletSwap = () => {
    state.flowStart = "swapOther";
    state.flowPath = [];
    state.mode = "other";
    setSaleFrom(null);
    state.saleFromAnotherWallet = false;
    preparePair(sideCoins()[1] || USDC_POLYGON, false);
  };
  /** The Wallet's Swap's coin for a side (K 5d9bb760 coinPickerSide): Kaspa or any ChangeNOW coin, over the
   *  order. Kaspa is always one side: picking it moves it there, another coin there moves it away. */
  const openSideCoinPicker = (side) => {
    if (state.mode !== "other" || creating()) return;
    let query = "";
    const expanded = new Set();
    const listHtml = () => coinChoiceListHtml(coinRowsOf(sideCoins(), query, expanded), expanded);
    const sheet = openPanel({
      title: "Choose a Coin", leading: "Cancel", full: true, stack: true,
      body: `<div class="swap-step">
        ${stepQuestionHtml(sideCoinQuestion(side))}
        <label class="ab-search"><span class="muted">${ICONS.search}</span><input data-side-search placeholder="Search coins" autocomplete="off" /></label>
        <div class="swap-choice-list" data-side-list>${listHtml()}</div>
      </div>`,
    });
    const list = sheet.panel.querySelector("[data-side-list]");
    sheet.panel.querySelector("[data-side-search]").oninput = (event) => { query = event.target.value; list.innerHTML = listHtml(); };
    list.onclick = (event) => {
      const group = event.target.closest("[data-swap-choice-group]")?.dataset.swapChoiceGroup;
      if (group) {
        if (expanded.has(group)) expanded.delete(group); else expanded.add(group);
        list.innerHTML = listHtml();
        return;
      }
      const key = event.target.closest("[data-swap-choice]")?.dataset.swapChoice;
      if (!key) return;
      const coinPicked = key === `${KAS.ticker}:${KAS.network}` ? KAS : coinByKey(key);
      sheet.close();
      if (!coinPicked || gone() || creating()) return;
      const pick = sideCoinPick({ coin: coinPicked, side, kasIsSendSide: state.kasIsSendSide });
      if (pick.flip) flipDirection();
      if (pick.otherCoin) setOtherCoin(pick.otherCoin);
      paint();
    };
  };
  /** A sale's From (K iOS bbb15042 SwapSaleSourceSheet): Another Wallet, then every one of K's
   *  addresses holding Kaspa, quantum ones too. */
  let redrawSaleSheet = null;
  const openSaleSourcePicker = () => {
    if (!asksSaleSource() || creating()) return;
    const sheet = openPanel({
      title: SELL_FROM_TEXT.from, leading: "Cancel", full: true, stack: true,
      body: `<div class="swap-step">${stepQuestionHtml(SELL_FROM_TEXT.sellQuestion)}<div class="ss-address-list" data-sale-list></div></div>`,
      onClose: () => { redrawSaleSheet = null; },
    });
    const list = sheet.panel.querySelector("[data-sale-list]");
    let targets = [];
    const check = (on) => `<span class="ss-source-check" aria-hidden="true">${on ? ICONS.checkmark : ""}</span>`;
    const draw = () => {
      const { st, choices } = sellFromRows();
      const held = choices.filter((c) => c.kasSompi != null && c.kasSompi > 0n);
      targets = held.map((c) => c.target);
      list.innerHTML = `<button type="button" class="ss-source-row${state.saleFromAnotherWallet ? " current" : ""}" data-sale-pick="other">
          <span class="ss-source-copy"><span class="ss-source-name"><span class="ellipsis">${esc(SELL_FROM_TEXT.anotherWallet)}</span></span><span class="muted tiny">${esc(SELL_FROM_TEXT.anotherWalletHint)}</span></span>
          ${check(state.saleFromAnotherWallet)}
        </button>
        ${held.map((c, i) => {
          const on = c.target.address === state.saleFrom?.address;
          const tag = c.quantum ? quantumTagHtml({ quantum: true, spent: c.quantum === "revealedWithFunds", funded: true }) : "";
          return `<button type="button" class="ss-source-row swap-sell-from-row${on ? " current" : ""}" data-sale-pick="${i}">
            <span class="ss-source-copy"><span class="ss-source-name"><span class="ellipsis">${esc(c.target.label)}</span>${tag}</span><span class="mono tiny muted">${esc(shortMiddle(c.target.address))}</span></span>
            <span class="ss-source-balance swap-sell-from-balances"><span>${esc(kasAmountLabel(c.kasSompi))}</span></span>
            ${check(on)}
          </button>`;
        }).join("")}
        ${st.loading ? '<div class="ss-list-loading"><span class="spinner"></span></div>' : ""}`;
    };
    redrawSaleSheet = () => { if (list.isConnected) draw(); };
    draw();
    list.onclick = (event) => {
      const pick = event.target.closest("[data-sale-pick]")?.dataset.salePick;
      const target = pick === "other" ? null : targets[Number(pick)];
      if (pick == null || target === undefined) return;
      sheet.close();
      if (!gone() && asksSaleSource() && !creating()) setSaleSource(target);
    };
  };
  // Before You Swap (iOS SwapAgreementsView): ChangeNOW, with its terms and a checkbox; Continue once
  // it's checked, Cancel leaves.
  const disclaimerHtml = () => {
    const a = AGREEMENTS.changenow;
    return `
      <div class="swap-agreements">
        <div class="sk-card swap-disclaimer">
          <div class="swap-agreement-head"><span class="accent swap-agreement-icon">${SWAP}</span><span class="tx-meta"><span class="strong">${esc(a.title)}</span><span class="muted tiny">${esc(a.subtitle)}</span></span></div>
          <p class="small muted">${esc(a.text)}</p>
          <a class="accent strong small" href="https://changenow.io/terms-of-use" target="_blank" rel="noopener noreferrer">${esc(a.termsTitle)}</a>
          <label class="swap-terms"><input type="checkbox" data-swap-terms="changenow" ${state.checks.changenow ? "checked" : ""} /><span class="small">${esc(a.checkbox)}</span></label>
        </div>
        <div class="swap-foot">
          <button class="big" data-swap-agree ${state.checks.changenow ? "" : "disabled"}>Continue</button>
          <button class="bar-text muted" data-swap-not-now>Cancel</button>
        </div>
      </div>`;
  };

  /** The order page: the form, unless ChangeNOW can't be reached (K-Desktop d570abd renderSwapPage). */
  function swapPageHtml() {
    if (state.availability === "on") return formHtml();
    const other = '<button class="bar-text accent strong" data-swap-choose-coin>Choose Another Coin</button>';
    if (state.availability === "checking") return '<div class="center-text pad"><span class="spinner"></span></div>';
    if (state.availability === "permission") {
      return `<div class="swap-empty"><span class="accent">${SWAP}</span><div class="strong">ChangeNOW</div>
        <p class="muted small">ChangeNOW orders go through KaChat's server (desktop.kachat.app), which talks to ChangeNOW for you. Allow K to reach it to use ${esc(state.otherCoin.displayName)}.</p>
        <button class="big" data-swap-allow>Allow</button>${other}</div>`;
    }
    return `<div class="swap-empty"><span class="accent">${SWAP}</span><div class="strong">${esc(SWAP_UNAVAILABLE_TITLE)}</div>
        <p class="muted small">K is not connected to ChangeNOW at the moment, so ${esc(state.otherCoin.displayName)} can't be used. Please try again later.</p>
        <button class="ghost" data-swap-retry>Try Again</button>${other}</div>`;
  }
  function stepHtml(step) {
    switch (step.kind) {
      case "buy": return coinChoiceHtml("What do you want to pay with?");
      // the address first, then what for (K 09c9e601, owner 2026-11-28)
      case "sell": return sellFromHtml();
      case "sellCoin": return coinChoiceHtml(SELL_FROM_TEXT.sellCoinQuestion);
      // the Wallet's Swap (K 5d9bb760): the order, a sale's From on it (K bbb15042)
      case "swapOther": return swapPageHtml();
      case "history": return historyHtml();
      case "destination": return destinationHtml();
      case "form": return swapPageHtml();
      case "deposit": return depositHtml(step.id);
      case "complete": return completeHtml(step.id);
      default: return "";
    }
  }
  /** ChangeNOW's agreement comes before anything that uses it (K SwapView). */
  const needsAgreement = () => !state.agreed;
  function bodyHtml() {
    if (needsAgreement(currentStep())) return disclaimerHtml();
    return `<div data-swap-page class="swap-page">${stepHtml(currentStep())}</div>`;
  }

  /** The panel's bar for the step: its title, Back one step up, and Done at the top right (K 5d9bb760):
   *  a first screen's way out, and any step's. Buy/Sell History's Select is at the top left. Cancel on
   *  the agreement; Purchase / Sale Complete has its own Done. */
  function paintBar(step) {
    const bar = handle.panel.querySelector(".panel-bar");
    if (!bar) return;
    const agreements = needsAgreement(step);
    const title = agreements ? "Before You Swap" : stepTitle(step);
    bar.querySelector(".nav-title").textContent = title;
    // the order's title: the coin's whole name, on two lines if it needs them (K 4ada9c85)
    bar.querySelector(".nav-title").classList.toggle("swap-form-title", state.agreed && step.kind === "form");
    handle.panel.setAttribute("aria-label", title);
    const canBack = state.agreed && !finishedStep(step) && state.flowPath.length > 0;
    const cancels = agreements;
    bar.firstElementChild.outerHTML = canBack
      ? `<button class="bar-text" data-swap-back ${creating() ? "disabled" : ""}>${ICONS.back}<span>Back</span></button>`
      : cancels ? '<button class="bar-text" data-close>Cancel</button>'
        : step.kind === "history" && state.history.length ? `<button class="bar-text" data-swap-selecting>${state.selecting ? "Cancel" : "Select"}</button>` : "<span></span>";
    bar.lastElementChild.outerHTML = cancels || step.kind === "complete" ? "<span></span>" : '<button class="bar-text strong" data-close>Done</button>';
  }
  // drawn once per deposit address, then copied in (K-Desktop 14489c5 paintSwapQrs)
  function drawQrs(root) { paintSwapQrs(root); }
  let shownStep = "";
  function paint() {
    if (!handle?.isOpen()) return;
    const step = currentStep();
    // a step that shows (again) starts without an earlier attempt's failure; one made on the step
    // showing stays until something changes (K 46bde0ad, audit 2026-12-01-2 M1)
    const stepKey = `${state.flowStart}:${state.flowPath.length}:${step.kind}`;
    if (stepKey !== shownStep) { shownStep = stepKey; clearSwapFailure(); }
    paintBar(step);
    const host = handle.panel.querySelector("[data-swap]");
    host.innerHTML = bodyHtml();
    groupAmountInputsIn(host);
    drawQrs(host);
    if (state.agreed && step.kind === "destination" && state.destination === "chosen") mountDestinationList(host);
    syncDepositPolling(step);
  }
  /** Choose an Address: your addresses right on the step (OwnAddressList), the Chatting Address too. */
  function mountDestinationList(host) {
    const el = host.querySelector("[data-swap-dest-list]");
    if (!el) return;
    const list = mountOwnAddressList(el, {
      selectedAddress: state.payoutOverride?.address || null,
      onPick: (source) => {
        // the exchange being made pays the address it was asked with (K 46bde0ad, L8)
        if (creating()) return;
        clearSwapFailure();
        host.querySelector(".swap-failure")?.remove();
        state.payoutOverride = source.kind === "chatting" ? { index: null, address: source.address } : { index: source.index, address: source.address };
        list.setSelected(source.address);
        const button = host.querySelector("[data-swap-continue]");
        if (button) button.disabled = false;
      },
    });
  }
  /** Checks ChangeNOW every 10 s while the deposit screen shows; a finished order becomes Complete,
   *  and any other end stops the checks (K d88891ea). */
  let depositTimer = null;
  function syncDepositPolling(step) {
    const wanted = step.kind === "deposit" && state.agreed && handle?.isOpen() && !document.hidden;
    if (!wanted) { clearTimeout(depositTimer); depositTimer = null; return; }
    if (depositTimer) return;
    const id = step.id;
    if (SWAP_END_STATES.has(String(state.history.find((x) => x.id === id)?.status || "").toLowerCase())) return;
    depositTimer = setTimeout(async () => {
      depositTimer = null;
      const status = await refreshStatus(id);
      const now = currentStep();
      if (!handle?.isOpen() || now.kind !== "deposit" || now.id !== id) return;
      if (String(status || "").toLowerCase() === "finished") state.flowPath[state.flowPath.length - 1] = { kind: "complete", id };
      paint();
    }, 10_000);
  }
  const onVisibility = () => { if (handle?.isOpen()) syncDepositPolling(currentStep()); };
  document.addEventListener("visibilitychange", onVisibility);
  /** The step showing, again: the order around the field being typed in. */
  function paintStep() { if (isOrderStep(currentStep())) paintForm(); else paint(); }
  /** Redraws the form around the field being typed in, so it keeps its caret. */
  function paintForm() {
    if (!handle?.isOpen()) return;
    const page = handle.panel.querySelector("[data-swap-page]");
    const order = isOrderStep(currentStep());
    if (!page || !order || state.availability !== "on") { if (order) paint(); return; }
    const active = document.activeElement;
    const field = page.contains(active)
      ? active.dataset?.swapField || (active.matches?.("[data-swap-payout]") ? "payout" : active.matches?.("[data-swap-payout-extra]") ? "payout-extra" : null)
      : null;
    const caret = field ? active.selectionStart : null;
    page.innerHTML = formHtml();
    groupAmountInputsIn(page);
    drawQrs(page);
    if (field) {
      const again = field === "payout" ? page.querySelector("[data-swap-payout]")
        : field === "payout-extra" ? page.querySelector("[data-swap-payout-extra]")
          : page.querySelector(`[data-swap-field="${field}"]`);
      if (again) { again.focus(); try { again.setSelectionRange(caret, caret); } catch { /* not a text field */ } }
    }
  }

  // --- sheets ---

  const openDetails = (id) => {
    const swapNow = () => state.history.find((s) => s.id === id);
    if (!swapNow()) return;
    const sheet = openPanel({ title: "Swap Details", trailing: "Done", full: true, stack: true, body: '<div data-details class="swap-details"></div>' });
    const trestly = swapNow().provider === "trestly";
    const statusHtml = (swap) => `<div class="sk-label">Status</div>
        <div class="sk-card"><span class="strong ${statusClass(swap.status)}">${esc(capitalize(swap.status))}</span></div>`;
    const refreshHtml = (refreshing) => `<button class="bar-text accent strong" data-swap-refresh-detail ${refreshing ? "disabled" : ""}>${refreshing ? '<span class="spinner small-spin"></span>' : "Refresh Status"}</button>`;
    // A finished swap's Add to Portfolio, big and first under the swap (K 5d9bb760, owner 2026-12-01:
    // easy to see); "Added to Portfolio" (off) while a portfolio holds it
    const portfolioHtml = (swap) => (String(swap.status || "").toLowerCase() === "finished" ? portfolioButtonHtml(swap) : "");
    // A past kUSDT swap through Trestly's pool on Kaspa (K b49a021d): the address it traded from, its
    // status and its Kaspa transaction. No deposit address or exchange ID: nothing went to a third party.
    const trestlyHtml = (swap, refreshing) => `
        <div class="sk-card swap-result">
          <span class="strong small">${historyLine(swap)}</span>
          <span class="muted tiny">${esc(dateText(swap.createdAt))}</span>
        </div>
        ${portfolioHtml(swap)}
        <div class="sk-label">Swapped Through</div>
        <div class="sk-card"><span class="small">Trestly's kUSDT pool on Kaspa</span></div>
        <div class="sk-label">Address</div>
        <div class="sk-card"><button class="mono tiny swap-mono" data-swap-copy="${esc(swap.payoutAddress)}">${esc(swap.payoutAddress)}</button></div>
        ${statusHtml(swap)}
        <div class="sk-label">Transaction ID</div>
        <div class="sk-card"><button class="mono tiny swap-mono" data-swap-copy-txid="${esc(swap.id)}">${esc(swap.id)}</button></div>
        <div class="swap-links">
          ${refreshHtml(refreshing)}
          <a class="bar-text accent strong" href="${esc(wallet.explorerTxUrl(swap.id))}" target="_blank" rel="noopener noreferrer">View in Explorer</a>
        </div>`;
    const draw = (refreshing = false) => {
      const swap = swapNow();
      if (!sheet.isOpen()) return;
      if (!swap) { sheet.close(); return; }
      const host = sheet.panel.querySelector("[data-details]");
      host.innerHTML = trestly ? trestlyHtml(swap, refreshing) : `
        <div class="sk-card swap-result">
          <span class="strong small">${historyLine(swap)}</span>
          <span class="muted tiny">${esc(dateText(swap.createdAt))}</span>
          <canvas class="swap-qr" data-swap-qr="${esc(swap.payinAddress)}" width="180" height="180"></canvas>
        </div>
        ${portfolioHtml(swap)}
        <div class="sk-label">Deposit Address</div>
        <div class="sk-card"><button class="mono tiny swap-mono" data-swap-copy="${esc(swap.payinAddress)}">${esc(swap.payinAddress)}</button></div>
        ${swap.payinExtraId ? `<div class="sk-label">Deposit ${esc(swap.payinExtraIdName || "Extra ID")}</div>
        <div class="sk-card swap-result">${payinExtraHtml(swap.payinExtraIdName || "Extra ID", swap.payinExtraId)}</div>` : ""}
        ${swap.payoutAddress ? `<div class="sk-label">Payout Address</div>
        <div class="sk-card"><button class="mono tiny swap-mono" data-swap-copy="${esc(swap.payoutAddress)}">${esc(swap.payoutAddress)}</button></div>` : ""}
        ${swap.payoutExtraId ? `<div class="sk-label">Payout ${esc(swap.payoutExtraIdName || "Extra ID")}</div>
        <div class="sk-card"><button class="mono tiny swap-mono" data-swap-copy-extra="${esc(swap.payoutExtraId)}" data-swap-extra-name="${esc(swap.payoutExtraIdName || "Extra ID")}">${esc(swap.payoutExtraId)}</button></div>` : ""}
        ${statusHtml(swap)}
        <div class="sk-label">ChangeNOW Exchange ID</div>
        <div class="sk-card"><button class="mono tiny swap-mono" data-swap-copy-id="${esc(swap.id)}">${esc(swap.id)}</button></div>
        <div class="swap-links">
          ${refreshHtml(refreshing)}
          <a class="bar-text accent strong" href="https://changenow.io/exchange/txs/${encodeURIComponent(swap.id)}" target="_blank" rel="noopener noreferrer">View on ChangeNOW</a>
        </div>`;
      drawQrs(host);
      bindCopies(host);
      host.querySelector("[data-swap-refresh-detail]").onclick = async () => {
        draw(true);
        const status = await refreshStatus(id);
        toast(status ? `Status: ${capitalize(status)}` : trestly ? "Couldn't reach the network - try again" : "Couldn't reach ChangeNOW - try again");
        draw(false);
        paint();
      };
      const add = host.querySelector("[data-swap-add-portfolio]");
      if (add) add.onclick = () => addToPortfolio(id, () => draw());
    };
    draw();
    // what the portfolios hold now: an entry deleted since turns the button back on
    readHeldKeys().then(() => draw());
  };

  /** Add to Portfolio, from the completion screen or an order's details (K 5d9bb760): the same two
   *  steps as a transaction's. `redraw()`: the screen that asked, once a portfolio holds it. */
  const addToPortfolio = async (id, redraw) => {
    const swap = state.history.find((s) => s.id === id);
    if (!swap || swapHeld(swap)) return;
    const { showAddSwapToPortfolio } = await import("./portfolio.js");
    showAddSwapToPortfolio(swap, {
      onAdded: async () => {
        changeHistory((list) => { const now = list.find((s) => s.id === id); if (!now) return false; now.addedToPortfolio = true; });
        await readHeldKeys();
        redraw?.();
      },
    });
  };

  function bindCopies(root) {
    for (const b of root.querySelectorAll("[data-swap-copy]")) b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.swapCopy); toast("Address copied to clipboard."); } catch { /* refused */ } };
    for (const b of root.querySelectorAll("[data-swap-copy-id]")) b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.swapCopyId); toast("Exchange ID copied"); } catch { /* refused */ } };
    for (const b of root.querySelectorAll("[data-swap-copy-extra]")) b.onclick = () => copyExtra(b);
    for (const b of root.querySelectorAll("[data-swap-copy-txid]")) b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.swapCopyTxid); toast("Transaction ID copied"); } catch { /* refused */ } };
  }
  async function copyExtra(button) {
    try { await navigator.clipboard.writeText(button.dataset.swapCopyExtra); toast(`${button.dataset.swapExtraName || "Extra ID"} copied`); } catch { /* refused */ }
  }

  /** Swap went away, however it did - closed, another sheet in its place, a lock (K 5d9bb760
   *  swapScreenClosed, audit 2026-12-01 M4): the previewed payout isn't held any more. */
  const endScreen = () => {
    if (ended) return;
    ended = true;
    watchRemoval.disconnect();
    clearTimeout(estimateTimer);
    estimateToken += 1;
    clearTimeout(depositTimer);
    depositTimer = null;
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("keydown", onEscape, true);
    stopHistoryWatch();
    if (openSwap === self) { openSwap = null; releasePayoutHold(); }
  };
  const self = {};
  let handingOff = false; // closing for Send KAS from K, which opens this order again
  handle = openPanel({
    title: "Swap", leading: "Cancel", full: true, body: '<div data-swap class="swap-root"></div>',
    onClose: () => { endScreen(); if (!handingOff) onClose?.(); },
  });
  openSwap = self;
  const backdrop = handle.panel.closest(".panel-backdrop");
  // a lock or an account switch takes the panel off without closing it (ui.js closeDialogs)
  const watchRemoval = new MutationObserver(() => { if (!handle.isOpen()) endScreen(); });
  watchRemoval.observe(document.body, { childList: true });
  // No way out by a click beside it or Escape past the first step, while an exchange is being made
  // (K 46bde0ad interactiveDismissDisabled, audit 2026-12-01-2 M3): Done closes it.
  const keptOpen = () => creating() || (state.flowPath.length > 0 && !finishedStep(currentStep()));
  backdrop.addEventListener("click", (event) => { if (event.target === backdrop && keptOpen()) event.stopImmediatePropagation(); }, true);
  function onEscape(event) {
    if (event.key !== "Escape" || !keptOpen()) return;
    // a sheet over it has its own Escape
    if ([...document.querySelectorAll(".panel-backdrop, .sheet-backdrop, .alert-backdrop")].pop() !== backdrop) return;
    event.preventDefault();
    event.stopPropagation();
  }
  window.addEventListener("keydown", onEscape, true);
  // an order another Swap was still making when it closed lands in this history too (K 46bde0ad W1)
  const stopHistoryWatch = onSwapHistoryChange((who) => {
    if (changingHistory || who.toLowerCase() !== String(main).toLowerCase()) return;
    state.history = readSwapHistory(main);
    for (const id of state.selected) if (!state.history.some((x) => x.id === id)) state.selected.delete(id);
    if (["history", "deposit"].includes(currentStep().kind)) paint();
  });
  const root = handle.panel.querySelector("[data-swap]");
  /** One step up (the bar's Back, and Choose Another Coin). */
  const goBack = () => {
    // the exchange being made answers on the step that asked for it
    if (creating()) return;
    if (!state.flowPath.length) { handle.close(); return; }
    state.flowPath.pop();
    if (!state.flowPath.length) { state.payoutOverride = null; state.destination = "fresh"; }
    paint();
  };
  handle.panel.querySelector(".panel-bar").addEventListener("click", (event) => {
    if (event.target.closest("[data-swap-back]")) goBack();
    // Buy/Sell History's Select (K 5d9bb760)
    if (event.target.closest("[data-swap-selecting]")) {
      const on = !state.selecting;
      endSelect();
      state.selecting = on && state.history.length > 0;
      paint();
    }
  });
  root.addEventListener("input", (event) => {
    const field = event.target.closest("[data-swap-field]");
    if (field) {
      if (field.readOnly) return;
      // cleaned as it's typed (K 5d9bb760, audit 2026-12-01 L8)
      const value = cleanSwapAmount(field.value);
      if (field.value !== value) field.value = value;
      clearSwapFailure(); // it was about the amount before
      if (field.dataset.swapField === "send") { state.amountText = value; state.editedSide = "send"; state.receiveAmountText = ""; }
      else { state.receiveAmountText = value; state.editedSide = "get"; state.amountText = ""; }
      reschedule();
      return;
    }
    if (event.target.closest("[data-swap-payout]")) {
      const had = Boolean(state.payoutText.trim());
      state.payoutText = event.target.value;
      // Swap wakes once there's somewhere for the coin to go (K 46bde0ad hasPayoutAddress)
      if (had !== Boolean(state.payoutText.trim())) paintForm();
      return;
    }
    if (event.target.closest("[data-swap-payout-extra]")) state.payoutExtraText = event.target.value;
    const search = event.target.closest("[data-swap-choice-search]");
    if (search) {
      state.coinQuery = search.value;
      const list = root.querySelector("[data-swap-choice-list]");
      if (list) list.innerHTML = coinChoiceListHtml();
    }
  });
  root.addEventListener("change", (event) => {
    const terms = event.target.closest("[data-swap-terms]");
    if (terms) { state.checks[terms.dataset.swapTerms] = terms.checked; paint(); }
  });
  root.addEventListener("click", async (event) => {
    const t = event.target;
    if (t.closest("[data-swap-allow]")) {
      let granted = false;
      try { granted = await ext.permissions.request(RELAY_PERMISSION); } catch { granted = false; }
      if (granted) { state.availability = "checking"; paint(); probe(); }
      return;
    }
    if (t.closest("[data-swap-retry]")) { state.availability = "checking"; paint(); probe(); return; }
    if (t.closest("[data-swap-agree]")) {
      if (!state.checks.changenow) return;
      state.agreed = true;
      write(AGREEMENTS_KEY, true);
      paint();
      reschedule();
      return;
    }
    if (t.closest("[data-swap-not-now]") || t.closest("[data-swap-done]")) { handle.close(); return; }
    if (t.closest("[data-swap-back]")) { goBack(); return; }
    if (t.closest("[data-swap-flip]")) {
      if (!state.mode || creating() || !isOrderStep(currentStep())) return;
      flipDirection();
      paint();
      return;
    }
    const pickSide = t.closest("[data-swap-side]");
    if (pickSide) { openSideCoinPicker(pickSide.dataset.swapSide === "get" ? "get" : "pay"); return; }
    // back on the coin step (the start; Sell's comes after its address), whatever came after it
    if (t.closest("[data-swap-choose-coin]")) {
      // the Wallet's Swap picks its coin on the order itself
      if (state.mode === "other") { openSideCoinPicker(state.kasIsSendSide ? "get" : "pay"); return; }
      state.flowPath = state.flowStart === "sell" ? [{ kind: "sellCoin" }] : [];
      state.payoutOverride = null;
      state.destination = "fresh";
      paint();
      return;
    }
    // the coin step
    const group = t.closest("[data-swap-choice-group]");
    if (group) {
      const ticker = group.dataset.swapChoiceGroup;
      if (state.coinExpanded.has(ticker)) state.coinExpanded.delete(ticker); else state.coinExpanded.add(ticker);
      const list = root.querySelector("[data-swap-choice-list]");
      if (list) list.innerHTML = coinChoiceListHtml();
      return;
    }
    const choice = t.closest("[data-swap-choice]");
    if (choice) {
      const c = coinByKey(choice.dataset.swapChoice);
      if (c) choosePair(c, currentStep().kind === "sellCoin");
      return;
    }
    // Sell's address step
    const sellFrom = t.closest("[data-swap-sell-from]");
    if (sellFrom) {
      // the exchange being made keeps the address it was asked from (K 46bde0ad, L8)
      if (creating()) return;
      const c = sellFromChoiceAt(Number(sellFrom.dataset.swapSellFrom));
      if (!c || c.blocked) return;
      setSaleFrom(c.target);
      clearSwapFailure(); // it was about the address before
      paint();
      return;
    }
    if (t.closest("[data-swap-sell-continue]")) {
      if (currentStep().kind !== "sell" || creating()) return;
      if (!hasValidSellPick({ target: saleTarget(), choices: sellFromRows().choices })) return;
      state.coinQuery = "";
      state.coinExpanded = new Set();
      state.flowPath.push({ kind: "sellCoin" });
      paint();
      return;
    }
    // the "where" step
    if (creating() && t.closest("#swap-dest-fresh, #swap-dest-choose")) return;
    if (t.closest("#swap-dest-fresh")) {
      if (state.destination === "fresh") return;
      state.destination = "fresh";
      state.payoutOverride = null;
      clearSwapFailure();
      paint();
      return;
    }
    if (t.closest("#swap-dest-choose")) {
      if (state.destination === "chosen") return;
      clearSwapFailure();
      state.destination = "chosen";
      state.payoutOverride = null;
      paint();
      return;
    }
    const proceed = t.closest("[data-swap-continue]");
    if (proceed) {
      if (proceed.disabled) return;
      if (state.destination === "chosen" && !state.payoutOverride) return;
      // the Wallet's Swap into Kaspa: where it lands is picked, and its Swap makes the exchange
      // (K 5d9bb760 SwapDestinationStep(executes:))
      if (state.mode === "other") { execute(); return; }
      state.flowPath.push({ kind: "form" });
      paint();
      reschedule();
      refreshSaleBalances();
      return;
    }
    // the order
    if (t.closest("[data-swap-max]")) { setMaxAmount(); return; }
    if (t.closest("[data-swap-sale-from]")) { openSaleSourcePicker(); return; }
    if (t.closest("[data-swap-create]")) {
      // the Wallet's Swap into Kaspa: where it lands is asked next, and that step's Swap makes the
      // exchange (K 5d9bb760). Selling Kaspa, From is on the order: the exchange is made here (K bbb15042)
      if (state.mode === "other") {
        if (state.estimate.status !== "success" || creating() || (toCoin().ticker !== "kas" && !state.payoutText.trim())) return;
        const extra = checkPayoutExtraId(toCoin(), state.payoutExtraText);
        if (extra.error) { failSwap(extra.error); return; }
        if (asksSaleSource()) { if (hasSaleSource() && !saleShortNow()) execute(); return; }
        state.flowPath.push({ kind: "destination" });
        paint();
        return;
      }
      execute();
      return;
    }
    // a deposit K sent without the network answering: its status, never a second send
    const checkStatus = t.closest("[data-swap-check-status]");
    if (checkStatus) {
      checkStatus.disabled = true;
      const status = await refreshStatus(checkStatus.dataset.swapCheckStatus);
      toast(status ? `Status: ${capitalize(status)}` : "Couldn't reach ChangeNOW - try again");
      const now = currentStep();
      if (now.kind === "deposit" && now.id === checkStatus.dataset.swapCheckStatus && String(status || "").toLowerCase() === "finished") state.flowPath[state.flowPath.length - 1] = { kind: "complete", id: now.id };
      paint();
      return;
    }
    // the deposit screen
    const copyAmount = t.closest("[data-swap-copy-amount]");
    if (copyAmount) { try { await navigator.clipboard.writeText(copyAmount.dataset.swapCopyAmount); toast("Amount copied"); } catch { /* refused */ } return; }
    const copyTxid = t.closest("[data-swap-copy-txid]");
    if (copyTxid) { try { await navigator.clipboard.writeText(copyTxid.dataset.swapCopyTxid); toast("Transaction ID copied"); } catch { /* refused */ } return; }
    const sendKas = t.closest("[data-swap-send-kas]");
    if (sendKas) { sendKasFromK(sendKas.dataset.swapSendKas); return; }
    const addPortfolio = t.closest("[data-swap-add-portfolio]");
    if (addPortfolio) {
      addToPortfolio(addPortfolio.dataset.swapAddPortfolio, () => { if (currentStep().kind === "complete") paint(); });
      return;
    }
    // history
    const open = t.closest("[data-swap-open]");
    if (open) { openDetails(open.dataset.swapOpen); return; }
    // Buy/Sell History's Select (K 5d9bb760)
    const select = t.closest("[data-swap-select]");
    if (select) {
      const id = select.dataset.swapSelect;
      if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
      paint();
      return;
    }
    if (t.closest("[data-swap-select-all]")) {
      state.selected = state.selected.size === state.history.length ? new Set() : new Set(state.history.map((x) => x.id));
      paint();
      return;
    }
    if (t.closest("[data-swap-select-delete]")) {
      const ids = new Set([...state.selected].filter((id) => state.history.some((x) => x.id === id)));
      if (!ids.size) return;
      // in the panel in the middle (K iOS 4b37172c; an alert before)
      askInPanel({
        title: deleteSwapsTitle(ids.size), note: DELETE_SWAPS_MESSAGE,
        choices: [{ title: "Delete", icon: ICONS.trash, tint: "danger", action: () => { changeHistory((list) => list.filter((x) => !ids.has(x.id))); endSelect(); paint(); } }],
      });
      return;
    }
    const copy = t.closest("[data-swap-copy]");
    if (copy) { try { await navigator.clipboard.writeText(copy.dataset.swapCopy); toast("Address copied to clipboard."); } catch { /* refused */ } return; }
    const copyId = t.closest("[data-swap-copy-id]");
    if (copyId) { try { await navigator.clipboard.writeText(copyId.dataset.swapCopyId); toast("Transaction ID copied"); } catch { /* refused */ } return; }
    const copyExtraId = t.closest("[data-swap-copy-extra]");
    if (copyExtraId) copyExtra(copyExtraId);
  });
  /** The deposit screen's Send KAS from K (K SwapDepositScreen): Send Kaspa filled in with the
   *  deposit's address and amount; back on this order's deposit screen afterwards. */
  async function sendKasFromK(id) {
    // once: a click just before the Review opens by itself, or a double click, opens one Send Kaspa
    // (audit 2026-12-05 S5). Free again only when none opened.
    if (sendingKas) return;
    sendingKas = true;
    let opened = false;
    try { opened = await openKasSend(id); } finally { if (!opened) sendingKas = false; }
  }
  /** -> true once Send Kaspa is open (nothing opened: undefined). */
  async function openKasSend(id) {
    // the send recorded on the order (shared/ui/swap-quote.js recordDepositSend, K-Desktop caf31b5
    // #2): the moment the node takes it, or as pending when the network never answered. Either way
    // its button gives way to it, so the deposit can't be paid twice before ChangeNOW sees it.
    const note = (what) => changeHistory((list) => recordDepositSend(list.find((x) => x.id === id), what));
    // the order as saved now, not this screen's copy: another window may have sent it meanwhile
    // (audit 2026-12-05 S2)
    state.history = readSwapHistory(main);
    const swap = state.history.find((x) => x.id === id);
    // ChangeNOW's own figure for the deposit (K-Desktop caf31b5 #5), as the order keeps it
    const amountSompi = swap ? sompiFromUserText(String(swap.fromAmount || "")) : null;
    if (swap && (swap.kasSendTxId || swap.kasSendUnconfirmed)) { paint(); return; }
    if (!swap?.payinAddress || !swap.soldFrom?.address || swap.kasSendTxId || swap.kasSendUnconfirmed || amountSompi == null || !main) return;
    // from the address the sale was picked on, locked (K 09c9e601 sellSourceBySwapId); checked by
    // address: one its index no longer derives (another account's) is refused (K-Desktop 6dfa609 L7)
    const from = sellSendSource(swap.soldFrom);
    let source = { kind: "main" };
    let fromAddress = main;
    if (from.locked) {
      const derivedAddress = from.spendingIndex == null ? main : await wallet.swapPayoutAddressAt(from.spendingIndex).catch(() => "");
      if (lockedSourceMismatch({ expectedAddress: from.address, derivedAddress })) { toast(SWAP_GUARD_TEXT.lockedSourceNotInAccount); return; }
      source = from.spendingIndex == null ? { kind: "main" } : { kind: "spending", index: from.spendingIndex };
      fromAddress = from.address;
    }
    const [{ showSend }, dock] = await Promise.all([import("./send.js"), import("./dock.js")]);
    // closed meanwhile, or sent from another window while this looked: nothing opens
    if (gone()) return;
    const now = readSwapHistory(main).find((x) => x.id === id);
    if (!now || now.kasSendTxId || now.kasSendUnconfirmed) { state.history = readSwapHistory(main); paint(); return; }
    handingOff = true;
    handle.close();
    showSend({
      source, fromAddress, lockedSource: from.locked, navTitle: "Send Kaspa",
      recipient: swap.payinAddress, amountSompi,
      // address, amount and From were all settled on the order: it opens on the Review (K iOS
      // bbb15042 isSwapDeposit, K-Desktop 909f153)
      swapDeposit: from.locked, recipientName: "ChangeNOW",
      // read again at the swipe: another window may have paid this deposit while the Review was up
      // (audit 2026-12-05 S2)
      beforeSend: async () => {
        const saved = readSwapHistory(main).find((x) => x.id === id);
        return !saved || saved.kasSendTxId || saved.kasSendUnconfirmed ? "This deposit was already sent from K in another window. Check its status instead." : null;
      },
      onSent: ({ txid } = {}) => note({ txid }),
      // it may land: kept as pending, its status to check, not sent again (K iOS d88891ea)
      onOutcomeUnknown: ({ txid } = {}) => note({ txid, unconfirmed: true }),
      onClose: () => { dock.returnToTab(); showSwap({ deposit: id, onClose }); },
    });
    return true;
  }
  if (state.flowStart === "swapOther") beginWalletSwap();
  paint();
  refreshSaleBalances();
  readHeldKeys().then(() => { if (currentStep().kind === "complete") paint(); });
  loadNextPayout().then(() => {
    if (currentStep().kind === "destination") paint(); else paintForm();
  });
  probe();
}
