// Username Fees (K iOS 30eefd5b KachatFeeStatsView, K-Desktop a66a817 / 76e344e ui/kachat-market.js):
// what usernames have paid the network over the last 24 hours (K iOS 1de489f0), 7 days, 30 days and all
// time (KachatNamesRegistry.feeStats, and activityTotals for the 24 hours), in KAS and your currency. A name's price goes to Kaspa's miners as
// the transaction fee; K takes nothing. Opened by the stats button at the top left of Usernames.
//
// The indexer's own totals give 24 hours, 7 days and all time, a page or two of its activity the 30 days. A
// figure the source can't tell is shown as "–", never 0.

import { app, esc, render, $, ICONS, settings } from "./ui.js";
import { kachatRegistry } from "./kachat-names.js";
import { feeKasText, NO_FIGURE } from "./kachat-fee-text.js";
import { IS_TESTNET, KAS_UNIT } from "./net.js";
import { logWarn } from "./log.js";
import * as dock from "./dock.js";
import * as wallet from "./wallet.js";
import "./kachat-fees.css";

// chart.bar.xaxis
const STATS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3.5 20.5h17"/><path d="M6.5 17V12.5M11.5 17V6.5M16.5 17V9.5" stroke-width="2.6"/></svg>';
const REFRESH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.4 12.6A7.5 7.5 0 1 1 17 6.6"/><path d="M19.6 3.8v4.6H15"/></svg>';

const SCREEN = "kachat:fees";
// kept while the window is open: the last figures show at once, and a visit reads them again
const fees = { stats: null, failed: false, loading: false, price: null };

/** The stats button, top left of Usernames while the registry is live. */
export const feesButtonHtml = () => `<button class="icon plain accent kachat-fees-button" id="username-fees" aria-label="Username Fees" title="Username Fees">${STATS}</button>`;

const kasOrDash = (sompi) => (sompi == null ? NO_FIGURE : feeKasText(sompi, KAS_UNIT));
const fiatText = (sompi) => {
  if (IS_TESTNET || sompi == null) return "";
  const text = wallet.formatFiat(sompi, fees.price);
  return text ? `≈ ${text}` : "";
};

function bodyHtml() {
  const s = fees.stats;
  if (s) {
    const period = (title, sompi) => `
      <div class="km-card kachat-fees-period">
        <span class="kachat-fees-label">${esc(title)}</span>
        <strong class="kachat-fees-kas">${esc(kasOrDash(sompi))}</strong>
        <span class="kachat-fees-fiat">${esc(fiatText(sompi)) || "&nbsp;"}</span>
      </div>`;
    const allFiat = fiatText(s.total);
    return `
      <div class="km-card kachat-fees-all">
        <span class="accent kachat-fees-icon">${STATS}</span>
        <span class="kachat-fees-label">All Time</span>
        <strong class="kachat-fees-kas">${esc(kasOrDash(s.total))}</strong>
        ${allFiat ? `<span class="kachat-fees-fiat">${esc(allFiat)}</span>` : ""}
      </div>
      ${period("Last 24 Hours", s.last24h)}
      <div class="kachat-fees-periods">${period("Last 7 Days", s.last7d)}${period("Last 30 Days", s.last30d)}</div>
      <p class="muted small center-text kachat-fees-note">A username's price is paid to Kaspa miners as the network fee. K takes nothing.</p>`;
  }
  if (fees.failed) {
    return `
      <div class="kachat-fees-wait">
        <p class="muted">Couldn't load username fees.</p>
        <button id="fees-retry">Try Again</button>
      </div>`;
  }
  return '<div class="kachat-fees-wait"><span class="spinner" role="status" aria-label="Loading"></span></div>';
}

/** Redraws the figures in place, while the screen is the one on show. */
function paint() {
  if (app.dataset.screen !== SCREEN) return;
  const body = $("#fees-body");
  if (!body) return;
  body.innerHTML = bodyHtml();
  const retry = $("#fees-retry");
  if (retry) retry.onclick = load;
  const refresh = $("#fees-refresh");
  refresh.disabled = fees.loading;
  refresh.innerHTML = fees.loading ? '<span class="spinner small-spin"></span>' : REFRESH;
}

async function loadPrice() {
  if (IS_TESTNET) return;
  try {
    const entry = await wallet.price((await settings()).currency || "usd");
    if (entry?.price) fees.price = entry;
  } catch { /* KAS alone */ }
  paint();
}

async function load() {
  const registry = kachatRegistry();
  if (fees.loading || !registry) return;
  fees.loading = true;
  fees.failed = false;
  paint();
  loadPrice();
  try {
    const [stats, totals] = await Promise.all([registry.feeStats(), registry.activityTotals().catch(() => null)]);
    fees.stats = { ...stats, last24h: stats.last24h ?? totals?.fees?.last24h ?? null };
  } catch (error) {
    logWarn("[KaPay] username fees didn't load:", error?.message || error);
    // the figures shown stay; with none, Try Again
    fees.failed = !fees.stats;
  }
  fees.loading = false;
  paint();
}

/** Username Fees. `onBack`: where Back goes. */
export function showUsernameFees({ onBack }) {
  render(`
    <header class="navbar">
      <button class="nav-back" id="back" aria-label="Back">${ICONS.back}<span>Back</span></button>
      <div class="nav-title">Username Fees</div>
      <div class="nav-right bar-circles"><button class="bar-circle" id="fees-refresh" aria-label="Refresh" title="Refresh"></button></div>
    </header>
    <section class="km"><div class="kachat-fees" id="fees-body"></div></section>`, SCREEN);
  dock.remember(() => showUsernameFees({ onBack }));
  $("#back").onclick = onBack;
  $("#fees-refresh").onclick = load;
  paint();
  load();
}
