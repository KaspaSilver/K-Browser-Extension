// Swap, Buy and Sell - K iOS SwapView / SwapService, after K-Desktop ui/swaps.js, in the extension's
// panels: ChangeNOW for coins on other networks, and kUSDT natively through Trestly's pool on Kaspa
// (src/swap-kusdt.js, shared/engine/kusdt-trade.js).
//
// - The Wallet's Swap (K 5d9bb760, owner 2026-12-01; K-Desktop d0adeed): showSwapStart asks "What do
//   you want to swap?". Kaspa with kUSDT: "Which address do you want to swap with?", then KAS ⇄ kUSDT
//   on it with a flip. Kaspa with Other Cryptos: the order with a coin picker on either side, Kaspa
//   always one of them, and a flip. Buying Kaspa, its Swap then asks "Where should your Kaspa land?"
//   and that step's Swap makes the exchange; selling Kaspa, From is a row on the order (one of your
//   addresses, with Max after the network fee, or Another Wallet) and Swap makes the exchange there,
//   its Send Kaspa Review opening by itself (K iOS bbb15042, K-Desktop 909f153). Done at the top right.
// - The Wallet's Buy is the card purchases only (src/buy-kaspa.js showBuyStart).
// - Buy/Sell History has Select (Select All, Delete) and Done. (A finished swap's Add to Portfolio went
//   with Portfolio, owner 2026-12-13.)
//
// The starts from before stay for the screens that open them (the Chatting Address' fund button,
// Send kUSDT's Swap for kUSDT), step by step as K's SwapView goes since 2026-11-26 (owner):
// - Buy: "What do you want to pay with?" (kUSDT, then USD Coin and Tether folded by network, then
//   the rest), "Where should your Kaspa land?" (a fresh address, the default, or one of yours, the
//   Chatting Address too; with kUSDT, the address that pays, since Trestly's trade lands its Kaspa
//   on the same one), then the order.
// - Sell (K 09c9e601, K-Desktop 6dfa609 / e88ea0a): "Where are you selling from?" (every address
//   holding Kaspa, the Chatting Address and quantum ones too), then "What do you want for your
//   Kaspa?" (kUSDT only from a regular address, the Chatting Address too), then the order. Send KAS
//   from K sends from that address; ChangeNOW refunds to it, or to the Chatting Address.
// - Buy kUSDT (K 09c9e601 / efebfbf2 / 7dcef32f, K-Desktop 6dfa609 / e88ea0a / c739567): "How do
//   you want to pay for kUSDT?" where the card is offered (Pay with Kaspa, or Pay with Debit Card:
//   buy-kaspa.js, kUSDT only), then "Which address pays for the kUSDT?" (regular addresses, the
//   Chatting Address last; another that can pay is the default), then the order.
// - The order: You Pay / You Get, either typed (kUSDT: You Pay only), no flip, no coin picker, and
//   its Buy Kaspa / Sell Kaspa button. A ChangeNOW order goes on to its deposit screen (the QR, the
//   address, the amount, the tag if needed, Send KAS from K when Kaspa goes in, the transaction ID),
//   checked every 10 s while it shows, then Purchase / Sale Complete. A kUSDT
//   order ends on Order Sent.
// - ChangeNOW: nothing is sent automatically. Whichever coin is given up, the person pays it into
//   the ChangeNOW deposit address themselves (a QR). Buying KAS pays out to the next never-used
//   LEGACY spending address by default, so exchange-received coins can't be chain-linked to
//   everyday spending.
// - kUSDT: Trestly's pinned code quotes (`prepare`, no key), the approval sheet shows the trade, and
//   only on Approve is the address's key handed to their `execute`. The approval is the
//   confirmation, as a kUSDT send's is: no password.
// Before the first step, both third parties' agreements (iOS SwapAgreementsView: ChangeNOW's and
// Trestly's, one box each, Continue once both are checked), per chatting address.
//
// The ChangeNOW API key never ships in the extension: every call goes to KaChat-Desktop's hosted
// relay (desktop.kachat.app/nc-proxy/), which adds the server's key to the four swap calls only
// (owner, 2026-10-23). Each call names this extension's ID (x-kachat-extension); the relay takes it
// only from an ID on its KAPAY_EXTENSION_IDS list (KaChat-Desktop Build 261). Until this ID is
// listed, or when the server has no key, Swap says "Swap is not available right now".

import { esc, toast, ICONS } from "./ui.js";
import { stepQuestionHtml, stepNoteHtml, choicePillsHtml, mountOwnAddressList, blockDagAnimation } from "./send-steps.js";
import { sompiFromUserText } from "./amounts.js";
import { groupAmountInputsIn } from "./grouped-amount.js";
import { kusdtCoinIconHtml } from "./kusdt-icons.js";
import { openPanel } from "./kachat-ui.js";
import { askInPanel } from "./action-panel.js";
import { ext } from "./browser.js";
import * as wallet from "./wallet.js";
import { IS_TESTNET } from "./net.js";
import * as vault from "./vault.js";
import { drawKaspaQr } from "../shared/engine/qr.js";
import {
  KAS, KUSDT_COIN, CURATED_COINS, USDC_POLYGON, GROUPED_TICKERS, PINNED_GROUP_TICKERS, SWAP_UNAVAILABLE_TITLE,
  sameCoin, isTrestlyCoin, coinByKey, cleanSwapAmount, createChangeNowClient, createSwapQuoter, rateLine,
  displayTicker, kusdtSwapHistoryEntry, changeNowFromAmountText, recordDepositSend, swapAmountText,
} from "../shared/ui/swap-quote.js";
import { readSwapHistory, updateSwapHistory, onSwapHistoryChange, noteChangeNowStatus, changeNowUnreachableText } from "./swap-history.js";
import {
  WALLET_SWAP_TEXT, WALLET_SWAP_STARTS, walletSwapChoices, sideCoinPick, sideCoinQuestion, deleteSwapsTitle, DELETE_SWAPS_MESSAGE,
} from "./swap-start.js";
import {
  SELL_FROM_TEXT, SWAP_GUARD_TEXT, changeNowKaspaAddressesAllowed, sellFromChoices, hasValidSellPick, defaultSellPick, sellOffersKusdt,
  saleRefundAddress, sellShortfallText, sellSendSource, lockedSourceMismatch, isOwnRegularAddress, needsMoreToBuyText,
  saleIsShort, saleMostText, saleMaxThatPaysFee, depositHeldText,
  NO_KUSDT_TEXT, lacksKusdtToPay, noKusdtNoteText, kusdtHoldingPick, BUY_KUSDT_HOW_TEXT, buyKusdtFirstStep,
} from "./swap-sell-from.js";
import { cardBuyOffered, openDebitCardBuy, startChoicesHtml } from "./buy-kaspa.js";
import { quantumTagHtml } from "./manage.js";
import "./swaps.css";
import { getEndpoint } from "../shared/engine/endpoints.js";
import {
  quoteKusdtSwap, kusdtSwapAmountIn, kusdtQuoteText, kusdtRateText, minimumOut, swapRecord as kusdtSwapRecord, TRADE_CODE,
  tradeUnits, kasAmountLabel,
} from "../shared/engine/kusdt-trade.js";
import { formatKusdt, typedKusdt, KUSDT_TOKEN } from "../shared/engine/kusdt.js";
import { approvalRows, approvalWarnings, approvalBlocked, APPROVE_ARM_MS, APPROVAL_TEXT } from "../shared/ui/swap-approval.js";
import { kusdt, kusdtListedIndices } from "./kusdt.js";
import { swapTrade, runKusdtSwap, kusdtFromChoices, noteKusdtSwap, noteMaybeSentSwap, noteSendingSwap, clearSendingSwap, trestlyTermsUrl, kusdtUnitsAt, kusdtHoldingsFresh } from "./swap-kusdt.js";
import { extraIdName, checkPayoutExtraId, withPayoutExtraId, payoutExtraIdKept, swapAnswerMatches, swapAnswerBelowQuote } from "./swap-extra-id.js";

const RELAY_ORIGIN = "https://desktop.kachat.app";
const RELAY_ROOT = `${RELAY_ORIGIN}/nc-proxy/`;
const RELAY_PERMISSION = { origins: [`${RELAY_ORIGIN}/*`] };
// Both agreements at once (K iOS 518fdc8c SwapAgreementsView), per chatting address. The one before
// K 5.4 (ChangeNOW's alone, "kachat-swap-disclaimer-agreed-v1") isn't read: the text changed.
const AGREEMENTS_KEY = "kachat-swap-agreements-v2";
// Each on its own since K iOS 5.6 (5d764661 SwapAgreementsView(providers:), owner 2026-12-15): only the service a
// swap uses is asked about. The key above, from before, means both were accepted.
const agreementKey = (provider) => `${AGREEMENTS_KEY}-${provider}`;

/** The two agreements (iOS SwapAgreementsView), each its own third party K doesn't run. */
const AGREEMENTS = Object.freeze({
  changenow: {
    title: "ChangeNOW",
    subtitle: "Coins on other networks",
    text: "Swaps between Kaspa and coins on other networks (Bitcoin, Ethereum, USDC, USDT and others) are made by ChangeNOW, a third-party exchange. K only asks ChangeNOW for a quote and a deposit address and shows the swap's status; ChangeNOW does the exchange and sends the coins. K isn't responsible for failed, delayed or lost swaps. If one doesn't go through, contact ChangeNOW's support.",
    termsTitle: "Read ChangeNOW's Terms of Use",
    checkbox: "I understand ChangeNOW is a third party, not K, and I agree to ChangeNOW's Terms of Use.",
  },
  trestly: {
    title: "Trestly",
    subtitle: "kUSDT on Kaspa",
    text: "Swaps between KAS and kUSDT go through Trestly's pool on Kaspa. Trestly is a third party: it issues kUSDT and runs the pool, not K. Trestly's own code prices each swap and builds its transaction; K shows it to you, signs it with your address's key only after you approve, and sends it. Prices move, and the pool can be paused or limit sells. K isn't responsible for the pool, the token or a swap's outcome.",
    termsTitle: "Read Trestly's Terms of Service",
    checkbox: "I understand Trestly is a third party, not K, and I agree to Trestly's Terms of Service.",
  },
});
/** What a KAS-for-kUSDT buy keeps back (K iOS 6b99c6dd SwapService.kasKeptForBuy), exactly as
 *  Trestly's pool works out its own max (`maxKasIn` in kusdt-wallet.js): the KAS locked in the new
 *  kUSDT coin (1.5 KAS) and FEE_KEEP (0.3 KAS) for the network fee. Less, and the pool refuses a
 *  Max buy. */
const FEE_KEPT_FOR_BUY = 30_000_000n;
const KAS_KEPT_FOR_BUY = KUSDT_TOKEN.kasPerCoinSompi + FEE_KEPT_FOR_BUY;
const MAX_KEEPS_NOTE = `Max keeps ${kasAmountLabel(KAS_KEPT_FOR_BUY)} back: ${kasAmountLabel(KUSDT_TOKEN.kasPerCoinSompi)} goes inside your new kUSDT coin, and up to ${kasAmountLabel(FEE_KEPT_FOR_BUY)} pays the network fee.`;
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
const LOCK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>';
const CARD = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3 10h18M7 15h4"/></svg>';

/** A kUSDT swap Trestly's site asked K for (K iOS TrestlyTrade.recordSwap): into `main`'s Buy/Sell
 *  History like one of K's own, once, its Kaspa txid its id. Used by the approval window
 *  (approve.js), which has no Buy/Sell screen open. */
export function recordSiteKusdtSwap(record, address, main) {
  if (!record?.txid || record.amountIn == null || record.amountOut == null || !main) return;
  const entry = kusdtSwapHistoryEntry({
    txid: record.txid, bought: record.bought, confirmed: record.confirmed,
    kasText: typedKas(BigInt(record.bought ? record.amountIn : record.amountOut)),
    kusdtText: typedKusdt(BigInt(record.bought ? record.amountOut : record.amountIn)),
    address,
  });
  if (!entry) return;
  updateSwapHistory(main, (list) => { if (list.some((x) => x.id === record.txid)) return false; list.unshift(entry); });
}

/// Deposit QRs already drawn, by their text (K 01f71184 swapQRCache, K-Desktop 14489c5): the
/// deposit page is drawn again with every 10 s status check, and each draw made the QR afresh, so it
/// blinked blank until the new one was ready. Made once, then copied in.
const swapQrCache = new Map();
/** "10 KAS → 0.26 kUSDT" for the Sending… screen (K iOS 9e6d97bf): what is paid, and what the
 *  quote says comes back when there is one. */
export function kusdtSendingSummary({ amountText = "", receiveAmountText = "", buying = true } = {}) {
  const paying = `${String(amountText).trim()} ${buying ? "KAS" : "kUSDT"}`;
  const getting = String(receiveAmountText || "").trim();
  return getting ? `${paying} → ${getting} ${buying ? "kUSDT" : "KAS"}` : paying;
}

/** Text the Sending… screen shows under its title (K iOS SwapSendingOverlay). */
export const KUSDT_SENDING_NOTE = "Trestly's pool is taking your trade. Keep K open; this takes a few seconds.";

/** The Sending… screen's markup: the BlockDAG, "Sending…", the summary, the note and a spinner. */
export function kusdtSendingHtml(summary) {
  return `<canvas class="swap-sending-dag" aria-hidden="true"></canvas>
    <div class="swap-sending-copy">
      <div class="swap-sending-title">Sending…</div>
      ${summary ? `<div class="swap-sending-summary">${esc(summary)}</div>` : ""}
      <p class="muted small">${esc(KUSDT_SENDING_NOTE)}</p>
      <span class="spinner"></span>
    </div>`;
}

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

/** Sell's and Buy kUSDT's address step (K 09c9e601 SwapSellFromStep): the saved list at once, the
 *  node's reused for 20 s (K-Desktop 6dfa609 L12). */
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
  if (isTrestlyCoin(coin)) return `<span class="swap-coin-icon swap-coin-kusdt">${kusdtCoinIconHtml(20)}</span>`;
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
/** How many decimals the field for `coin` takes: kUSDT 6, the rest 8. */
const decimalsFor = (coin) => (isTrestlyCoin(coin) ? 6 : 8);
const SWAP_FAILED = "Swap failed";
/** The steps that list your addresses: Sell's, Buy kUSDT's, and Swap's kUSDT address. (A sale in Swap
 *  > Other Cryptos picks its address on the order, K iOS bbb15042.) */
const SELL_FROM_STEPS = new Set(["sell", "buyKusdt", "swapKusdt"]);
/** Which of them is Sell's list (the Chatting Address and quantum ones too). */
const sellFromIsAnyCoin = (kind) => kind === "sell";
/** The order page (You Pay / You Get): the "form" step, or Other Cryptos' first screen. */
const isOrderStep = (step) => step?.kind === "form" || step?.kind === "swapOther";
/** Every coin Other Cryptos can put on a side (K everyCoin(includingKaspa: true); kUSDT is its own
 *  Swap): Kaspa, USD Coin's and Tether's networks, then the rest. */
const sideCoins = () => [KAS, ...PINNED_GROUP_TICKERS.flatMap((t) => CURATED_COINS.filter((c) => c.ticker === t)), ...CURATED_COINS.filter((c) => !GROUPED_TICKERS[c.ticker])];
/** The Swap that is open: a closed one lets the previewed payout go only while no other shows one. */
let openSwap = null;
/** Which service ran it (K b49a021d): kUSDT swaps go through Trestly's pool on Kaspa. */
const providerName = (swap) => (swap.provider === "trestly" ? "Trestly" : "ChangeNOW");
/** A swap that has ended one way or another: nothing more to ask ChangeNOW (K d88891ea). */
const SWAP_END_STATES = new Set(["finished", "failed", "refunded", "expired"]);
/** Whether the network accepted a transaction: true, false (the REST API doesn't know it) or null
 *  (no answer). A kUSDT swap's Refresh Status asks this, never ChangeNOW (K b49a021d, K-Desktop 1cbe77e). */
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

/** The Wallet's Swap (K 5d9bb760 SwapStartSheet): "What do you want to swap?", then the chosen swap in
 *  the same panel. `onClose()`: once the person closes it. */
export function showSwapStart({ onClose = null } = {}) {
  return showSwap({ start: "swap", onClose });
}

/** Opens Swap or Buy/Sell at `start` (K SwapView Start): "swap" (the Wallet's Swap, above), "swapKusdt"
 *  / "swapOther" (straight to either), "buy", "sell" (its address first, K 09c9e601),
 *  "buyKusdt" (Buy kUSDT's address step, paying with Kaspa), "buyKusdtHow" (the Buy sheet's Buy
 *  kUSDT: Kaspa or a debit card where the card is offered, else the address step, K 7dcef32f) or
 *  "history". `coin` "kusdt" (Send kUSDT's "Swap for kUSDT", `buying`: KAS under You Pay) is Buy
 *  kUSDT, its address first (K-Desktop 6dfa609 selectSwapCoin: the order has no Swap From row any
 *  more); another coin ("ticker:network") goes to buying Kaspa with it. `deposit`: a ChangeNOW
 *  order's id, opened on its deposit screen (back from Send KAS from K). `onClose()`: once the person
 *  closes it, not when a lock or an account switch takes it away. */
export async function showSwap({ start = "buy", coin = null, buying = false, deposit = null, onClose = null } = {}) {
  const accountId = (await vault.readAccounts()).activeAccountId;
  const main = (await wallet.cachedAddresses(accountId))?.main || "";
  const scoped = (key) => `${key}:${String(main).toLowerCase()}`;
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(scoped(key)) ?? "null") ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(scoped(key), JSON.stringify(value)); } catch { /* storage blocked */ } };

  const picked = coin === "kusdt" ? KUSDT_COIN : coinByKey(coin);
  const state = {
    availability: "checking", // checking | on | off | permission
    agreed: Object.fromEntries(["changenow", "trestly"].map((provider) => [provider, read(AGREEMENTS_KEY, false) === true || read(agreementKey(provider), false) === true])),
    checks: { changenow: false, trestly: false },
    // Where the screen is (K SwapView Start + its path): the start, then the steps after it,
    // { kind: "buyKusdtHow" | "buyKusdt" | "sellCoin" | "destination" | "form" | "deposit" | "complete" | "kusdtDone", id?, message? }.
    flowStart: ["swap", "swapKusdt", "swapOther", "buy", "sell", "buyKusdt", "buyKusdtHow", "history"].includes(start) ? start : "buy",
    flowPath: [],
    // the Wallet's Swap (K 5d9bb760 SwapMode): "kusdt" (Trestly, on one address), "other" (ChangeNOW, a
    // coin on either side), or null (the starts from before)
    mode: null,
    selecting: false,         // Buy/Sell History's Select
    selected: new Set(),
    coinQuery: "",            // the coin step's search
    coinExpanded: new Set(),  // the folded tickers opened there
    destination: "fresh",     // the "where" step: "fresh" | "chosen"
    kusdtDestinations: null,  // that step's kUSDT addresses, once read
    kasIsSendSide: buying === true,
    otherCoin: picked || USDC_POLYGON,
    amountText: "", receiveAmountText: "", editedSide: "send",
    payoutText: "",
    payoutExtraText: "",      // the payout's destination tag / memo, for a coin that has one
    payoutOverride: null,     // { index, address } picked instead of the next legacy slot (index null: the Chatting Address)
    nextPayout: null,         // { index, address }: checked on chain and held for this swap (wallet.js)
    payoutError: "",          // none could be checked: K's words, shown on the "where" step
    estimate: { status: "idle" },
    create: { status: "idle", result: null, message: "" }, // idle | creating | success | failed (message: why)
    kusdtFrom: null,          // { label, address, spendingIndex }: the Chatting Address unless picked
    // kusdtFrom was tapped on an address step, not set as its default (K pickedByPerson, K-Desktop
    // caf31b5 #1): only then does Buy kUSDT keep the Chatting Address over another that can pay
    kusdtFromPickedByPerson: false,
    // Sell's and Buy kUSDT's address step: { chatting, entries, spent, live, at, loading }
    sellFrom: null,
    kusdtQuote: null,         // { quote, amountIn, buying, address }: what the order approves
    kusdtFromKas: null,       // { address, sompi }: the picked address's KAS (K iOS 6b99c6dd; a ChangeNOW sale's too)
    // Swap > Other Cryptos selling Kaspa (K iOS bbb15042, K-Desktop 909f153): From is picked on the
    // order, one of K's addresses (kusdtFrom) or another wallet - nothing to start with
    saleFromAnotherWallet: false,
    saleMax: null,            // { address, sompi }: what one transaction can send from there after its fee
    history: readSwapHistory(main),
  };
  // the Buy sheet's Buy kUSDT: the choice where the card is offered, else the address step (K 7dcef32f)
  if (state.flowStart === "buyKusdtHow") state.flowStart = buyKusdtFirstStep(cardBuyOffered());
  if (picked && isTrestlyCoin(picked)) {
    // Buy kUSDT, its address first (K-Desktop 6dfa609 selectSwapCoin); `buying` is that side
    state.flowStart = "buyKusdt";
  } else if (picked) {
    state.flowStart = "buy";
    state.flowPath = [{ kind: "destination" }];
  }
  // Buy kUSDT: the pair set up on its address step (K preparePair onAppear)
  if (state.flowStart === "buyKusdt" || state.flowStart === "buyKusdtHow") { state.kasIsSendSide = true; state.otherCoin = KUSDT_COIN; }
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
  /** A kUSDT swap goes into Buy/Sell History with the ChangeNOW ones (K b49a021d recordKusdtSwap):
   *  its Kaspa txid is its id, the address it traded from, Finished or Sending. */
  const recordKusdtSwap = (record, address) => {
    if (!record?.txid || record.amountIn == null || record.amountOut == null) return;
    const entry = kusdtSwapHistoryEntry({
      txid: record.txid, bought: record.bought, confirmed: record.confirmed,
      kasText: typedKas(BigInt(record.bought ? record.amountIn : record.amountOut)),
      kusdtText: typedKusdt(BigInt(record.bought ? record.amountOut : record.amountIn)),
      address,
    });
    if (!entry) return;
    changeHistory((list) => { if (list.some((s) => s.id === record.txid)) return false; list.unshift(entry); });
  };
  const fromCoin = () => (state.kasIsSendSide ? KAS : state.otherCoin);
  const toCoin = () => (state.kasIsSendSide ? state.otherCoin : KAS);
  const payoutAddress = () => state.payoutOverride?.address || state.nextPayout?.address || "";
  const isKusdt = () => isTrestlyCoin(state.otherCoin);
  /** Swap > Other Cryptos selling Kaspa: its From is asked on the order (K iOS bbb15042). */
  const asksSaleSource = () => state.mode === "other" && state.kasIsSendSide && !isKusdt();
  const hasSaleSource = () => state.saleFromAnotherWallet || Boolean(state.kusdtFrom);
  /** The kUSDT swap's address (iOS TrestlyTarget): the Chatting Address unless another was picked. A
   *  sale in Swap > Other Cryptos has none until its From is picked. */
  const kusdtTarget = () => state.kusdtFrom || (asksSaleSource() ? null : main ? { label: "Chatting Address", address: main, spendingIndex: null } : null);
  /** The picked address, the Chatting Address too once picked (K efebfbf2); none picked falls back
   *  to it in kusdtTarget() (K-Desktop 6dfa609 setKusdtFrom). */
  const setKusdtFrom = (target) => {
    state.kusdtFrom = !target ? null : { label: target.label, address: target.address, spendingIndex: target.spendingIndex ?? null };
    if (!target) state.kusdtFromPickedByPerson = false;
    state.kusdtQuote = null;
  };
  /** kUSDT's balances for the signed-in account: { known } once looked up (K holdingsKnown),
   *  { failed } when the last lookup failed (K lastError). */
  const kusdtHoldingsState = () => {
    try { const w = kusdt(); return { known: Boolean(w.lastRefreshed), failed: Boolean(w.error) }; } catch { return { known: false, failed: false }; }
  };
  /** Buying Kaspa with kUSDT from an address holding none, once that's known (K 4ada9c85). */
  const lacksKusdtNow = () => {
    if (!isKusdt() || state.kasIsSendSide) return false;
    let units = 0n;
    try { units = kusdtUnitsAt(kusdtTarget()?.address); } catch { units = 0n; }
    return lacksKusdtToPay({ kusdt: true, kasIsSendSide: state.kasIsSendSide, holdingsKnown: kusdtHoldingsState().known, units });
  };
  /** The Fresh Address preview (K refreshToAddress): checked on chain and held while Buy/Sell shows
   *  it (wallet.js nextSwapPayoutAddress); none could be checked: K's words instead, and no swap
   *  pays an address that wasn't shown. */
  const loadNextPayout = async () => {
    try {
      state.nextPayout = await wallet.nextSwapPayoutAddress({ skip: kusdtListedIndices() });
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
  /** Swap is closed. What was still under way then (a ChangeNOW exchange being made, a kUSDT trade)
   *  only files what came of it - Buy/Sell History, the bell; it never touches the Swap opened since,
   *  which has its own state (K 46bde0ad changeNowSession, 5d9bb760 kusdtSession). */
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
    state.kusdtQuote = null;
    if (isKusdt()) { rescheduleKusdt(token); return; }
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
  // --- Available and Max on a kUSDT swap (K iOS 6b99c6dd): a kUSDT swap spends what K holds ---
  /** The Swap From address's kUSDT, in units. */
  const kusdtFromUnits = () => kusdtUnitsAt(kusdtTarget()?.address);
  /** The Swap From address's KAS, or null until read. */
  const kusdtFromKasSompi = () => (state.kusdtFromKas && state.kusdtFromKas.address === kusdtTarget()?.address ? state.kusdtFromKas.sompi : null);
  /** The most "You Send" can be: the address's kUSDT on a sell, its KAS less what a buy keeps back.
   *  null when it isn't known (or this isn't a kUSDT swap). */
  const kusdtMaxSend = () => {
    if (!isKusdt()) return null;
    if (!state.kasIsSendSide) return kusdtFromUnits();
    const kas = kusdtFromKasSompi();
    if (kas == null) return null;
    return kas > KAS_KEPT_FOR_BUY ? kas - KAS_KEPT_FOR_BUY : 0n;
  };
  /** A sale's Max: what its From address can send in one transaction after the fee, or null until read. */
  const saleMaxSompi = () => (state.saleMax && state.saleMax.address === kusdtTarget()?.address ? state.saleMax.sompi : null);
  /** More typed than the sale's From address can send (K bbb15042 saleIsShort). */
  const saleShortNow = () => {
    if (!asksSaleSource() || state.saleFromAnotherWallet || !state.kusdtFrom) return false;
    return saleIsShort({ typedSompi: sompiFromUserText(cleanSwapAmount(state.amountText)), maxSompi: saleMaxSompi(), heldSompi: kusdtFromKasSompi() });
  };
  /** "Available" beside You Send: KAS on a buy, kUSDT on a sell; a sale's From address's KAS. */
  const kusdtAvailableText = () => {
    if (asksSaleSource()) { const kas = state.kusdtFrom ? kusdtFromKasSompi() : null; return kas == null ? null : kasAmountLabel(kas); }
    if (!isKusdt()) return null;
    if (state.kasIsSendSide) { const kas = kusdtFromKasSompi(); return kas == null ? null : kasAmountLabel(kas); }
    return formatKusdt(kusdtFromUnits());
  };
  /** Reads the picked address's KAS: what it can spend now (K-Desktop d115548: covenant-bound,
   *  held and just-spent coins can't go; kUSDT coins live at the token's own script address). A
   *  Kaspa sale through ChangeNOW too, its KAS only: what the address holds is checked against the
   *  sale (K-Desktop 6dfa609 L5). */
  const refreshKusdtBalances = async () => {
    const address = isKusdt() || state.kasIsSendSide ? kusdtTarget()?.address : null;
    if (!address) return;
    // the kUSDT side: what Manage kUSDT knows, looked up again when it's old
    if (isKusdt()) kusdtHoldingsFresh().then(() => paintForm()).catch(() => {});
    let sompi = null;
    try { sompi = await wallet.spendableSompiAt(address); } catch { sompi = null; }
    if (sompi == null || kusdtTarget()?.address !== address) return;
    state.kusdtFromKas = { address, sompi };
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
    if (kusdtTarget()?.address !== address) return;
    state.saleMax = { address, sompi: max };
    paintForm();
  };
  /** A sale's From, picked on the order: one of K's addresses, or `target` null for another wallet. */
  const setSaleSource = (target) => {
    clearSwapFailure();
    state.saleFromAnotherWallet = !target;
    setKusdtFrom(target);
    if (target) state.kusdtFromPickedByPerson = true;
    refreshKusdtBalances();
    paintForm();
  };
  /** Max: "You Send" becomes all that can go. */
  const setMaxAmount = () => {
    // or a sale's: what its From address can send after the network fee (K bbb15042)
    const max = isKusdt() ? kusdtMaxSend() : asksSaleSource() ? saleMaxSompi() : null;
    if (max == null || max <= 0n) return;
    state.amountText = state.kasIsSendSide ? typedKas(max) : typedKusdt(max);
    state.editedSide = "send";
    reschedule();
  };

  /** kUSDT (iOS rescheduleKusdtEstimate): Trestly's `prepare` for what was typed (nothing signed, no
   *  key), with no minimum, so the pool's own quote lands in "You Get". A paused pool or its circuit
   *  breaker says so instead. */
  const rescheduleKusdt = (token) => {
    // an amount typed for KAS (8 decimals) that is now kUSDT is cut to its 6 rather than left with no
    // quote (K 5d9bb760 SwapService.capped, audit 2026-12-01 L8)
    state.amountText = cleanSwapAmount(state.amountText, decimalsFor(fromCoin()));
    const buying = state.kasIsSendSide;
    const amountIn = kusdtSwapAmountIn(state.amountText, { buying });
    const target = kusdtTarget();
    state.receiveAmountText = "";
    if (amountIn == null || !target) { state.estimate = { status: "idle" }; paintForm(); return; }
    paintForm();
    estimateTimer = setTimeout(async () => {
      if (token !== estimateToken) return;
      state.estimate = { status: "loading" };
      paintForm();
      try {
        const quote = await quoteKusdtSwap(swapTrade(), { buying, amountIn, target });
        if (token !== estimateToken) return;
        state.kusdtQuote = { quote, amountIn, buying, address: target.address };
        state.receiveAmountText = kusdtQuoteText(quote, { buying });
        state.estimate = { status: "success", rateText: kusdtRateText({ buying, amountIn, quote, kusdtLabel: KUSDT_COIN.displayName }) };
      } catch (error) {
        if (token !== estimateToken) return;
        state.estimate = { status: "failed", message: String(error?.message || "Unavailable") };
      }
      paintForm();
    }, 500);
  };
  /** The other coin (iOS SwapService.otherCoin's didSet): a created exchange and a typed tag go, and
   *  Trestly's pool quotes from what you send, so a typed "You Get" moves to "You Send"; a figure
   *  typed in one coin's units isn't the other's. */
  const setOtherCoin = (picked) => {
    if (!picked) return;
    const was = isKusdt();
    if (!sameCoin(picked, state.otherCoin)) {
      clearCreated();
      state.payoutExtraText = "";
      // an address typed for another network isn't one for this coin (K 46bde0ad, audit 2026-12-01-2
      // L5: an Ethereum address stayed for USDT on BNB Smart Chain)
      if (picked.network !== state.otherCoin.network) state.payoutText = "";
    }
    state.otherCoin = picked;
    if (isKusdt() !== was) { state.amountText = ""; state.receiveAmountText = ""; state.editedSide = "send"; }
    else if (isKusdt() && state.editedSide === "get") { state.amountText = ""; state.editedSide = "send"; }
    clearQuoted();
    reschedule();
    refreshKusdtBalances();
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
    // kUSDT quotes from what is sent, in that coin's units: the figure typed for the other coin goes
    if (isKusdt()) { state.amountText = ""; state.receiveAmountText = ""; state.editedSide = "send"; }
    state.kusdtQuote = null;
    reschedule();
    refreshKusdtBalances();
  };

  // --- create / status (iOS executeSwap, refreshSwapStatusAsync) ---
  const execute = async () => {
    if (creating()) return;
    if (isKusdt()) { executeKusdt(); return; }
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
    const soldFrom = from.ticker === "kas" && !(asksSaleSource() && state.saleFromAnotherWallet) ? kusdtTarget() : null;
    if (asksSaleSource() && (!hasSaleSource() || saleShortNow())) return;
    // what the From address can send (what it holds while that isn't known), to check ChangeNOW's
    // figure against (audit 2026-12-05 S1)
    const soldFromMax = soldFrom && asksSaleSource() ? saleMaxSompi() ?? kusdtFromKasSompi() : null;
    const payoutText = state.payoutText.trim();
    if (to.ticker !== "kas" && !payoutText) { failSwap(`Enter an address to receive the ${to.displayName}`); return; }
    const payoutExtra = checkPayoutExtraId(to, state.payoutExtraText);
    if (payoutExtra.error) { failSwap(payoutExtra.error); return; }
    // ChangeNOW is mainnet only: said before a payout address is set up for it (audit 2026-12-13 W2:
    // on testnet every try used up a fresh address)
    if (IS_TESTNET) { failSwap(SWAP_GUARD_TEXT.mainnetOnly); return; }
    state.create = { status: "creating", result: null, message: "" };
    paintStep();
    // a fresh payout address reserved for this exchange: one that's never made gives it back to the
    // screen, which works out the next one - not "changed in another K window" on the next try (W2)
    let reservedPayout = false;
    let made = false;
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
            const reserved = await wallet.reserveSwapPayoutAddress(state.nextPayout, { skip: kusdtListedIndices() });
            if (!reserved?.address || reserved.address.toLowerCase() !== previewed.toLowerCase()) throw new Error(SWAP_GUARD_TEXT.payoutUnset);
            reservedPayout = true;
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
      // mainnet only, every Kaspa address it gets a kaspa: one; no exchange is made (K iOS 1c54aa68)
      if (!changeNowKaspaAddressesAllowed({ mainnet: !IS_TESTNET, payout: address, payoutIsKaspa: to.ticker === "kas", refund: refundAddress, refundIsKaspa: from.ticker === "kas" })) {
        failSwap(SWAP_GUARD_TEXT.mainnetOnly);
        return;
      }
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
        status: response.status || "new", createdAt: Date.now(),
        // the address a sale was picked on: Send KAS from K sends from it, locked (K 09c9e601
        // sellSourceBySwapId). Kept on the order: Buy/Sell closes under Send Kaspa and opens again after.
        ...(soldFrom?.address ? { soldFrom: { label: soldFrom.label, address: soldFrom.address, spendingIndex: soldFrom.spendingIndex ?? null } } : {}),
      };
      // into the history of the account it was made for, closed or not: its deposit can be paid there
      changeHistory((list) => { if (list.some((x) => x.id === order.id)) return false; list.unshift(order); });
      made = true;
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
    } finally {
      if (reservedPayout && !made && !gone() && !state.payoutOverride) {
        state.nextPayout = null;
        loadNextPayout().then(() => { if (!gone()) paintStep(); }).catch(() => {});
      }
    }
  };
  /** ChangeNOW's refusal of too small an amount, as a sentence with its minimum (K iOS bbb15042:
   *  "Send at least 8.59 KAS."), or null. */
  const leastAmountText = (error, coin) => {
    const least = Number(error?.leastAmount);
    if (!(least > 0)) return null;
    return `Send at least ${least.toLocaleString("en-US", { maximumFractionDigits: 8 })} ${coin?.ticker === "kas" ? "KAS" : coin?.displayName || ""}.`.replace(" .", ".");
  };
  /** kUSDT (iOS SwapService.executeKusdtSwap): Trestly's code prepares the swap with a minimum 1%
   *  under the quote, the approval sheet shows it, and only on Approve is it signed with the
   *  address's key and sent. */
  const executeKusdt = async () => {
    const buying = state.kasIsSendSide;
    const amountIn = kusdtSwapAmountIn(state.amountText, { buying });
    const target = kusdtTarget();
    const q = state.kusdtQuote;
    if (amountIn == null || !target || !q || q.amountIn !== amountIn || q.buying !== buying || q.address !== target.address) return;
    const owner = main;
    state.create = { status: "creating", result: null, message: "" };
    paintForm();
    // what the Sending… screen says is traded, taken now (K iOS 9e6d97bf kusdtExecutingSummary)
    const sendingSummary = kusdtSendingSummary({ amountText: state.amountText, receiveAmountText: state.receiveAmountText, buying });
    // the bell's Swap Sending line, written once it's approved and cleared by the answer (W1)
    let sendingLine = null;
    try {
      const done = await runKusdtSwap({
        params: { side: buying ? "buy" : "sell", amountIn: String(amountIn), minOut: String(minimumOut(q.quote)) },
        target,
        // Approved: "Sending…" covers Swap until the pool answers (K iOS 9e6d97bf, owner
        // 2026-11-30: a few seconds of nothing read as a dead tap); off for a requote's approval.
        askApproval: async (request) => {
          hideKusdtSending();
          const approved = await askApproval(request);
          if (approved === true) {
            showKusdtSending(sendingSummary);
            sendingLine ??= noteSendingSwap({ owner, summary: sendingSummary });
          }
          return approved;
        },
        isClosed: () => !handle?.isOpen(),
      });
      const record = kusdtSwapRecord(done);
      clearSendingSwap(owner, sendingLine);
      noteKusdtSwap({ record, target, owner });
      // and in Buy/Sell History, with the ChangeNOW orders (K b49a021d)
      try { recordKusdtSwap(record, target.address); } catch { /* the history's own problem */ }
      // The address's KAS and kUSDT moved: read again after each of the wallet's lookups, which
      // follow the trade until its coins show (K 961fc05a TokenWallet.followTrade, K-Desktop
      // 9c30208); a trade with no txid gets one look.
      const txid = typeof done?.result?.txid === "string" ? done.result.txid : null;
      if (txid) kusdt().followTrade(txid, { onLook: () => { if (handle?.isOpen()) refreshKusdtBalances(); } });
      else setTimeout(() => { if (handle?.isOpen()) refreshKusdtBalances(); }, 4500);
      // closed meanwhile: the trade is filed (history, bell), and nothing more is shown
      if (gone()) return;
      state.amountText = ""; state.receiveAmountText = ""; state.kusdtQuote = null;
      state.estimate = { status: "idle" };
      state.create = { status: "idle", result: null, message: "" };
      // its own screen (K SwapSentScreen), from the order page
      if (currentStep().kind === "form") { state.flowPath.push({ kind: "kusdtDone", message: record?.text || "Swap sent" }); paint(); return; }
      toast(record?.text || "Swap sent");
    } catch (error) {
      clearSendingSwap(owner, sendingLine);
      // A trade that may have gone out goes in the bell, whether or not Swap is still open (K 46bde0ad
      // TrestlyTrade.recordMaybeSent, audits 2026-12-01-2 M3 and 2026-12-01-3 W4)
      if (error?.maybeSent === true) {
        try { noteMaybeSentSwap({ owner, summary: sendingSummary, message: String(error?.message || "") }); } catch { /* the bell's own problem */ }
      }
      if (error?.code === TRADE_CODE.rejected) state.create = { status: "idle", result: null, message: "" };
      // said in red on the order, over its Swap (K 46bde0ad SwapFailureNote)
      else state.create = { status: "failed", result: null, message: String(error?.message || SWAP_FAILED) };
    } finally {
      // Order Sent (pushed above) or the order again with the error shows from under it
      hideKusdtSending();
    }
    paintForm();
  };

  // --- Sending… (K iOS 9e6d97bf SwapSendingOverlay) ---
  // An approved kUSDT trade on its way to Trestly's pool: Send's BlockDAG and "Sending…" over the
  // whole panel, its bar too, so nothing under it can be clicked twice. The DAG runs only while it
  // shows.
  let sending = null; // { el, dag }
  function showKusdtSending(summary) {
    hideKusdtSending();
    if (!handle?.isOpen()) return;
    const el = document.createElement("div");
    el.className = "swap-sending";
    el.setAttribute("role", "alertdialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Sending");
    el.innerHTML = kusdtSendingHtml(summary);
    handle.panel.appendChild(el);
    const dag = blockDagAnimation(el.querySelector("canvas"));
    dag.setHighlight(true);
    dag.start();
    sending = { el, dag };
  }
  function hideKusdtSending() {
    if (!sending) return;
    sending.dag.stop();
    sending.el.remove();
    sending = null;
  }

  // --- The approval (K iOS TrestlyApprovalSheet, `native`) ---
  let approval = null; // { resolve, timer, sheet }
  /** Answers the open approval once; later calls do nothing. */
  const answerApproval = (approved) => {
    const open = approval;
    if (!open) return;
    approval = null;
    clearTimeout(open.timer);
    if (open.sheet.isOpen()) open.sheet.close();
    open.resolve(approved === true);
  };
  /** Shows the approval and waits for Approve (true) or Decline; closing the sheet declines. Approve
   *  wakes a moment after the sheet appears, so a click meant for the screen behind can't land on
   *  it, and never for a trade the pool would refuse (`blocked`). */
  const askApproval = (request) => {
    answerApproval(false);
    // a trade whose Swap closed is declined at once, never shown (K 5d9bb760 askKusdt, audit 2026-12-01 M4)
    if (gone()) return Promise.resolve(false);
    return new Promise((resolve) => {
      const p = request?.prepared || {};
      const line = ({ label, value, bold }) => `<div class="sk-from-row"><span class="muted small">${esc(label)}</span><span class="small ${bold ? "strong" : ""}">${esc(value)}</span></div>`;
      const feeUnits = tradeUnits(p.feeAbout);
      const fee = feeUnits == null ? "--" : kasAmountLabel(feeUnits);
      const sheet = openPanel({
        title: "Approve", leading: "Decline", full: true, stack: true,
        onClose: () => answerApproval(false),
        body: `<div class="swap-approval">
          <div class="swap-approval-head">${kusdtCoinIconHtml(36)}<span class="tx-meta"><span class="muted tiny">Through Trestly's pool</span><span class="strong">${p.side === "buy" ? "Buy kUSDT" : "Sell kUSDT"}</span></span></div>
          ${request?.seen ? `<p class="small kl-orange">${esc(APPROVAL_TEXT.requote)}</p>` : ""}
          <div class="sk-card swap-approval-card">
            ${approvalRows(request).map(line).join("")}
            <hr />
            ${line({ label: "From", value: request?.from || "" })}
            ${line({ label: "Network Fee", value: `about ${fee}` })}
          </div>
          ${approvalWarnings(p).map((w) => `<p class="small kl-orange">${esc(w)}</p>`).join("")}
          <p class="muted tiny">${esc(APPROVAL_TEXT.note)}</p>
          <p class="muted tiny">${esc(APPROVAL_TEXT.nodes)}</p>
          <button class="big" data-swap-approve disabled>Approve</button>
        </div>`,
      });
      const open = { resolve, timer: null, sheet };
      approval = open;
      const button = sheet.panel.querySelector("[data-swap-approve]");
      button.onclick = () => { if (!button.disabled && approval === open && !approvalBlocked(p)) answerApproval(true); };
      open.timer = setTimeout(() => { if (approval === open && !approvalBlocked(p)) button.disabled = false; }, APPROVE_ARM_MS);
    });
  };

  const refreshStatus = async (id) => {
    // a kUSDT swap asks the network whether its transaction was accepted (K b49a021d)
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
  /** A card that isn't `editable` shows the quote (kUSDT's You Get: the pool quotes from what you
   *  send). The coin was picked on its own step (K 824a30bb), except on Swap > Other Cryptos, whose
   *  coin is picked on either side here (`side` "pay" | "get", K 5d9bb760 onCoinTap). */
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
    const f = state.kusdtFrom;
    const value = state.saleFromAnotherWallet ? `<span class="strong small">${esc(SELL_FROM_TEXT.anotherWallet)}</span>`
      : f ? `<span class="strong small ellipsis">${esc(f.label)}</span><span class="mono tiny muted">${esc(shortMiddle(f.address))}</span>`
        : `<span class="strong small accent">${esc(SELL_FROM_TEXT.choose)}</span>`;
    return `<button type="button" class="swap-sale-from" data-swap-sale-from${busy ? " disabled" : ""}><span class="muted small">${esc(SELL_FROM_TEXT.from)}</span><span class="swap-sale-from-value">${value}</span>${CHEVRON_DOWN}</button>`;
  };
  /** What From means for this sale: the address can't send it, or where a refund goes when the Kaspa
   *  comes from outside K. */
  const saleSourceNoteHtml = () => {
    if (saleShortNow()) return `<p class="swap-max-note swap-shortfall">${esc(saleMostText(state.kusdtFrom.label, saleMaxSompi() ?? kusdtFromKasSompi() ?? 0n))}</p>`;
    return state.saleFromAnotherWallet ? `<p class="muted tiny swap-max-note">${esc(SELL_FROM_TEXT.anotherWalletNote)}</p>` : "";
  };
  const rateText = () => (state.estimate.status === "success"
    ? state.estimate.rateText || rateLine({ fromAmount: state.estimate.fromAmount, toAmount: state.estimate.toAmount, fromLabel: state.kasIsSendSide ? "KAS" : state.otherCoin.displayName, toLabel: state.kasIsSendSide ? state.otherCoin.displayName : "KAS" })
    : state.estimate.status === "failed" ? (state.estimate.message || "Unavailable") : "N/A");
  /** A deposit's tag / memo, where it can't be missed: without it the deposit can't be credited. */
  const payinExtraHtml = (name, value) => (value ? `
      <span class="strong small kl-orange">${ICONS.warning} Include this ${esc(name)}</span>
      <button class="mono small strong swap-mono" data-swap-copy-extra="${esc(value)}" data-swap-extra-name="${esc(name)}">${esc(value)}</button>
      <span class="muted tiny">ChangeNOW's deposit address is shared. Send without this ${esc(name)} and the deposit can't be credited to your swap.</span>` : "");
  /** The order (K 824a30bb): You Pay / You Get, the payout when selling, the rate, then Buy Kaspa /
   *  Sell Kaspa. The address a sale (or a kUSDT purchase) goes from was picked first (K 09c9e601):
   *  no Swap From row. A red note where the picked address can't cover it (K-Desktop 6dfa609 L5), or
   *  buying Kaspa with kUSDT and none held: Buy Kaspa off, Buy kUSDT offered (K 4ada9c85). */
  const formHtml = () => {
    const busy = creating();
    const loading = state.estimate.status === "loading";
    const kusdt = isKusdt();
    const other = state.mode === "other";
    const lacksKusdt = lacksKusdtNow();
    // a sale for another coin needs where that coin goes before anything moves on (K 46bde0ad
    // hasPayoutAddress, audit 2026-12-01-2 M1)
    const hasPayout = kusdt || toCoin().ticker === "kas" || Boolean(state.payoutText.trim());
    const asksFrom = asksSaleSource();
    const canSwap = state.estimate.status === "success" && !busy && (!kusdt || state.kusdtQuote != null) && !lacksKusdt && hasPayout
      && (!asksFrom || (hasSaleSource() && !saleShortNow()));
    const target = kusdt || state.kasIsSendSide ? kusdtTarget() : null;
    // (Other Cryptos' sale says it under its own From row)
    const shortfall = state.kasIsSendSide && !other ? sellShortfallText({
      kusdt, kasSends: true, kasSompi: kusdtFromKasSompi(),
      typedSompi: sompiFromUserText(cleanSwapAmount(state.amountText)), label: target?.label, kept: KAS_KEPT_FOR_BUY,
    }) : null;
    const note = asksFrom ? saleSourceNoteHtml() : shortfall ? `<p class="swap-max-note swap-shortfall">${esc(shortfall)}</p>`
      : lacksKusdt ? `<div class="swap-no-kusdt" role="note">
          <p class="swap-max-note swap-shortfall">${esc(noKusdtNoteText({ failed: kusdtHoldingsState().failed }))}</p>
          <button class="big" data-swap-buy-kusdt-first>${esc(NO_KUSDT_TEXT.buyKusdt)}</button>
        </div>`
        : kusdt && state.kasIsSendSide ? `<p class="muted tiny swap-max-note">${esc(MAX_KEEPS_NOTE)}</p>` : "";
    return `
      ${amountCard({ label: "You Pay", coin: fromCoin(), value: state.amountText, field: "send", quoting: state.editedSide === "get" && loading, available: kusdtAvailableText(), max: asksFrom ? !busy && (saleMaxSompi() ?? 0n) > 0n : (kusdtMaxSend() ?? 0n) > 0n, side: other ? "pay" : null, extra: asksFrom ? saleSourceRowHtml(busy) : "", locked: asksFrom && busy })}
      ${note}
      ${state.mode ? `<div class="swap-flip-row${note ? " after-note" : ""}"><button type="button" class="swap-flip" data-swap-flip aria-label="Swap Direction" title="Swap Direction" ${busy ? "disabled" : ""}>${FLIP}</button></div>` : ""}
      ${amountCard({ label: "You Get", coin: toCoin(), value: state.receiveAmountText, field: "get", quoting: state.editedSide === "send" && loading, editable: !kusdt, side: other ? "get" : null, locked: asksFrom && busy })}
      ${kusdt ? `
        <div class="sk-card"><div class="sk-from-row"><span class="muted tiny">Rate</span><span class="small ${state.estimate.status === "failed" ? "error-text" : ""}">${esc(rateText())}</span></div></div>` : changeNowFormHtml()}
      <div class="swap-foot">
        ${failureNoteHtml()}
        <button class="big swap-go" data-swap-create ${canSwap ? "" : "disabled"}>${busy ? '<span class="spinner small-spin"></span>' : state.mode ? esc(WALLET_SWAP_TEXT.title) : state.kasIsSendSide ? "Sell Kaspa" : "Buy Kaspa"}</button>
      </div>
      ${kusdt
        ? `<a class="muted tiny center-text swap-powered" href="${esc(trestlyTermsUrl())}" target="_blank" rel="noopener noreferrer">Powered by Trestly</a>`
        : '<a class="muted tiny center-text swap-powered" href="https://changenow.io/terms-of-use/changenow-terms" target="_blank" rel="noopener noreferrer">Powered by ChangeNOW</a>'}`;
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
      case "swap": case "swapKusdt": case "swapOther": return WALLET_SWAP_TEXT.title;
      case "destination": return state.mode === "other" ? WALLET_SWAP_TEXT.title : "Buy Kaspa";
      case "buy": return "Buy Kaspa";
      case "sell": case "sellCoin": return SELL_FROM_TEXT.sellTitle;
      case "buyKusdt": return SELL_FROM_TEXT.buyKusdtTitle;
      case "buyKusdtHow": return BUY_KUSDT_HOW_TEXT.title;
      case "history": return "Buy/Sell History";
      case "form": return state.mode ? WALLET_SWAP_TEXT.title : state.kasIsSendSide ? `Sell Kaspa for ${state.otherCoin.displayName}` : `Buy Kaspa with ${state.otherCoin.displayName}`;
      case "deposit": return "Send Payment";
      case "complete": return state.history.find((x) => x.id === step.id)?.toTicker === "kas" ? "Purchase Complete" : "Sale Complete";
      case "kusdtDone": return "Order Sent";
      default: return "Buy/Sell";
    }
  };
  /** A deposit, a completion and Order Sent are finished: no Back, only Done. */
  const finishedStep = (step) => step.kind === "deposit" || step.kind === "complete" || step.kind === "kusdtDone";

  /** What to pay with (Buy) or what to get (Sell), K SwapCoinChoiceList: kUSDT, then USD Coin and
   *  Tether folded by network, then the rest; search, since the list is long. */
  const coinChoiceRows = () => {
    const every = [...(coinChoiceOffersKusdt() ? [KUSDT_COIN] : []), ...PINNED_GROUP_TICKERS.flatMap((t) => CURATED_COINS.filter((c) => c.ticker === t)),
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
      if (GROUPED_TICKERS[c.ticker] && siblings.length > 1 && !isTrestlyCoin(c)) {
        if (seen.has(c.ticker)) continue;
        seen.add(c.ticker);
        rows.push({ kind: "group", ticker: c.ticker, count: siblings.length, coin: c });
        if (expanded.has(c.ticker)) for (const x of siblings) rows.push({ kind: "network", coin: x });
      } else rows.push({ kind: "coin", coin: c });
    }
    return rows;
  };
  const coinSymbol = (c) => (isTrestlyCoin(c) ? "kUSDT" : c.ticker.toUpperCase());
  const coinChoiceListHtml = (rows = coinChoiceRows(), expanded = state.coinExpanded) => rows.map((row) => {
    if (row.kind === "group") {
      const open = expanded.has(row.ticker);
      return `<button type="button" class="glass swap-choice-row" data-swap-choice-group="${esc(row.ticker)}" aria-expanded="${open}">
          ${coinIcon(row.coin)}<span class="tx-meta swap-choice-copy"><span class="strong small">${esc(GROUPED_TICKERS[row.ticker])}</span><span class="muted tiny">${esc(`${row.ticker.toUpperCase()} on ${row.count} networks`)}</span></span>
          <span class="muted swap-choice-chevron${open ? " open" : ""}">${CHEVRON_DOWN}</span>
        </button>`;
    }
    const c = row.coin;
    return `<button type="button" class="glass swap-choice-row${row.kind === "network" ? " indented" : ""}" data-swap-choice="${esc(isTrestlyCoin(c) ? "kusdt" : `${c.ticker}:${c.network}`)}">
        ${coinIcon(c)}<span class="tx-meta swap-choice-copy"><span class="strong small">${esc(c.displayName)}</span><span class="muted tiny">${esc(coinSymbol(c))}</span></span>
        <span class="muted">${ICONS.chevron}</span>
      </button>`;
  }).join("");
  /** Sell's coin list offers kUSDT from a regular address, the Chatting Address too (K efebfbf2),
   *  never a quantum one (kUSDT can't be held there). */
  function coinChoiceOffersKusdt() {
    return currentStep().kind !== "sellCoin" || sellOffersKusdt(kusdtTarget());
  }
  const coinChoiceHtml = (question, footnote = "") => `
    <div class="swap-step">
      ${stepQuestionHtml(question)}
      ${footnote ? `<p class="ss-note swap-choice-footnote">${esc(footnote)}</p>` : ""}
      <label class="ab-search"><span class="muted">${ICONS.search}</span><input data-swap-choice-search placeholder="Search coins" value="${esc(state.coinQuery)}" autocomplete="off" /></label>
      <div class="swap-choice-list" data-swap-choice-list>${coinChoiceListHtml()}</div>
    </div>`;

  /** Buying: "Where should your Kaspa land?" (K SwapDestinationStep). Through ChangeNOW: a fresh
   *  address (the default: the purchase stays apart from your username and chats) or one of yours,
   *  the Chatting Address too. With kUSDT: the Chatting Address or an address holding kUSDT, which
   *  pays and receives the Kaspa. */
  const destinationHtml = () => {
    if (isKusdt()) {
      const choices = state.kusdtDestinations;
      const current = kusdtTarget()?.address;
      const rows = (choices || []).map((c, i) => {
        const on = c.address === current;
        return `<button type="button" class="ss-source-row${on ? " current" : ""}" data-swap-dest-kusdt="${i}" aria-pressed="${on}">
            <span class="ss-source-copy"><span class="ss-source-name"><span class="ellipsis">${esc(c.label)}</span></span><span class="mono tiny muted">${esc(shortMiddle(c.address))}</span></span>
            <span class="ss-source-balance">${esc(formatKusdt(c.units ?? 0n))}</span>
            <span class="ss-source-check" aria-hidden="true">${on ? ICONS.checkmark : ""}</span>
          </button>`;
      }).join("");
      return `
        <div class="swap-step">
          ${stepQuestionHtml("Where should your Kaspa land?")}
          ${stepNoteHtml("kUSDT is paid from one address, and your Kaspa lands on that same address.")}
          <div class="ss-address-list">${choices ? rows : '<div class="ss-list-loading"><span class="spinner"></span></div>'}</div>
          <button class="big" data-swap-continue>Continue</button>
        </div>`;
    }
    const choosing = state.destination === "chosen";
    const fresh = state.nextPayout?.address || "";
    // Swap > Other Cryptos: this step's button makes the exchange (K 5d9bb760 executes:); where it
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
  const loadKusdtDestinations = async () => {
    if (state.kusdtDestinations) return;
    // kUSDT looked up first when stale (K refreshIfStale, K-Desktop e4439c2), so the list and its
    // pick have it
    try { await kusdtHoldingsFresh(); } catch { /* the saved balances stand */ }
    if (state.kusdtDestinations) return;
    let choices = [];
    try { choices = await kusdtFromChoices(); } catch { choices = []; }
    // the Chatting Address first, then every address holding kUSDT, most first (K kusdtChoices)
    const chatting = choices.filter((c) => c.spendingIndex == null);
    const holding = choices.filter((c) => c.spendingIndex != null && BigInt(c.units ?? 0n) > 0n)
      .sort((a, b) => (BigInt(b.units) > BigInt(a.units) ? 1 : BigInt(b.units) < BigInt(a.units) ? -1 : 0));
    state.kusdtDestinations = [...chatting, ...holding];
    // an address picked on another step (Sell's, possibly quantum) that this list doesn't offer never
    // carries into the trade (K-Desktop 6dfa609 M5)
    resetPickedAddressUnlessListed(state.kusdtDestinations);
    // never blocks for kUSDT (the order's Buy Kaspa does): the picked address holds none but another
    // does, the one holding most (K 4ada9c85 pickHoldingAddressIfNeeded), never over a tap
    const best = kusdtHoldingPick({ choices: state.kusdtDestinations, pickedAddress: kusdtTarget()?.address, pickedByPerson: state.kusdtFromPickedByPerson });
    if (best) setKusdtFrom(best.pick);
    if (currentStep().kind === "destination") paint();
  };
  /** M5: the picked address goes back to the Chatting Address when `choices` don't list it. */
  const resetPickedAddressUnlessListed = (choices) => {
    const target = kusdtTarget();
    if (state.kusdtFrom && !(choices || []).some((c) => c.address === target?.address)) setKusdtFrom(null);
  };

  // --- Sell's first step and Buy kUSDT's (K 09c9e601 SwapSellFromStep, K-Desktop 6dfa609 / e88ea0a):
  // which address the Kaspa goes from. Sell: every address holding Kaspa, the Chatting Address and
  // quantum ones too. Buy kUSDT: every regular address holding Kaspa or kUSDT, hidden ones too, then
  // the Chatting Address (pickable, never the default when another can pay); funded quantum ones
  // listed with their tag, locked. The saved balances show at once, the node's replace them. kUSDT
  // is looked up only where the wallet already looks, when stale (K-Desktop 6dfa609 M6).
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
  const onSellFromStep = (st) => state.sellFrom === st && SELL_FROM_STEPS.has(currentStep().kind);
  const loadSellFromLive = async (st) => {
    st.loading = true;
    // kUSDT: only what the wallet watches, when it's stale (M6)
    kusdtHoldingsFresh().then(() => { if (onSellFromStep(st)) paint(); }).catch(() => {});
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
  const sellFromRows = (anyCoin) => {
    const st = sellFromData();
    const choices = sellFromChoices({
      anyCoin, chatting: st.chatting, entries: st.entries,
      unitsOf: (address) => kusdtUnitsAt(address),
      quantumSpent: (address) => st.spent.has(String(address).toLowerCase()),
    });
    return { st, choices };
  };
  /** `kusdtSwap`: Swap > kUSDT's wording. */
  const sellFromHtml = (anyCoin, { kusdtSwap = false } = {}) => {
    const { st, choices } = sellFromRows(anyCoin);
    // nothing picked yet, or a pick no longer listed: the first address that can (K
    // pickDefaultIfNeeded). `picked` is the person's tap only: a default set earlier never holds
    // once the node's list offers an address that can pay (K-Desktop caf31b5 #1)
    const pick = defaultSellPick({ anyCoin, target: kusdtTarget(), picked: state.kusdtFromPickedByPerson, choices, kept: KAS_KEPT_FOR_BUY });
    if (pick) setKusdtFrom(pick);
    const current = kusdtTarget()?.address;
    const canContinue = hasValidSellPick({ target: kusdtTarget(), choices });
    const rows = choices.map((c, i) => {
      const on = !c.blocked && c.target.address === current;
      const tag = c.quantum ? quantumTagHtml({ quantum: true, spent: c.quantum === "revealedWithFunds", funded: true }) : "";
      const tooLittle = !anyCoin && !c.blocked && c.kasSompi != null && c.kasSompi <= KAS_KEPT_FOR_BUY;
      return `<button type="button" class="ss-source-row swap-sell-from-row${on ? " current" : ""}${c.blocked ? " blocked" : ""}" data-swap-sell-from="${i}" aria-pressed="${on}"${c.blocked ? ' aria-disabled="true"' : ""}>
          <span class="ss-source-copy"><span class="ss-source-name"><span class="ellipsis">${esc(c.target.label)}</span>${tag}</span><span class="mono tiny muted">${esc(shortMiddle(c.target.address))}</span></span>
          <span class="ss-source-balance swap-sell-from-balances"><span class="${c.kasSompi != null && c.kasSompi > 0n ? "" : "muted"}">${esc(c.kasSompi == null ? "-- KAS" : kasAmountLabel(c.kasSompi))}</span>${c.quantum ? "" : `<span class="muted tiny">${esc(formatKusdt(c.target.units ?? 0n))}</span>`}</span>
          <span class="ss-source-check${c.blocked ? " locked" : ""}" aria-hidden="true">${c.blocked ? LOCK : on ? ICONS.checkmark : ""}</span>
          ${c.blocked ? `<span class="swap-blocked-note">${ICONS.warning}<span>${esc(SELL_FROM_TEXT.quantumBlocked)}</span></span>` : ""}
          ${tooLittle ? `<span class="swap-sell-from-short">${esc(needsMoreToBuyText(KAS_KEPT_FOR_BUY))}</span>` : ""}
        </button>`;
    }).join("");
    return `
      <div class="swap-step">
        ${stepQuestionHtml(anyCoin ? SELL_FROM_TEXT.sellQuestion : kusdtSwap ? SELL_FROM_TEXT.kusdtSwapQuestion : SELL_FROM_TEXT.buyKusdtQuestion)}
        ${stepNoteHtml(anyCoin ? SELL_FROM_TEXT.sellNote : kusdtSwap ? SELL_FROM_TEXT.kusdtSwapNote : SELL_FROM_TEXT.buyKusdtNote)}
        <div class="ss-address-list">${rows}${st.loading ? '<div class="ss-list-loading"><span class="spinner"></span></div>' : ""}</div>
        <div class="swap-foot">
          <button class="big" data-swap-sell-continue ${canContinue ? "" : "disabled"}>${esc(SELL_FROM_TEXT.continue)}</button>
        </div>
      </div>`;
  };
  /** The rows the open step shows, for a click (the same list it was drawn from). */
  const sellFromChoiceAt = (index) => {
    const kind = currentStep().kind;
    if (!SELL_FROM_STEPS.has(kind)) return null;
    return sellFromRows(sellFromIsAnyCoin(kind)).choices[index] || null;
  };
  /** Buy kUSDT's first question (K 7dcef32f buyKusdtHowScreen): Pay with Kaspa goes to the address
   *  step, then the order; Pay with Debit Card opens the card purchase, kUSDT only. */
  const buyKusdtHowHtml = () => {
    const row = (pay, title, subtitle, icon) => `<button type="button" class="glass swap-choice-row" data-swap-kusdt-pay="${pay}">
        ${icon}<span class="tx-meta swap-choice-copy"><span class="strong small">${esc(title)}</span><span class="muted tiny">${esc(subtitle)}</span></span>
        <span class="muted">${ICONS.chevron}</span>
      </button>`;
    return `
      <div class="swap-step">
        ${stepQuestionHtml(BUY_KUSDT_HOW_TEXT.question)}
        <div class="swap-choice-list">
          ${row("kaspa", BUY_KUSDT_HOW_TEXT.kaspaTitle, BUY_KUSDT_HOW_TEXT.kaspaSubtitle, '<img class="swap-coin-icon" src="icons/kaspa-logo.png" alt="" />')}
          ${cardBuyOffered() ? row("card", BUY_KUSDT_HOW_TEXT.cardTitle, BUY_KUSDT_HOW_TEXT.cardSubtitle, `<span class="swap-coin-icon swap-how-card accent">${CARD}</span>`) : ""}
        </div>
      </div>`;
  };

  const coinOf = (ticker, network) => {
    if (ticker === "kas") return KAS;
    if (isTrestlyCoin({ ticker, network })) return KUSDT_COIN;
    return coinByKey(`${ticker}:${network}`) || { ticker, network, displayName: String(ticker || "").toUpperCase() };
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
  /** ChangeNOW reads that failed in a row on the deposit screen, and when it last answered: after three the screen says
   *  it couldn't reach ChangeNOW, with Retry and its own page (K iOS audit 2026-12-10-5 M11). */
  const polls = { id: null, failed: 0, lastChecked: null };
  const notePoll = (id, status) => {
    if (polls.id !== id) return; // another order's screen by now
    if (status) { polls.failed = 0; polls.lastChecked = Date.now(); } else polls.failed += 1;
  };
  const changeNowUnreachable = (id) => polls.id === id && polls.failed >= 3;
  const unreachableHtml = (swap) => `<div class="sk-card swap-deposit-card" role="status">
      <span class="swap-unreachable"><span class="kl-orange">${ICONS.warning}</span><span class="strong small">${esc(changeNowUnreachableText(polls.lastChecked))}</span></span>
      <div class="swap-links">
        <button class="bar-text accent strong" data-swap-retry-status="${esc(swap.id)}">Retry</button>
        <a class="bar-text accent strong" href="https://changenow.io/exchange/txs/${encodeURIComponent(swap.id)}" target="_blank" rel="noopener noreferrer">View on ChangeNOW</a>
      </div></div>`;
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
        ${changeNowUnreachable(swap.id) ? unreachableHtml(swap) : ""}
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
  const completeHtml = (id) => {
    const swap = state.history.find((x) => x.id === id);
    const from = swap ? coinOf(swap.fromTicker, swap.fromNetwork) : null;
    const to = swap ? coinOf(swap.toTicker, swap.toNetwork) : null;
    return `
      <div class="swap-finish">
        <span class="swap-finish-mark">${ICONS.checkBig}</span>
        <div class="strong">${esc(swap?.toTicker === "kas" ? "Purchase Complete" : "Sale Complete")}</div>
        ${swap ? `<p class="muted small center-text">${esc(`You paid ${groupedFigure(swap.fromAmount)} ${from.displayName}`)}${swap.toAmount ? `<br>${esc(`You got about ${swapAmountText(swap.toAmount)} ${to.displayName}`)}` : ""}</p>` : ""}
        <button class="ghost" data-swap-done>Done</button>
      </div>`;
  };
  /** A kUSDT order Trestly's pool took (K SwapSentScreen). */
  const sentHtml = (message) => `
    <div class="swap-finish">
      <span class="swap-finish-mark">${ICONS.checkBig}</span>
      <div class="strong">Order Sent</div>
      <p class="muted small center-text">${esc(message || "")}</p>
      <button class="big" data-swap-done>Done</button>
    </div>`;

  /** The pair picked on the coin step (K choosePair): Kaspa is always one side, so which side it's
   *  on sets the direction. Buying goes on to "where", selling straight to the order. */
  const choosePair = (coinPicked, kasSends) => {
    preparePair(coinPicked, kasSends);
    state.flowPath.push({ kind: kasSends ? "form" : "destination" });
    paint();
    if (!kasSends && isKusdt()) loadKusdtDestinations();
  };
  /** The pair set up without moving on (K preparePair: Buy kUSDT starts on its address step). */
  const preparePair = (coinPicked, kasSends) => {
    state.kasIsSendSide = kasSends;
    state.amountText = ""; state.receiveAmountText = ""; state.editedSide = "send";
    state.payoutOverride = null;
    state.destination = "fresh";
    state.kusdtDestinations = null;
    setOtherCoin(coinPicked);
  };
  /** The swap picked on "What do you want to swap?" (K 5d9bb760 SwapView(start: .swapKusdt / .swapOther)).
   *  kUSDT: its address step, then Kaspa for kUSDT on it (flip for the other way). Other Cryptos: the
   *  order, Kaspa bought to start with. No address carries over. */
  const beginWalletSwap = (start) => {
    state.flowStart = start;
    state.flowPath = [];
    state.mode = start === WALLET_SWAP_STARTS.kusdt ? "kusdt" : "other";
    setKusdtFrom(null);
    state.saleFromAnotherWallet = false;
    if (state.mode === "kusdt") preparePair(KUSDT_COIN, true); else preparePair(sideCoins()[1] || USDC_POLYGON, false);
  };
  /** Other Cryptos' coin for a side (K 5d9bb760 coinPickerSide): Kaspa or any ChangeNOW coin, over the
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
      if (!coinPicked || isTrestlyCoin(coinPicked) || gone() || creating()) return;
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
      const { st, choices } = sellFromRows(true);
      const held = choices.filter((c) => c.kasSompi != null && c.kasSompi > 0n);
      targets = held.map((c) => c.target);
      list.innerHTML = `<button type="button" class="ss-source-row${state.saleFromAnotherWallet ? " current" : ""}" data-sale-pick="other">
          <span class="ss-source-copy"><span class="ss-source-name"><span class="ellipsis">${esc(SELL_FROM_TEXT.anotherWallet)}</span></span><span class="muted tiny">${esc(SELL_FROM_TEXT.anotherWalletHint)}</span></span>
          ${check(state.saleFromAnotherWallet)}
        </button>
        ${held.map((c, i) => {
          const on = c.target.address === state.kusdtFrom?.address;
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
  /** "Use kUSDT Instead" (ChangeNOW out of reach): kUSDT's own address step, never the order switched
   *  to kUSDT in place past it (K-Desktop caf31b5 #3). Selling Kaspa is Buy kUSDT ("Which address
   *  pays?" first, the address tapped on Sell kept when kUSDT can use it); buying Kaspa goes to
   *  kUSDT's "where" step. No other address carries over. */
  const swapKusdtInstead = () => {
    // the Wallet's Swap: its own Kaspa with kUSDT, the address first (K 5d9bb760)
    if (state.mode) { beginWalletSwap(WALLET_SWAP_STARTS.kusdt); paint(); return; }
    if (state.kasIsSendSide) {
      const keep = state.kusdtFromPickedByPerson && state.kusdtFrom && sellOffersKusdt(state.kusdtFrom) ? state.kusdtFrom : null;
      setKusdtFrom(null);
      state.flowStart = "buyKusdt";
      state.flowPath = [];
      preparePair(KUSDT_COIN, true);
      if (keep) { setKusdtFrom(keep); state.kusdtFromPickedByPerson = true; }
      paint();
      return;
    }
    state.flowStart = "buy";
    state.flowPath = [];
    setKusdtFrom(null);
    choosePair(KUSDT_COIN, false);
  };
  /** Buying Kaspa with kUSDT and none is held (K 4ada9c85 buyKusdtInstead): Buy kUSDT in place of
   *  this purchase: "How do you want to pay for kUSDT?" where the card is offered (K 7dcef32f), else
   *  its address step; Back returns to what to pay with. The address step picks its own default. */
  const buyKusdtInstead = () => {
    preparePair(KUSDT_COIN, true);
    state.kusdtFromPickedByPerson = false;
    state.kusdtQuote = null;
    state.flowStart = "buy";
    state.flowPath = [{ kind: buyKusdtFirstStep(cardBuyOffered()) }];
    paint();
  };
  // Before You Swap (iOS SwapAgreementsView): both third parties, each with its terms and its own
  // checkbox; Continue once both are checked, Cancel leaves.
  const agreementCardHtml = (kind) => {
    const a = AGREEMENTS[kind];
    const icon = kind === "trestly" ? kusdtCoinIconHtml(30) : `<span class="accent swap-agreement-icon">${SWAP}</span>`;
    const terms = kind === "trestly" ? trestlyTermsUrl() : "https://changenow.io/terms-of-use";
    return `
      <div class="sk-card swap-disclaimer">
        <div class="swap-agreement-head">${icon}<span class="tx-meta"><span class="strong">${esc(a.title)}</span><span class="muted tiny">${esc(a.subtitle)}</span></span></div>
        <p class="small muted">${esc(a.text)}</p>
        <a class="accent strong small" href="${esc(terms)}" target="_blank" rel="noopener noreferrer">${esc(a.termsTitle)}</a>
        <label class="swap-terms"><input type="checkbox" data-swap-terms="${kind}" ${state.checks[kind] ? "checked" : ""} /><span class="small">${esc(a.checkbox)}</span></label>
      </div>`;
  };
  const disclaimerHtml = () => {
    const missing = missingAgreements(currentStep());
    const ready = missing.every((provider) => state.checks[provider]);
    return `
      <div class="swap-agreements">
        <p class="small muted">${missing.length > 1
          ? "Swap uses two services K doesn't run. Read and agree to both before you continue."
          : "Swap uses a service K doesn't run. Read and agree before you continue."}</p>
        ${missing.map(agreementCardHtml).join("")}
        <div class="swap-foot">
          <button class="big" data-swap-agree ${ready ? "" : "disabled"}>Continue</button>
          <button class="bar-text muted" data-swap-not-now>Cancel</button>
        </div>
      </div>`;
  };

  /** The order page: the form, unless ChangeNOW can't be reached for a ChangeNOW coin - kUSDT still
   *  can be (K-Desktop d570abd renderSwapPage). */
  function swapPageHtml() {
    if (isKusdt() || state.availability === "on") return formHtml();
    const other = `<button class="ghost" data-swap-pick-kusdt>Use kUSDT Instead</button>
        <button class="bar-text accent strong" data-swap-choose-coin>Choose Another Coin</button>`;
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
      case "sell": return sellFromHtml(true);
      case "sellCoin": return coinChoiceHtml(SELL_FROM_TEXT.sellCoinQuestion, coinChoiceOffersKusdt() ? "" : SELL_FROM_TEXT.noKusdtFootnote);
      case "buyKusdt": return sellFromHtml(false);
      case "buyKusdtHow": return buyKusdtHowHtml();
      // the Wallet's Swap (K 5d9bb760): the choice; kUSDT's address first; Other Cryptos' order, a
      // sale's From on it (K bbb15042)
      case "swap": return `<div class="swap-step">${stepQuestionHtml(WALLET_SWAP_TEXT.question)}${startChoicesHtml(walletSwapChoices())}</div>`;
      case "swapKusdt": return sellFromHtml(false, { kusdtSwap: true });
      case "swapOther": return swapPageHtml();
      case "history": return historyHtml();
      case "destination": return destinationHtml();
      case "form": return swapPageHtml();
      case "deposit": return depositHtml(step.id);
      case "complete": return completeHtml(step.id);
      case "kusdtDone": return sentHtml(step.message);
      default: return "";
    }
  }
  /** The agreements come before anything that uses a service, each only where its own is used (K iOS 5.6
   *  neededAgreements): Trestly for a kUSDT swap, ChangeNOW for another coin, both for the Buy and Sell that can end
   *  in either. "What do you want to swap?" and orders already made use none. */
  const missingAgreements = (step) => {
    if (["swap", "history", "deposit", "complete", "kusdtDone"].includes(step.kind)) return [];
    const needed = ["swapKusdt", "buyKusdt", "buyKusdtHow"].includes(state.flowStart) || state.mode === "kusdt" ? ["trestly"]
      : state.flowStart === "swapOther" || state.mode === "other" ? [isKusdt() ? "trestly" : "changenow"]
        : ["changenow", "trestly"];
    return needed.filter((provider) => !state.agreed[provider]);
  };
  const needsAgreement = (step) => missingAgreements(step).length > 0;
  function bodyHtml() {
    if (needsAgreement(currentStep())) return disclaimerHtml();
    return `<div data-swap-page class="swap-page">${stepHtml(currentStep())}</div>`;
  }

  /** The panel's bar for the step: its title, Back one step up, and Done at the top right (K 5d9bb760):
   *  a first screen's way out, and any step's. Buy/Sell History's Select is at the top left. Cancel on
   *  the Swap question and the agreements; Purchase / Sale Complete and Order Sent have their own Done. */
  function paintBar(step) {
    const bar = handle.panel.querySelector(".panel-bar");
    if (!bar) return;
    const agreements = needsAgreement(step);
    const title = agreements ? "Before You Swap" : stepTitle(step);
    bar.querySelector(".nav-title").textContent = title;
    // the order's title: the coin's whole name, on two lines if it needs them (K 4ada9c85)
    bar.querySelector(".nav-title").classList.toggle("swap-form-title", !agreements && step.kind === "form");
    handle.panel.setAttribute("aria-label", title);
    const canBack = !agreements && !finishedStep(step) && state.flowPath.length > 0;
    const cancels = agreements || step.kind === "swap";
    bar.firstElementChild.outerHTML = canBack
      ? `<button class="bar-text" data-swap-back ${creating() ? "disabled" : ""}>${ICONS.back}<span>Back</span></button>`
      : cancels ? '<button class="bar-text" data-close>Cancel</button>'
        : step.kind === "history" && state.history.length ? `<button class="bar-text" data-swap-selecting>${state.selecting ? "Cancel" : "Select"}</button>` : "<span></span>";
    bar.lastElementChild.outerHTML = cancels || step.kind === "complete" || step.kind === "kusdtDone" ? "<span></span>" : '<button class="bar-text strong" data-close>Done</button>';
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
    if (!needsAgreement(step) && step.kind === "destination" && !isKusdt() && state.destination === "chosen") mountDestinationList(host);
    syncDepositPolling(step);
  }
  /** Choose an Address: your addresses right on the step (OwnAddressList), the Chatting Address too.
   *  Never a quantum-protected one: ChangeNOW's payout stays regular (K audit 2026-12-07-2 L22); a funded
   *  one is listed dimmed, an empty one not at all, and one picked before this is let go. */
  function mountDestinationList(host) {
    const el = host.querySelector("[data-swap-dest-list]");
    if (!el) return;
    if (state.payoutOverride?.index != null && wallet.isQuantumIndex(state.payoutOverride.index)) state.payoutOverride = null;
    const list = mountOwnAddressList(el, {
      selectedAddress: state.payoutOverride?.address || null,
      excludeQuantum: true,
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
  let pollNow = false; // Retry: asked again at once
  function syncDepositPolling(step) {
    const wanted = step.kind === "deposit" && handle?.isOpen() && !document.hidden;
    if (!wanted) { clearTimeout(depositTimer); depositTimer = null; return; }
    if (depositTimer) return;
    const id = step.id;
    if (SWAP_END_STATES.has(String(state.history.find((x) => x.id === id)?.status || "").toLowerCase())) return;
    // asked at once when the screen opens, then every 10 s (K SwapDepositScreen's loop)
    const first = polls.id !== id;
    if (first) Object.assign(polls, { id, failed: 0, lastChecked: null });
    const wait = first || pollNow ? 0 : 10_000;
    pollNow = false;
    depositTimer = setTimeout(async () => {
      depositTimer = null;
      const status = await refreshStatus(id);
      notePoll(id, status);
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
    if (!page || !order || (!isKusdt() && state.availability !== "on")) { if (order) paint(); return; }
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

  // (Swap From, K iOS KusdtSwapFromPicker, is gone from the order: the address is picked first,
  // K 09c9e601.)

  const openDetails = (id) => {
    const swapNow = () => state.history.find((s) => s.id === id);
    if (!swapNow()) return;
    const sheet = openPanel({ title: "Swap Details", trailing: "Done", full: true, stack: true, body: '<div data-details class="swap-details"></div>' });
    const trestly = swapNow().provider === "trestly";
    const statusHtml = (swap) => `<div class="sk-label">Status</div>
        <div class="sk-card"><span class="strong ${statusClass(swap.status)}">${esc(capitalize(swap.status))}</span></div>`;
    const refreshHtml = (refreshing) => `<button class="bar-text accent strong" data-swap-refresh-detail ${refreshing ? "disabled" : ""}>${refreshing ? '<span class="spinner small-spin"></span>' : "Refresh Status"}</button>`;
    // A kUSDT swap through Trestly's pool on Kaspa (K b49a021d): the address it traded from, its
    // status and its Kaspa transaction. No deposit address or exchange ID: nothing went to a third party.
    const trestlyHtml = (swap, refreshing) => `
        <div class="sk-card swap-result">
          <span class="strong small">${historyLine(swap)}</span>
          <span class="muted tiny">${esc(dateText(swap.createdAt))}</span>
        </div>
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
    };
    draw();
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
   *  swapScreenClosed, audit 2026-12-01 M4): a kUSDT approval still up is declined, the trade waiting
   *  on it is let go, and the previewed payout isn't held any more. */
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
    hideKusdtSending();
    answerApproval(false);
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
  // No way out by a click beside it or Escape past the first step, while an exchange is being made or
  // a trade is on its way (K 46bde0ad interactiveDismissDisabled, audit 2026-12-01-2 M3): Done closes it.
  const keptOpen = () => creating() || Boolean(sending) || (state.flowPath.length > 0 && !finishedStep(currentStep()));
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
      // cleaned as it's typed, to the coin's decimals: kUSDT takes 6 (K 5d9bb760, audit 2026-12-01 L8)
      const value = cleanSwapAmount(field.value, decimalsFor(field.dataset.swapField === "send" ? fromCoin() : toCoin()));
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
      const missing = missingAgreements(currentStep());
      if (!missing.every((provider) => state.checks[provider])) return;
      for (const provider of missing) { state.agreed[provider] = true; write(agreementKey(provider), true); }
      paint();
      reschedule();
      return;
    }
    if (t.closest("[data-swap-not-now]") || t.closest("[data-swap-done]")) { handle.close(); return; }
    if (t.closest("[data-swap-back]")) { goBack(); return; }
    // "What do you want to swap?"
    const startPick = t.closest("[data-start-choice]");
    if (startPick) {
      const next = WALLET_SWAP_STARTS[startPick.dataset.startChoice];
      if (currentStep().kind !== "swap" || !next) return;
      beginWalletSwap(next);
      paint();
      return;
    }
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
      // Other Cryptos picks its coin on the order itself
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
      const c = choice.dataset.swapChoice === "kusdt" ? KUSDT_COIN : coinByKey(choice.dataset.swapChoice);
      // kUSDT isn't offered from a quantum one (K sellCoinScreen, efebfbf2)
      if (c && isTrestlyCoin(c) && !coinChoiceOffersKusdt()) return;
      if (c) choosePair(c, currentStep().kind === "sellCoin");
      return;
    }
    // Sell's and Buy kUSDT's address step
    const sellFrom = t.closest("[data-swap-sell-from]");
    if (sellFrom) {
      // the exchange being made keeps the address it was asked from (K 46bde0ad, L8)
      if (creating()) return;
      const c = sellFromChoiceAt(Number(sellFrom.dataset.swapSellFrom));
      if (!c || c.blocked) return;
      setKusdtFrom(c.target);
      state.kusdtFromPickedByPerson = true; // the only place a pick is the person's (K-Desktop caf31b5 #1)
      clearSwapFailure(); // it was about the address before
      paint();
      return;
    }
    if (t.closest("[data-swap-sell-continue]")) {
      const kind = currentStep().kind;
      if (!SELL_FROM_STEPS.has(kind) || creating()) return;
      const anyCoin = sellFromIsAnyCoin(kind);
      if (!hasValidSellPick({ target: kusdtTarget(), choices: sellFromRows(anyCoin).choices })) return;
      if (anyCoin) {
        state.coinQuery = "";
        state.coinExpanded = new Set();
        state.flowPath.push({ kind: "sellCoin" });
        paint();
        return;
      }
      // Swap > kUSDT keeps the way round it was flipped to; Buy kUSDT is always Kaspa for kUSDT
      if (!isKusdt() || (kind === "buyKusdt" && !state.kasIsSendSide)) preparePair(KUSDT_COIN, true);
      state.flowPath.push({ kind: "form" });
      paint();
      reschedule();
      refreshKusdtBalances();
      return;
    }
    // Buy kUSDT: how to pay (K 7dcef32f)
    const kusdtPay = t.closest("[data-swap-kusdt-pay]");
    if (kusdtPay) {
      if (currentStep().kind !== "buyKusdtHow") return;
      if (kusdtPay.dataset.swapKusdtPay === "kaspa") {
        // the address step, then the order (K buyKusdtWithKaspaStep: the pair set up on appear)
        if (!state.kasIsSendSide || !isKusdt()) preparePair(KUSDT_COIN, true);
        state.flowPath.push({ kind: "buyKusdt" });
        paint();
      } else if (kusdtPay.dataset.swapKusdtPay === "card" && cardBuyOffered()) {
        // the card purchase (K openKusdtCardBuy): Trestly's buy page in a new tab (owner 2026-11-30)
        openDebitCardBuy();
      }
      return;
    }
    if (t.closest("[data-swap-buy-kusdt-first]")) {
      if (currentStep().kind !== "form" || !lacksKusdtNow()) return;
      // Swap > kUSDT: the other way round on this address is buying kUSDT (K 5d9bb760)
      if (state.mode === "kusdt") { flipDirection(); paint(); } else buyKusdtInstead();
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
    const destKusdt = t.closest("[data-swap-dest-kusdt]");
    if (destKusdt) {
      const c = state.kusdtDestinations?.[Number(destKusdt.dataset.swapDestKusdt)];
      if (!c) return;
      setKusdtFrom(c);
      // tapped: the address holding most kUSDT is never put over it (K 4ada9c85, K-Desktop caf31b5 #1)
      state.kusdtFromPickedByPerson = true;
      paint();
      return;
    }
    const proceed = t.closest("[data-swap-continue]");
    if (proceed) {
      if (proceed.disabled) return;
      if (!isKusdt() && state.destination === "chosen" && !state.payoutOverride) return;
      // Swap > Other Cryptos into Kaspa: where it lands is picked, and its Swap makes the exchange
      // (K 5d9bb760 SwapDestinationStep(executes:))
      if (state.mode === "other") { execute(); return; }
      // M5: a pick from another step that this list doesn't offer goes, even before it has loaded
      if (isKusdt()) {
        if (!state.kusdtDestinations) { if (state.kusdtFrom) setKusdtFrom(null); } else resetPickedAddressUnlessListed(state.kusdtDestinations);
      }
      state.flowPath.push({ kind: "form" });
      paint();
      reschedule();
      refreshKusdtBalances();
      return;
    }
    // the order
    if (t.closest("[data-swap-max]")) { setMaxAmount(); return; }
    if (t.closest("[data-swap-pick-kusdt]")) { swapKusdtInstead(); return; }
    if (t.closest("[data-swap-sale-from]")) { openSaleSourcePicker(); return; }
    if (t.closest("[data-swap-create]")) {
      // Swap > Other Cryptos into Kaspa: where it lands is asked next, and that step's Swap makes the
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
    if (t.closest("[data-swap-retry-status]")) {
      polls.failed = 0;
      pollNow = true;
      clearTimeout(depositTimer);
      depositTimer = null;
      paint();
      return;
    }
    const copyAmount = t.closest("[data-swap-copy-amount]");
    if (copyAmount) { try { await navigator.clipboard.writeText(copyAmount.dataset.swapCopyAmount); toast("Amount copied"); } catch { /* refused */ } return; }
    const copyTxid = t.closest("[data-swap-copy-txid]");
    if (copyTxid) { try { await navigator.clipboard.writeText(copyTxid.dataset.swapCopyTxid); toast("Transaction ID copied"); } catch { /* refused */ } return; }
    const sendKas = t.closest("[data-swap-send-kas]");
    if (sendKas) { sendKasFromK(sendKas.dataset.swapSendKas); return; }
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
      // the exchange was made for this amount: a raised fee never comes out of it (K iOS 5.6 SlowSends keepsAmount)
      keepsAmount: true,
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
  if (state.flowStart === WALLET_SWAP_STARTS.kusdt || state.flowStart === WALLET_SWAP_STARTS.other) beginWalletSwap(state.flowStart);
  paint();
  refreshKusdtBalances();
  if (currentStep().kind === "destination" && isKusdt()) loadKusdtDestinations();
  loadNextPayout().then(() => {
    if (currentStep().kind === "destination") paint(); else paintForm();
  });
  probe();
}
