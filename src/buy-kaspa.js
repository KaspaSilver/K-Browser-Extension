// The Wallet's Buy (K iOS 824a30bb BuyKaspaSheet, as K-Desktop 31f8c41 openBuyKaspa has it): Buy
// Kaspa with Crypto, with Debit Card on mainnet (Trestly sells by card on mainnet only), and Buy
// kUSDT on every network (K 09c9e601, K-Desktop 6dfa609). Buy kUSDT asks first, where the card is
// offered, "How do you want to pay for kUSDT?" (K 7dcef32f, K-Desktop c739567): its row says so.
//
// Buy Kaspa with Debit Card (K bc0e6ba9 / 6d1971c8, K-Desktop 31f8c41) and Buy kUSDT > Pay with
// Debit Card (K 7dcef32f): K runs Trestly's buy page inside the app, with its own "Where should your
// kUSDT land?" step first. The extension already lives in the browser, so it just opens Trestly's
// buy page in a new tab (owner, 2026-11-30) - no address step of its own: Trestly's site asks there
// where the kUSDT lands. Once it's in, Buy Kaspa with kUSDT trades it for KAS.

import { showSheet } from "./ui.js";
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
