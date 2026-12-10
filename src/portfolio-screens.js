// The two chart screens - iOS PortfolioValueChartScreen, off the Portfolio page, and
// KasPriceChartScreen, off the Wallet tab's price card since K iOS a512e744 - and Compare Against, the
// panel their currency chip opens (K iOS 7e0a520b; a gear and a sheet of switches before). Each screen is drawn
// once and then updated region by region (header, chart, range buttons, cards), so a price landing
// never steals focus from the converter. Network Hashrate and its Mining Estimate left Portfolio
// for K's Explorer (K iOS 961fc05a), which the extension doesn't have.

import { app, esc, render, $ } from "./ui.js";
import * as dock from "./dock.js";
import * as core from "./portfolio-core.js";
import { mountAreaChart } from "./portfolio-charts.js";
import { SF, bindPullToRefresh, fitText } from "./portfolio-ui.js";
import { bindActionPanel } from "./action-panel.js";

const { market, store } = core;

function navBar(title, { backLabel = "Portfolio" } = {}) {
  return `
    <header class="navbar pf-navbar">
      <button class="nav-back" id="back" aria-label="${esc(backLabel)}">${SF.back()}<span>${esc(backLabel)}</span></button>
      <div class="nav-title">${esc(title)}</div>
    </header>`;
}

const RANGES = () => [["1D", 1], ["1W", 7], ["1M", 30], ["3M", 90], ["YTD", core.yearToDateDays()], ["1Y", 365], ["All", 0]];

// The range picked, by its position: YTD can equal 7, 30 or 90 days, and a cycle keyed by day count
// looped (K audit 2026-12-08-5 L32). Kept only while it's the range shown: the other chart screen may
// have moved it (-6 L38).
let pickedRangePos = null;

/** The position lit: the one picked while it's still the range shown, else the last with
 *  that day count, else All. */
export function rangePosition(ranges = RANGES(), days = market.rangeDays, picked = pickedRangePos) {
  if (Number.isInteger(picked) && picked >= 0 && picked < ranges.length && ranges[picked][1] === days) return picked;
  for (let i = ranges.length - 1; i >= 0; i -= 1) if (ranges[i][1] === days) return i;
  return ranges.length - 1;
}

/** The range switch: a row of buttons, every time frame in view (K iOS 74cfd3d8, owner 2026-12-09:
 *  Portfolio's two charts only; everywhere else in K a time switch is a cycle button). Keyed by
 *  position; the lit one clicked again asks for its range again, so a chart that didn't load can be
 *  retried (K audit 2026-12-08-6 L38). */
function rangePickerHtml() {
  const ranges = RANGES();
  const shown = rangePosition(ranges);
  return `<div class="pf-ranges" role="radiogroup" aria-label="Time period">${ranges.map(([label], i) =>
    `<button type="button" role="radio" data-range-pos="${i}" aria-checked="${i === shown}">${esc(label)}</button>`).join("")}</div>`;
}

function bindRangePicker(onChange) {
  for (const button of app.querySelectorAll("[data-range-pos]")) {
    button.onclick = () => {
      const pos = Number(button.dataset.rangePos);
      const range = RANGES()[pos];
      if (!range) return;
      pickedRangePos = pos;
      onChange();
      core.setRangeDays(range[1]);
    };
  }
}

/** The big number, which a click flips between the app's currency and the pair last picked, and beside
 *  it what it counts in (K iOS 7e0a520b ChartCurrencyChip): a click there opens Compare Against. */
function bigRowHtml(text) {
  return `<div class="pf-big-row"><button class="pf-big-btn" id="pf-flip" aria-label="Show in the other currency"><span class="pf-big" data-fit="0.6">${text}</span></button>
    <button type="button" class="pf-chip ${market.flipped ? "flipped" : ""}" id="pf-compare" aria-label="Compare Against" title="Compare Against">${esc(core.unitCode(core.chartUnit()))}${CHIP_CHEVRON}</button></div>`;
}
const CHIP_CHEVRON = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const pairIcon = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const PAIR_ICONS = {
  dollar: pairIcon('<path d="M12 3v18M16.5 7.5c-.8-1.3-2.5-2-4.5-2-2.6 0-4.2 1.3-4.2 3.1 0 4.3 8.9 2.3 8.9 6.9 0 1.9-1.8 3.1-4.7 3.1-2.2 0-3.9-.8-4.8-2.2"/>'),
  bitcoin: pairIcon('<path d="M7.5 5.5h6a3 3 0 0 1 0 6h-6m0 0h7a3.2 3.2 0 0 1 0 6.5h-7m0-12.5v12.5M10 3.5v2m3 0v-2m-3 15v2m3 0v-2"/>'),
  banknote: pairIcon('<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v5M18 9.5v5"/>'),
  chart: pairIcon('<path d="M3.5 3.5v17h17"/><path d="m7 15.5 4-4.5 3 3 6-7"/>'),
  metal: pairIcon('<path d="m4 19 2.5-6h11L20 19Z"/><path d="m8.5 13 1.8-5h3.4l1.8 5"/>'),
};
/** The app's currency's name ("US Dollar"). */
function currencyName() {
  if (store.currency === "btc") return "Bitcoin";
  try { return new Intl.DisplayNames(["en"], { type: "currency" }).of(store.currency.toUpperCase()) || store.currency.toUpperCase(); } catch { return store.currency.toUpperCase(); }
}
/** Compare Against (K iOS 7e0a520b, K-Desktop 0262306): the app's currency, bitcoin (US dollars when
 *  the app counts in bitcoin), VOO, gold and silver; the one shown is ticked. */
function bindCompare(onPick) {
  bindActionPanel($("#pf-compare"), {
    label: "Compare Against", below: true,
    items: () => {
      const btc = store.currency === "btc";
      const pair = (id, title, hint, icon) => ({ title, hint, icon, checked: market.flipped && store.chartPair === id, action: () => { onPick(); core.showChartIn(id); } });
      return [
        { title: currencyName(), icon: btc ? PAIR_ICONS.bitcoin : PAIR_ICONS.banknote, checked: !market.flipped, action: () => { onPick(); core.showChartIn(null); } },
        pair("bitcoin", btc ? "US Dollar" : "Bitcoin", btc ? "" : core.CHART_PAIRS.bitcoin.subtitle, btc ? PAIR_ICONS.dollar : PAIR_ICONS.bitcoin),
        ...["voo", "gold", "silver"].map((id) => pair(id, core.CHART_PAIRS[id].title, core.CHART_PAIRS[id].subtitle, id === "voo" ? PAIR_ICONS.chart : PAIR_ICONS.metal)),
      ];
    },
  });
}

/** ChartRangeSummary: "start → end" over the return across the two points. */
function rangeSummaryHtml(range, valueText, sameDayFormat) {
  const start = range.start; const end = range.end;
  const amount = end[1] - start[1];
  const up = amount >= 0;
  const sameDay = new Date(start[0]).toDateString() === new Date(end[0]).toDateString();
  const fmt = (ms) => new Date(ms).toLocaleString(undefined, sameDay ? sameDayFormat : { month: "short", day: "numeric", year: "numeric" });
  const percent = start[1] !== 0 ? `<span class="strong">${Math.abs((amount / Math.abs(start[1])) * 100).toFixed(2)}%</span>` : "";
  return `
    <div class="pf-range-sum">
      <div class="muted pf-sub">${esc(fmt(start[0]))} ${SF.arrowRight()} ${esc(fmt(end[0]))}</div>
      <div class="pf-range-change ${up ? "up" : "down"}">${up ? SF.arrowUpRight() : SF.arrowDownRight()}${percent}<span>(${up ? "+" : "-"}${esc(valueText(Math.abs(amount)))})</span></div>
    </div>`;
}

let chartHandle = null;
function mountChart(points, opts) {
  chartHandle?.destroy();
  chartHandle = mountAreaChart($("#pf-chart"), points, opts);
}

/** Preserves the scroller's position across a region update. */
function keepScroll(fn) {
  const scroller = $("#pf-scroll");
  const top = scroller?.scrollTop || 0;
  fn();
  if (scroller) scroller.scrollTop = top;
}

function spinnerBox(height) {
  return `<div class="pf-chart-empty" style="height:${height}px"><span class="spinner"></span></div>`;
}

// =================================================================================================
// KAS Price
// =================================================================================================

const converter = { kasText: "1", fiatText: "", editing: "kas" };

/** Kaspa's price chart. It left Portfolio for the Wallet tab (K iOS a512e744): `screen` is the name it
 *  shows under, which decides the dock tab it belongs to, and `backLabel` where Back goes. */
export function showPriceScreen({ onBack, backLabel = "Portfolio", screen = "portfolio:price" }) {
  const state = { scrubbed: null, range: null };
  render(`
    ${navBar("KAS Price", { backLabel })}
    <div class="pf-scroll pf-pad" id="pf-scroll">
      <div class="pf-ptr" id="pf-ptr"><span class="spinner small-spin"></span></div>
      <div class="pf-chart-head" id="pf-head"></div>
      <div class="pf-chart" id="pf-chart-box"></div>
      <div id="pf-ranges"></div>
      <div class="pf-glass pf-card pf-converter">
        <div class="pf-card-title">Converter</div>
        <label class="pf-conv-row"><span class="pf-conv-label">KAS</span><input id="pf-conv-kas" inputmode="decimal" placeholder="0" autocomplete="off" /><span class="pf-conv-trail">KAS</span></label>
        <label class="pf-conv-row"><span class="pf-conv-label" id="pf-conv-code"></span><input id="pf-conv-fiat" inputmode="decimal" placeholder="0" autocomplete="off" /><span class="pf-conv-trail" id="pf-conv-symbol"></span></label>
        <div class="muted pf-caption" id="pf-conv-rate"></div>
      </div>
      <div id="pf-stats"></div>
    </div>`, screen);
  // Coming back to this tab re-reads the account and currency first (either may have changed).
  dock.remember(async () => { await core.loadStore(); showPriceScreen({ onBack, backLabel, screen }); });
  const root = $("#pf-scroll");
  $("#back").onclick = () => { unsubscribe(); onBack(); };
  bindPullToRefresh($("#pf-scroll"), $("#pf-ptr"), () => core.pullRefresh());

  const flip = () => {
    if (!core.canFlip()) return;
    state.scrubbed = null; state.range = null;
    core.flipChart();
  };

  const paintHead = () => {
    const unit = core.chartUnit();
    const current = state.scrubbed ? state.scrubbed[1] : core.chartCurrentPrice();
    const change = core.rangeChange(core.chartPriceHistory());
    $("#pf-head").innerHTML = `
      <div class="pf-ch-title"><img src="icons/kaspa-logo.png" alt="" class="pf-logo30" /><span>Kaspa</span></div>
      ${state.scrubbed ? `<div class="muted pf-sub">${esc(new Date(state.scrubbed[0]).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }))}</div>` : ""}
      ${state.range ? rangeSummaryHtml(state.range, (v) => core.priceIn(v, unit), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
      ${bigRowHtml(current != null ? esc(core.priceIn(current, unit)) : "—")}
      ${!state.scrubbed && !state.range && change ? `
        <div class="pf-change-line ${change.amount >= 0 ? "up" : "down"}">${change.amount >= 0 ? SF.arrowUp(12) : SF.arrowDown(12)}<span class="strong">${Math.abs(change.percent).toFixed(2)}%</span><span class="pf-range-label">${esc(core.rangeLabel(market.rangeDays))}</span></div>` : ""}`;
    $("#pf-flip").onclick = flip;
    bindCompare(() => { state.scrubbed = null; state.range = null; });
    fitText($("#pf-head"));
  };

  const paintChart = () => {
    const points = core.chartPriceHistory();
    const box = $("#pf-chart-box");
    if (points.length >= 2) {
      box.innerHTML = '<div class="pf-chart-host" id="pf-chart" style="height:260px"></div>';
      mountChart(points, {
        preciseAxis: market.flipped,
        onScrub: (p) => { state.scrubbed = p; paintHead(); },
        onRange: (r) => { state.range = r; paintHead(); },
      });
    } else {
      chartHandle?.destroy();
      box.innerHTML = spinnerBox(260);
    }
  };

  const paintRanges = () => {
    $("#pf-ranges").innerHTML = rangePickerHtml();
    bindRangePicker(() => { state.scrubbed = null; state.range = null; });
  };

  const paintStats = () => {
    const rank = market.rank; const cap = market.marketCap;
    $("#pf-stats").innerHTML = rank != null || cap != null ? `
      <div class="pf-glass pf-card pf-stats-card">
        ${rank != null ? `<div class="pf-kv"><span class="muted">Rank</span><span class="strong">#${rank}</span></div>` : ""}
        ${rank != null && cap != null ? '<div class="pf-divider"></div>' : ""}
        ${cap != null ? `<div class="pf-kv"><span class="muted">Market Cap</span><span class="strong">${esc(core.compactCurrency(cap))}</span></div>` : ""}
      </div>` : "";
  };

  // --- converter (KasConverterCard): only the field being typed in drives ---------------------
  const kasInput = $("#pf-conv-kas");
  const fiatInput = $("#pf-conv-fiat");
  const convFormat = (value) => core.groupedFromCanonical(core.trimmedTwo(value));
  const rate = () => (market.price?.price > 0 ? market.price.price : null);
  const recompute = (from) => {
    const r = rate();
    if (!r) return;
    if (from === "kas") {
      const value = core.inputValue(converter.kasText);
      converter.fiatText = value != null ? convFormat(value * r) : "";
      fiatInput.value = converter.fiatText;
    } else {
      const value = core.inputValue(converter.fiatText);
      converter.kasText = value != null ? convFormat(value / r) : "";
      kasInput.value = converter.kasText;
    }
  };
  const paintConverter = () => {
    $("#pf-conv-code").textContent = store.currency.toUpperCase();
    $("#pf-conv-symbol").textContent = core.currencySymbol();
    const r = rate();
    $("#pf-conv-rate").textContent = r ? `1 KAS = ${core.currencySymbol()}${convFormat(r)}` : "Waiting for a price...";
    if (document.activeElement !== kasInput) kasInput.value = converter.kasText;
    if (document.activeElement !== fiatInput) fiatInput.value = converter.fiatText;
    recompute(converter.editing);
  };
  for (const [input, field] of [[kasInput, "kas"], [fiatInput, "fiat"]]) {
    input.oninput = () => {
      core.regroupField(input);
      converter[field === "kas" ? "kasText" : "fiatText"] = input.value;
      converter.editing = field;
      recompute(field);
    };
  }

  const paintAll = () => keepScroll(() => { paintHead(); paintChart(); paintRanges(); paintStats(); paintConverter(); });
  const unsubscribe = core.subscribe((kind) => {
    if (!root.isConnected) { unsubscribe(); return; }
    if (kind === "price") keepScroll(() => { paintHead(); paintStats(); paintConverter(); });
    else if (kind === "history" || kind === "pair") {
      if (kind === "pair") { state.scrubbed = null; state.range = null; }
      keepScroll(() => { paintHead(); paintChart(); paintRanges(); });
    }
  });
  paintAll();
  core.refreshSpotPriceIfStale();
  // a range whose chart didn't load is asked for again each time this shows (K audit 2026-12-08-6 L38)
  core.ensureHistory(market.rangeDays);
  if (market.flipped) core.ensureAltSeries();
}

// =================================================================================================
// Value Over Time
// =================================================================================================

export function showValueScreen({ onBack }) {
  const state = { scrubbed: null, range: null };
  render(`
    ${navBar("Value Over Time")}
    <div class="pf-scroll pf-pad" id="pf-scroll">
      <div class="pf-ptr" id="pf-ptr"><span class="spinner small-spin"></span></div>
      <div class="pf-chart-head" id="pf-head"></div>
      <div class="pf-chart" id="pf-chart-box"></div>
      <div id="pf-ranges"></div>
      <div id="pf-stats"></div>
    </div>`, "portfolio:value");
  // Coming back to this tab re-reads the account and currency first (either may have changed).
  dock.remember(async () => { await core.loadStore(); showValueScreen({ onBack }); });
  const root = $("#pf-scroll");
  $("#back").onclick = () => { unsubscribe(); onBack(); };
  bindPullToRefresh($("#pf-scroll"), $("#pf-ptr"), () => core.pullRefresh());

  const hidden = () => store.valuesHidden;
  const money = (v) => (hidden() ? core.MASKED : core.currency(v));
  const chartMoney = (v) => (hidden() ? core.MASKED : core.amountIn(v, core.chartUnit()));
  const flip = () => {
    if (!core.canFlip()) return;
    state.scrubbed = null; state.range = null;
    core.flipChart();
  };

  const paintHead = () => {
    const history = core.chartValueHistory();
    const change = core.rangeChange(history);
    const current = state.scrubbed ? state.scrubbed[1] : core.chartCurrentValue();
    const unit = core.chartUnit();
    $("#pf-head").innerHTML = `
      <div class="pf-ch-title"><span>Portfolio Value</span></div>
      ${state.scrubbed ? `<div class="muted pf-sub">${esc(new Date(state.scrubbed[0]).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }))}</div>` : ""}
      ${state.range ? rangeSummaryHtml(state.range, chartMoney, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
      ${bigRowHtml(current != null ? esc(chartMoney(current)) : "—")}
      ${!state.scrubbed && !state.range && change ? `
        <div class="pf-change-line ${change.amount >= 0 ? "up" : "down"}">${change.amount >= 0 ? SF.arrowUpRight() : SF.arrowDownRight()}<span class="strong">${hidden()
          ? `${Math.abs(change.percent).toFixed(2)}%`
          : `${esc(core.amountIn(Math.abs(change.amount), unit))} (${Math.abs(change.percent).toFixed(2)}%)`}</span><span class="pf-range-label">${esc(core.rangeLabel(market.rangeDays))}</span></div>` : ""}`;
    $("#pf-flip").onclick = flip;
    bindCompare(() => { state.scrubbed = null; state.range = null; });
    fitText($("#pf-head"));
  };

  const paintChart = () => {
    const points = core.chartValueHistory();
    const box = $("#pf-chart-box");
    if (points.length >= 2) {
      box.innerHTML = '<div class="pf-chart-host" id="pf-chart" style="height:240px"></div>';
      mountChart(points, {
        hideValues: hidden(),
        preciseAxis: market.flipped,
        onScrub: (p) => { state.scrubbed = p; paintHead(); },
        onRange: (r) => { state.range = r; paintHead(); },
      });
    } else {
      chartHandle?.destroy();
      box.innerHTML = market.flipped && core.baseValueHistory().length >= 2
        ? spinnerBox(240)
        : '<div class="pf-chart-empty muted" style="height:240px">Not enough history yet - check back after a few days of activity.</div>';
    }
  };

  const paintRanges = () => {
    $("#pf-ranges").innerHTML = rangePickerHtml();
    bindRangePicker(() => { state.scrubbed = null; state.range = null; });
  };

  // Rows in another currency (K e0ecf6ec): the figures built from what was paid would add two
  // currencies together, so they read "—" with a note under them; Holdings and Current Value stay.
  // "+"/colour and the percent only as they show once rounded (no "-0.0%").
  const paintStats = () => {
    const s = core.summaryFor();
    const mixed = Boolean(s.fiatCurrencyMismatch);
    // rows still waiting for a price count as nothing paid: no P&L from that, but a note (audit
    // 2026-12-05 P4)
    const pending = s.pendingPriceCount || 0;
    const dash = core.MIXED_CURRENCY_DASH;
    const row = (label, value, cls = "") => `<div class="pf-stat-row"><span class="muted">${esc(label)}</span><span class="pf-stat-value ${cls}">${esc(value)}</span></div>`;
    const shown = s.totalPL == null ? 0 : core.displayed(s.totalPL);
    const percent = s.totalPL == null ? "" : `${core.percentFixed(s.totalPLPercent, 1)}%`;
    $("#pf-stats").innerHTML = `
      <div class="pf-glass pf-stats">
        ${row("Holdings", hidden() ? `${core.MASKED} KAS` : core.kas(s.holdingsKas))}
        ${row("Current Value", money(s.currentValue))}
        ${row("Total Invested", mixed ? dash : money(s.totalInvested))}
        ${s.totalPL == null || mixed || pending > 0
          ? row("Total P&L", "—")
          : row("Total P&L", hidden() ? percent : `${core.currency(s.totalPL)} (${percent})`, shown === 0 ? "" : shown > 0 ? "up" : "down")}
        ${s.averageBuyPrice != null ? row("Avg. Buy Price", mixed ? dash : core.price(s.averageBuyPrice)) : ""}
        ${mixed ? `<div class="pf-stat-row"><span class="muted pf-caption">${esc(core.MIXED_CURRENCY_NOTE)}</span></div>` : ""}
        ${pending > 0 ? `<div class="pf-stat-row"><span class="muted pf-caption">${esc(core.pendingPriceNote(pending))}</span></div>` : ""}
      </div>`;
  };

  const paintAll = () => keepScroll(() => { paintHead(); paintChart(); paintRanges(); paintStats(); });
  const unsubscribe = core.subscribe((kind) => {
    if (!root.isConnected) { unsubscribe(); return; }
    if (kind === "pair") { state.scrubbed = null; state.range = null; }
    paintAll();
  });
  paintAll();
  core.refreshSpotPriceIfStale();
  // a range whose chart didn't load is asked for again each time this shows (K audit 2026-12-08-6 L38)
  core.ensureHistory(market.rangeDays);
  if (market.flipped) core.ensureAltSeries();
}
