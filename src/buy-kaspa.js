// The Wallet's Buy (K iOS 5d9bb760 BuyStartSheet, owner 2026-12-01; K-Desktop d0adeed): showBuyStart
// asks "What do you want to buy?", only the card purchases - Buy Kaspa with Debit Card and Buy kUSDT
// with Debit Card - or, on testnet, that card buying is mainnet only. Crypto is Swap's (swaps.js).
//
// openBuyKaspa is the sheet from before (K 824a30bb BuyKaspaSheet): Buy Kaspa with Crypto, with Debit
// Card on mainnet (Trestly sells by card on mainnet only), and Buy kUSDT on every network (K 09c9e601,
// K-Desktop 6dfa609), which asks first, where the card is offered, "How do you want to pay for kUSDT?"
// (K 7dcef32f, K-Desktop c739567).
//
// Buy Kaspa with Debit Card (K bc0e6ba9 / 6d1971c8, K-Desktop 31f8c41) and Buy kUSDT > Pay with
// Debit Card (K 7dcef32f): K runs Trestly's buy page inside the app, with its own "Where should your
// kUSDT land?" step first. The extension already lives in the browser, so it just opens Trestly's
// buy page in a new tab (owner, 2026-11-30) - no address step of its own: Trestly's site asks there
// where the kUSDT lands. Once it's in, Buy Kaspa with kUSDT trades it for KAS.

import { esc, showSheet, ICONS } from "./ui.js";
import { openPanel } from "./kachat-ui.js";
import { stepQuestionHtml } from "./send-steps.js";
import { WALLET_BUY_TEXT, walletBuyChoices, walletBuyNote } from "./swap-start.js";
import "./swaps.css";
import { kusdtCoinIconHtml } from "./kusdt-icons.js";
import { ext } from "./browser.js";
import { IS_TESTNET } from "./net.js";
import { NETWORK_ID } from "../shared/engine/network.js";
import { kusdtDeployment } from "../shared/engine/kusdt.js";
import { buyKusdtRowSubtitle, SELL_FROM_TEXT } from "./swap-sell-from.js";

const line = (body) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICON = {
  // bitcoinsign.circle / creditcard
  crypto: line('<circle cx="12" cy="12" r="9"/><path d="M9.5 7.5v9M9.5 8h3.8a2 2 0 0 1 0 4H9.5h4.3a2 2 0 0 1 0 4H9.5M11 6v2M11 16v2"/>'),
  card: line('<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M2.5 10h19M6 14.5h4"/>'),
};
const openBuySell = (start) => import("./swaps.js").then((m) => m.showSwap({ start }));

/** The debit card buy is offered (K DebitCardBuy.isOffered, K-Desktop c739567 debitCardBuyOffered):
 *  mainnet only, Trestly sells by card there alone. Buy Kaspa with Debit Card and Buy kUSDT's Pay
 *  with Debit Card both follow it. */
export function cardBuyOffered() {
  return !IS_TESTNET;
}

/** The choices under Swap's and Buy's question (K StepChoiceSheet's rows): a coin, a title and what it
 *  does. A click finds its choice in `data-start-choice`. */
export function startChoicesHtml(choices) {
  return `<div class="swap-choice-list">${choices.map((c) => `<button type="button" class="glass swap-choice-row swap-start-row" data-start-choice="${esc(c.id)}">
      <span class="swap-start-icon">${c.iconHtml || (c.icon === "kusdt" ? kusdtCoinIconHtml(34) : '<img src="icons/kaspa-logo.png" alt="" />')}</span>
      <span class="tx-meta swap-choice-copy"><span class="strong">${esc(c.title)}</span><span class="muted small">${esc(c.subtitle)}</span></span>
      <span class="muted">${ICONS.chevron}</span>
    </button>`).join("")}</div>`;
}

/** The Wallet's Buy (K 5d9bb760 BuyStartSheet): "What do you want to buy?". Either card purchase is
 *  Trestly's buy page in a new tab. `onClose()`: once it's closed. */
export function showBuyStart({ onClose = null } = {}) {
  const offered = cardBuyOffered();
  const note = walletBuyNote(offered);
  const sheet = openPanel({
    title: WALLET_BUY_TEXT.title, leading: "Cancel", full: true,
    body: `<div class="swap-step">
      ${stepQuestionHtml(WALLET_BUY_TEXT.question)}
      ${startChoicesHtml(walletBuyChoices(offered))}
      ${note ? `<p class="muted swap-start-note">${esc(note)}</p>` : ""}
    </div>`,
    onClose: () => onClose?.(),
  });
  sheet.panel.addEventListener("click", (event) => {
    if (!event.target.closest("[data-start-choice]")) return;
    sheet.close();
    openDebitCardBuy();
  });
}

/** Buy: with Crypto (Buy/Sell's steps), with Debit Card (Trestly's page) on mainnet, or Buy kUSDT
 *  (`offersKusdt`, the Wallet's Buy: on every network, K 09c9e601). Without Buy kUSDT on testnet,
 *  straight to crypto. */
export function openBuyKaspa({ offersKusdt = true } = {}) {
  if (IS_TESTNET && !offersKusdt) { openBuySell("buy"); return; }
  showSheet({
    title: "Buy Kaspa",
    rows: [
      { label: "Buy Kaspa with Crypto", subtitle: "Pay with another coin, like kUSDT or Bitcoin.", icon: ICON.crypto, onClick: () => openBuySell("buy") },
      cardBuyOffered() ? { label: "Buy Kaspa with Debit Card", subtitle: "Pay by card on Trestly's site. It lands as kUSDT, then you buy Kaspa with it.", icon: ICON.card, onClick: () => { openDebitCardBuy(); } } : null,
      // Buy kUSDT (K 09c9e601 SwapView(start: .buyKusdt)): where the card is offered it asks first,
      // Kaspa or a debit card (K 7dcef32f); else the address step, as Sell then kUSDT
      offersKusdt ? { label: SELL_FROM_TEXT.buyKusdtRowTitle, subtitle: buyKusdtRowSubtitle(cardBuyOffered()), icon: kusdtCoinIconHtml(20), onClick: () => openBuySell("buyKusdtHow") } : null,
    ].filter(Boolean),
  });
}

/** Trestly's buy page for this network (trestly.io on mainnet); only an https site is opened. */
export function trestlyBuyUrl() {
  try {
    const u = new URL(kusdtDeployment(NETWORK_ID).siteUrl);
    return u.protocol === "https:" ? `${u.origin}/buy` : "https://trestly.io/buy";
  } catch { return "https://trestly.io/buy"; }
}

/** Buy Kaspa with Debit Card, and Buy kUSDT > Pay with Debit Card: Trestly's buy page in a new tab
 *  (owner, 2026-11-30: the extension is already in the browser, so Trestly's own site does it). */
export async function openDebitCardBuy() {
  await ext.tabs.create({ url: trestlyBuyUrl() });
}
