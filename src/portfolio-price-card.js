// Kaspa's price on the Wallet tab (K iOS a512e744 WalletPriceCard, owner 2026-12-02; K-Desktop 032e31d
// renderWalletPriceCard): its figure, the move over the range its chart is on, and the line. It left
// Portfolio; a click opens the same full price chart, over the Wallet tab. And what every portfolio is
// worth together, for the Wallet's Portfolio square (WalletPortfolioValueText).
//
//   walletPriceCardHtml()                       the card's markup
//   bindWalletPriceCard({ onBack, worthEl })    after each draw: the card loads, keeps itself current
//       and opens the chart, whose Back calls onBack(). `worthEl`: an element kept showing
//       portfoliosWorthText(), passed through `worthText` (Wallet's eye); nothing else on the screen
//       is drawn again.
//   portfoliosWorthText(accountId)              "$1,234.56"; dots while amounts are hidden; "" with no
//       portfolio, no price yet, or while another account's portfolios are the ones loaded

import * as dock from "./dock.js";
import * as core from "./portfolio-core.js";
import { trendCardHtml } from "./trend-card.js";
import { fitText } from "./portfolio-ui.js";
import { showPriceScreen } from "./portfolio-screens.js";
import "./portfolio.css";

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

export function portfoliosWorthText(accountId = null) {
  if (accountId && accountId !== store.accountId) return "";
  if (!store.loaded || !core.portfolios().length || !market.price) return "";
  if (store.valuesHidden) return core.MASKED;
  // over every portfolio's rows at once, an address's row once however many imported it (audit
  // 2026-12-05 P12)
  return core.currency(core.allPortfoliosValue() ?? 0);
}

let stopWatching = null;
export function bindWalletPriceCard({ onBack, worthEl = null, worthText = (text) => text } = {}) {
  stopWatching?.();
  const host = document.getElementById("wallet-price");
  if (!host) return;
  let shown = "";
  let ready = false; // the account's own portfolios: after a switch the last one's are still here for a moment
  const paint = () => {
    const html = cardHtml();
    if (html !== shown) { shown = html; host.innerHTML = html; fitText(host); }
    if (worthEl && ready) worthEl.textContent = worthText(portfoliosWorthText()) || " ";
  };
  const stop = core.subscribe(() => { if (host.isConnected) paint(); else stop(); });
  stopWatching = stop;
  host.onclick = async () => {
    await core.loadStore();
    if (host.isConnected) showPriceScreen({ onBack, backLabel: "Wallet", screen: PRICE_SCREEN });
  };
  // the account and its currency first: either may have changed since
  core.loadStore().then(() => {
    if (!host.isConnected) return;
    ready = true;
    core.refreshPriceCard();
    paint();
  }).catch(() => { /* drawn again when the tab is */ });
}
