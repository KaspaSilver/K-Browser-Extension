// Kaspa's price on the Wallet tab (K iOS a512e744 WalletPriceCard, owner 2026-12-02; K-Desktop 032e31d
// renderWalletPriceCard): its figure, the move over the range its chart is on, and the line; a click
// opens the full price chart, over the Wallet tab.
//
//   walletPriceCardHtml()                after each draw:
//   bindWalletPriceCard({ onBack })      the card loads, keeps itself current and opens the chart,
//       whose Back calls onBack(); nothing else on the screen is drawn again.

import * as dock from "./dock.js";
import * as core from "./price-core.js";
import { trendCardHtml } from "./trend-card.js";
import { fitText } from "./price-ui.js";
import { showPriceScreen } from "./price-screen.js";
import "./price.css";

// the full chart as the Wallet opens it: one of the Wallet tab's screens
const PRICE_SCREEN = "wallet-price";
dock.showsDock(PRICE_SCREEN);

const { store, market } = core;

function cardHtml() {
  const ready = store.loaded; // until then the currency isn't known: no figure in the wrong one
  const points = ready ? core.priceHistory() : [];
  return trendCardHtml({
    id: "wallet-price-open",
    icon: '<img src="icons/kaspa-logo.png" alt="" />',
    title: "Kaspa Price",
    value: ready && market.price ? core.price(market.price.price) : "—",
    // the live 24 h figure where that's the range: the line can be a quarter of an hour behind it, and
    // a day old after a night away (K iOS 345a03c3, audit 2026-12-03 M20; K-Desktop 48c3a4f)
    changePercent: ready ? (market.rangeDays === 1 ? market.price?.change24h : null) ?? core.rangeChange(points)?.percent ?? market.price?.change24h ?? null : null,
    rangeLabel: points.length >= 2 ? core.rangeLabel(market.rangeDays) : "24h",
    points,
  });
}

export function walletPriceCardHtml() {
  if (store.loaded) core.primeFromCache();
  return `<div id="wallet-price">${cardHtml()}</div>`;
}

let stopWatching = null;
export function bindWalletPriceCard({ onBack } = {}) {
  stopWatching?.();
  const host = document.getElementById("wallet-price");
  if (!host) return;
  let shown = "";
  const paint = () => {
    const html = cardHtml();
    if (html !== shown) { shown = html; host.innerHTML = html; fitText(host); }
  };
  const stop = core.subscribe(() => { if (host.isConnected) paint(); else stop(); });
  stopWatching = stop;
  host.onclick = async () => {
    await core.loadStore();
    if (host.isConnected) showPriceScreen({ onBack, backLabel: "Wallet", screen: PRICE_SCREEN });
  };
  // the currency first: it may have changed since
  core.loadStore().then(() => {
    if (!host.isConnected) return;
    core.refreshPriceCard();
    paint();
  }).catch(() => { /* drawn again when the tab is */ });
}
