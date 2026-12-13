// Kaspa's price for the Wallet's price card and its chart: the price pipeline, the chart's pairs
// (Compare Against) and how its figures are written (K iOS CoinGeckoService / MarketPairService,
// PortfolioViewModel's price pipeline and PortfolioFormat). It came out of portfolio-core.js when
// Portfolio left the extension (owner, 2026-12-13); the portfolios' ledger went with Portfolio.
//
// Prices go through the desktop engine (CoinGecko, Gate.io behind it, Yahoo for VOO / gold / silver),
// which keeps its own localStorage caches - the extension page's localStorage is per extension, so the
// caches survive closing the popup.

import { getLocal, setLocal } from "./browser.js";
import { settings } from "./ui.js";
import {
  fetchKasPrice, peekKasPrice, fetchKasPriceHistory, peekKasPriceHistory, fetchKasMarketStats,
  baseDaysFor, cutPoints, yearToDateDays, CHART_PAIRS, fetchMarketPairHistory, dividePoints,
} from "../shared/engine/prices.js";
import { displayedFiat, percentFixed, bitcoinText, moneyText, priceText, compactMoneyText } from "./price-format.js";

export { yearToDateDays, CHART_PAIRS, percentFixed };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// iOS kachat_chart_pair: the pair last picked (bitcoin to start with); the key from Portfolio's time
const PAIR_KEY = "kachat.portfolio.chartPair";

// --- listeners: the screens repaint when data or prices change ----------------------------------

const listeners = new Set();
/** fn(kind) - kind is "data", "price", "history" or "pair". Returns an unsubscribe. */
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(kind) { for (const fn of [...listeners]) { try { fn(kind); } catch (error) { console.warn("[Price]", error); } } }

// =================================================================================================
// The currency and the pair
// =================================================================================================

export const store = {
  currency: "usd",
  chartPair: "bitcoin",
  loaded: false,
};

/** Reads the currency the app counts in and the pair last picked. Cheap enough to call on every
 *  visit; a currency switch resets the price caches. */
export async function loadStore() {
  const currency = String((await settings()).currency || "usd").toLowerCase();
  const currencyChanged = store.loaded && currency !== store.currency;
  store.currency = currency;
  const pair = await getLocal(PAIR_KEY);
  // always one: "none" was the gear's, which went (K iOS 7e0a520b)
  store.chartPair = CHART_PAIRS[pair] ? pair : "bitcoin";
  store.loaded = true;
  if (currencyChanged) onCurrencyChanged();
  return { currencyChanged };
}

// =================================================================================================
// Math
// =================================================================================================

export function rangeChange(points) {
  if (!points || points.length < 2) return null;
  const first = points[0][1];
  const last = points[points.length - 1][1];
  // from nothing there is no percentage: "0.00%" with an up arrow said nothing had changed (K iOS
  // 345a03c3, audit 2026-12-03 L19; K-Desktop 48c3a4f)
  if (!Number.isFinite(first) || !Number.isFinite(last) || !(first > 0)) return null;
  const amount = last - first;
  return { amount, percent: (amount / first) * 100 };
}

/** Caps a series at 288 points: 144 buckets keeping each one's min and max, plus the true ends. */
export function downsample(points, maxPoints = 288) {
  if (!points || points.length <= maxPoints) return points || [];
  const buckets = maxPoints / 2;
  const size = (points.length - 2) / buckets;
  const out = [points[0]];
  for (let b = 0; b < buckets; b += 1) {
    const start = 1 + Math.floor(b * size);
    const end = Math.min(points.length - 1, 1 + Math.floor((b + 1) * size));
    if (end <= start) continue;
    let min = start; let max = start;
    for (let i = start; i < end; i += 1) {
      if (points[i][1] < points[min][1]) min = i;
      if (points[i][1] > points[max][1]) max = i;
    }
    if (min === max) out.push(points[min]);
    else if (min < max) out.push(points[min], points[max]);
    else out.push(points[max], points[min]);
  }
  out.push(points[points.length - 1]);
  return out;
}

// =================================================================================================
// Formatting (PortfolioFormat)
// =================================================================================================

const symbolCache = {};
export function currencySymbol(code = store.currency) {
  const cur = String(code || "usd").toLowerCase();
  if (cur === "btc") return "₿";
  if (symbolCache[cur]) return symbolCache[cur];
  let symbol = cur.toUpperCase();
  try {
    symbol = new Intl.NumberFormat(undefined, { style: "currency", currency: cur.toUpperCase() })
      .formatToParts(0).find((part) => part.type === "currency")?.value || symbol;
  } catch { /* unknown code: the code itself */ }
  symbolCache[cur] = symbol;
  return symbol;
}

const fixed = (value, decimals) => Number(value).toFixed(decimals);

// The sign after rounding, and the yen, won and rupiah in whole units (K e0ecf6ec, K-Desktop
// caf31b5 / 53c3faa): price-format.js has the figures.
export function bitcoin(value) { return bitcoinText(value); }

/** Sign, symbol, grouped decimals: -$1,234.56, ¥1,235 (bitcoin: eight decimals). */
export function currency(value, code = store.currency) {
  // not known (no price yet): a dash, never a made-up zero
  if (value == null || !Number.isFinite(value)) return "—";
  return moneyText(value, code, currencySymbol(code));
}

/** Per-KAS price: five decimals under 1, else the currency's own, no grouping. */
export function price(value, code = store.currency) {
  return priceText(value, code, currencySymbol(code));
}

/** The figure `currency` shows, for its colour and "+": rounding to nothing is neither. */
export function displayed(value, code = store.currency) { return displayedFiat(value, code); }

export function pairAmount(value, pair) {
  if (pair === "bitcoin") return bitcoin(value);
  const magnitude = Math.abs(value);
  let decimals = 4;
  if (magnitude > 0 && magnitude < 0.001) decimals = Math.min(12, Math.max(4, Math.ceil(-Math.log10(magnitude)) + 3));
  const suffix = pair === "voo" ? " VOO" : " oz";
  const text = fixed(magnitude, decimals);
  return `${value < 0 && /[1-9]/.test(text) ? "-" : ""}${text}${suffix}`;
}

export function compactCurrency(value, code = store.currency) {
  return compactMoneyText(value, code, currencySymbol(code));
}

/** A chart unit: { kind: "currency", code } or { kind: "pair", pair }. */
export function unitCode(unit) { return unit.kind === "currency" ? unit.code.toUpperCase() : CHART_PAIRS[unit.pair].code; }
export function priceIn(value, unit) { return unit.kind === "currency" ? price(value, unit.code) : pairAmount(value, unit.pair); }
export function amountIn(value, unit) { return unit.kind === "currency" ? currency(value, unit.code) : pairAmount(value, unit.pair); }

export function percentText(value) { return `${fixed(Math.abs(value), 2)}%`; }

/** "%.8f" (or maxDecimals) with trailing zeros trimmed down to two decimals. */
export function trimmedTwo(value, maxDecimals = 8) {
  let text = Number(value).toFixed(maxDecimals);
  while (text.endsWith("0") && (text.split(".")[1] || "").length > 2) text = text.slice(0, -1);
  return text;
}

// --- number input (the converter: PortfolioNumber.parse, DecimalInputFormat) -----------------------------------

/** Digits of any script as ASCII ("٣", "۳", "३" -> "3"), and the Arabic decimal and group signs as
 *  "." and "," (KaPay iOS 5848fb0 PortfolioNumber.parse). */
export function asciiDigits(text) {
  return String(text ?? "")
    .replace(/\p{Nd}/gu, (d) => {
      // Unicode keeps every script's digits as runs of ten, 0 to 9 (some runs back to back): the
      // value is the distance from the start of the run of digits, modulo ten
      const code = d.codePointAt(0);
      let start = code;
      while (start > 0 && /\p{Nd}/u.test(String.fromCodePoint(start - 1))) start -= 1;
      return String((code - start) % 10);
    })
    .replace(/\u066B/g, ".")
    .replace(/\u066C/g, ",");
}

const SEPARATORS = (() => {
  try {
    const parts = new Intl.NumberFormat(undefined).formatToParts(1234.5);
    return { group: parts.find((p) => p.type === "group")?.value || ",", decimal: parts.find((p) => p.type === "decimal")?.value || "." };
  } catch { return { group: ",", decimal: "." }; }
})();

export function groupedInput(text) {
  const { group, decimal } = SEPARATORS;
  const normalized = String(text ?? "").split(group).join("");
  const index = normalized.indexOf(decimal);
  const whole = index >= 0 ? normalized.slice(0, index) : normalized;
  const fraction = index >= 0 ? normalized.slice(index + 1) : null;
  const digits = whole.replace(/\D/g, "");
  if (!digits) return normalized;
  let formatted;
  try { formatted = BigInt(digits).toLocaleString(undefined); } catch { formatted = digits; }
  if (fraction !== null) return `${formatted}${decimal}${fraction}`;
  return normalized.endsWith(decimal) ? `${formatted}${decimal}` : formatted;
}

export function groupedFromCanonical(text) {
  return groupedInput(String(text ?? "").replace(".", SEPARATORS.decimal));
}

export function inputValue(text) {
  const { group, decimal } = SEPARATORS;
  const bare = asciiDigits(text).split(group).join("").replace(decimal, ".").replace(",", ".");
  if (!bare.trim()) return null;
  const value = Number(bare);
  return Number.isFinite(value) ? value : null;
}

/** Rewrites a field grouped while keeping the caret on the same digit. */
export function regroupField(input) {
  const before = input.value;
  const caret = input.selectionStart ?? before.length;
  const digitsBefore = before.slice(0, caret).replace(/\D/g, "").length;
  const after = groupedInput(before);
  if (after === before) return false;
  input.value = after;
  let pos = 0; let seen = 0;
  while (pos < after.length && seen < digitsBefore) { if (/\d/.test(after[pos])) seen += 1; pos += 1; }
  try { input.setSelectionRange(pos, pos); } catch { /* not a text field */ }
  return true;
}

// =================================================================================================
// Prices (PortfolioViewModel's price pipeline)
// =================================================================================================

export const market = {
  price: null,            // { price, change24h, fetchedAt } in store.currency
  marketCap: null,
  rank: null,
  rangeDays: 1,           // 1D by default, not persisted (quirk 7)
  baseCache: {},          // base days -> raw points, this session, this currency
  sevenDay: [],           // the cards' 7-day series (downsampled)
  flipped: false,
  altPrice: null,
  altCache: {},           // `${unitKey}:${base}` -> raw points
  altPriceAt: 0,
  epoch: 0,
};

const HISTORY_TTL = 10 * 60_000;
const SPOT_STALE = 5 * 60_000;

function onCurrencyChanged() {
  market.epoch += 1;
  market.flipped = false;
  market.price = peekKasPrice(store.currency);
  market.marketCap = null;
  market.rank = null;
  market.baseCache = {};
  market.sevenDay = [];
  market.altCache = {};
  market.altPrice = null;
  refreshPrice();
}

export const rangeLabel = (days) => {
  if (days === 0) return "All";
  if (days === 1) return "24h";
  const ytd = yearToDateDays();
  if (days === ytd) return "YTD";
  if (days === 7) return "1W";
  if (days === 30) return "1M";
  if (days === 90) return "3M";
  if (days === 365) return "1Y";
  return `${days}d`;
};

/** The price series the selected range draws (app currency), cut from its base and thinned. */
export function priceHistory(days = market.rangeDays) {
  const base = market.baseCache[baseDaysFor(days)];
  return base ? downsample(cutPoints(base, days)) : [];
}

/** Paints the persisted spot price first (iOS restores kachat_kas_price_<cur>), then refreshes. */
export function primeFromCache() {
  if (!market.price) market.price = peekKasPrice(store.currency);
}

let spotRetry = null;
// one fetch in flight per currency: a shared one handed the old currency's figure to a refresh in
// the new one after a switch (audit 2026-12-05 P2)
const spotFetching = new Map();
/** The spot price, market stats, the selected range (forced), the 7-day series and the pair. */
export async function refreshPrice({ force = true } = {}) {
  const epoch = market.epoch;
  const cur = store.currency;
  if (!spotFetching.has(cur)) {
    spotFetching.set(cur, fetchKasPrice({ currency: cur, force: true }).finally(() => { spotFetching.delete(cur); }));
  }
  const before = market.price?.fetchedAt || 0;
  const result = await spotFetching.get(cur);
  if (epoch !== market.epoch || cur !== store.currency) return;
  if (result && result.fetchedAt > before) {
    market.price = result;
    clearTimeout(spotRetry?.timer);
    spotRetry = null;
    emit("price");
  } else {
    scheduleSpotRetry();
  }
  fetchKasMarketStats({ currency: cur, force }).then((stats) => {
    if (epoch !== market.epoch || !stats) return;
    market.marketCap = stats.marketCap ?? null;
    market.rank = stats.rank ?? null;
    emit("price");
  });
  ensureHistory(market.rangeDays, { force });
  ensureSevenDay();
  if (market.flipped) ensureAltSeries({ force });
}

function scheduleSpotRetry() {
  const delays = [3, 8, 20, 45, 90, 180];
  const attempt = spotRetry ? spotRetry.attempt + 1 : 0;
  if (attempt >= delays.length) return;
  clearTimeout(spotRetry?.timer);
  spotRetry = { attempt, timer: setTimeout(() => { refreshSpotOnly(); }, delays[attempt] * 1000) };
}

async function refreshSpotOnly() {
  const epoch = market.epoch;
  const before = market.price?.fetchedAt || 0;
  const result = await fetchKasPrice({ currency: store.currency, force: true });
  if (epoch !== market.epoch) return;
  if (result && result.fetchedAt > before) { market.price = result; spotRetry = null; emit("price"); }
  else scheduleSpotRetry();
}

/** On appear / foreground: refetch when the price is missing or older than five minutes. */
export function refreshSpotPriceIfStale() {
  primeFromCache();
  if (!market.price || Date.now() - (market.price.fetchedAt || 0) > SPOT_STALE) refreshPrice({ force: false });
  else {
    // Still fresh: the ranges and cards may need their series (first visit this session).
    ensureHistory(market.rangeDays);
    ensureSevenDay();
    const epoch = market.epoch;
    if (market.rank == null) fetchKasMarketStats({ currency: store.currency }).then((stats) => {
      // a currency changed meanwhile: these are the old one's (KaPay iOS 5848fb0)
      if (!stats || epoch !== market.epoch) return;
      market.marketCap = stats.marketCap ?? null; market.rank = stats.rank ?? null; emit("price");
    });
  }
}

/** The Wallet's price card (K iOS a512e744 refreshChartIfStale): the price again when it's missing or
 *  older than five minutes, and the line of the range its chart is on. Nothing else is fetched: the
 *  Wallet opens with every popup. */
let cardRefresh = null;
export function refreshPriceCard() {
  primeFromCache();
  if (!cardRefresh && (!market.price || Date.now() - (market.price.fetchedAt || 0) > SPOT_STALE)) {
    cardRefresh = refreshSpotOnly().catch(() => {}).finally(() => { cardRefresh = null; });
  }
  ensureHistory(market.rangeDays);
}

/** Pull to refresh (refreshPriceAsync): every range cache dropped, then everything refetched. */
export async function pullRefresh() {
  market.baseCache = {};
  market.altCache = {};
  await refreshPrice({ force: true });
}

const inFlight = {};
/** Stale-while-refresh for the base a range is cut from (fetchPriceHistory). */
export function ensureHistory(days, { force = false } = {}) {
  const base = baseDaysFor(days);
  const cur = store.currency;
  const epoch = market.epoch;
  if (!force && market.baseCache[base]) return;
  const persisted = peekKasPriceHistory(base, cur);
  if (persisted && !market.baseCache[base]) {
    market.baseCache[base] = persisted.points;
    if (base === 90) deriveSevenDay();
    emit("history");
    if (!force && Date.now() - persisted.fetchedAt < HISTORY_TTL) return;
  }
  const key = `${cur}:${base}`;
  if (inFlight[key]) return;
  inFlight[key] = (async () => {
    for (const [attempt, delay] of [0, 4000, 12000, 30000].entries()) {
      if (delay) await sleep(delay);
      if (epoch !== market.epoch) return;
      // Retries continue only while that base is still the one on screen.
      if (attempt > 0 && baseDaysFor(market.rangeDays) !== base) return;
      const started = Date.now();
      const points = await fetchKasPriceHistory(base, { currency: cur, force: true });
      if (epoch !== market.epoch) return;
      const fresh = peekKasPriceHistory(base, cur);
      if (points.length && fresh && fresh.fetchedAt >= started) {
        market.baseCache[base] = points;
        if (base === 90) deriveSevenDay();
        emit("history");
        return;
      }
    }
  })().finally(() => { delete inFlight[key]; });
}

function deriveSevenDay() {
  const base = market.baseCache[90];
  if (!base?.length) return;
  market.sevenDay = downsample(cutPoints(base, 7));
}

let sevenDayInFlight = null;
/** The cards' 7-day series: the 90-day base when it is here, else days=7 (retries 1.5/6/15/40 s). */
export function ensureSevenDay() {
  if (market.baseCache[90]) { deriveSevenDay(); return; }
  const persisted = peekKasPriceHistory(7, store.currency);
  if (persisted && !market.sevenDay.length) {
    market.sevenDay = downsample(persisted.points);
    emit("history");
    if (Date.now() - persisted.fetchedAt < HISTORY_TTL) return;
  }
  if (sevenDayInFlight) return;
  const epoch = market.epoch;
  const cur = store.currency;
  sevenDayInFlight = (async () => {
    for (const delay of [0, 1500, 6000, 15000, 40000]) {
      if (delay) await sleep(delay);
      if (epoch !== market.epoch || market.baseCache[90]) return;
      const started = Date.now();
      const points = await fetchKasPriceHistory(7, { currency: cur, force: true });
      const fresh = peekKasPriceHistory(7, cur);
      if (epoch !== market.epoch) return;
      if (points.length && fresh && fresh.fetchedAt >= started) {
        market.sevenDay = downsample(points);
        emit("history");
        return;
      }
    }
  })().finally(() => { sevenDayInFlight = null; });
}

export function setRangeDays(days) {
  market.rangeDays = days;
  ensureHistory(days);
  if (market.flipped) ensureAltSeries();
  emit("history");
}

// --- chart pair flip --------------------------------------------------------------------------

/** What a flip shows: the pair last picked in Compare Against - bitcoin (USD when the app counts in
 *  bitcoin), or VOO / gold / silver. */
export function alternateUnit() {
  const pair = CHART_PAIRS[store.chartPair] ? store.chartPair : "bitcoin";
  if (pair === "bitcoin") return { kind: "currency", code: store.currency === "btc" ? "usd" : "btc" };
  return { kind: "pair", pair };
}
export const canFlip = () => alternateUnit() != null;
export function chartUnit() {
  return (market.flipped ? alternateUnit() : null) || { kind: "currency", code: store.currency };
}
const unitKey = (unit) => (unit.kind === "currency" ? `cur-${unit.code}` : `pair-${unit.pair}`);

export function chartPriceHistory(days = market.rangeDays) {
  if (market.flipped && canFlip()) {
    const raw = market.altCache[`${unitKey(alternateUnit())}:${baseDaysFor(days)}`];
    return raw ? downsample(cutPoints(raw, days)) : [];
  }
  return priceHistory(days);
}
export function chartCurrentPrice() {
  if (!(market.flipped && canFlip())) return market.price?.price ?? null;
  // the pair's live price, else the newest point of its series: the chart was drawn while the price
  // read kept failing (CoinGecko's rate limit), and the big number sat on "—" (K iOS bf7867f7)
  if (market.altPrice != null) return market.altPrice;
  const series = market.altCache[`${unitKey(alternateUnit())}:${baseDaysFor(market.rangeDays)}`];
  return series?.length ? series[series.length - 1][1] : null;
}

export function flipChart() {
  if (!canFlip()) return;
  market.flipped = !market.flipped;
  if (market.flipped) ensureAltSeries();
  emit("pair");
}

/** Picked in Compare Against (K iOS 7e0a520b PortfolioViewModel.showChart(in:)): the chart in that
 *  pair, remembered for the number's flip, or null for the app's own currency. */
export async function showChartIn(pair) {
  if (!pair || !CHART_PAIRS[pair]) {
    if (market.flipped) { market.flipped = false; emit("pair"); }
    return;
  }
  if (pair !== store.chartPair) {
    store.chartPair = pair;
    market.altPrice = null;
    await setLocal(PAIR_KEY, pair);
  }
  market.flipped = true;
  ensureAltSeries();
  emit("pair");
}

const altInFlight = {};
/** The flipped series and its latest price (iOS loadAlternateSeries). */
export function ensureAltSeries({ force = false } = {}) {
  const unit = alternateUnit();
  if (!unit) return;
  const base = baseDaysFor(market.rangeDays);
  const key = `${unitKey(unit)}:${base}`;
  const epoch = market.epoch;
  const needPrice = force || market.altPrice == null || Date.now() - market.altPriceAt > SPOT_STALE;
  if (!force && market.altCache[key] && !needPrice) return;
  if (altInFlight[key]) return;
  altInFlight[key] = (async () => {
    const delays = [0, 4000, 12000, 30000];
    for (const [attempt, delay] of delays.entries()) {
      if (delay) await sleep(delay);
      if (epoch !== market.epoch || unitKey(alternateUnit() || {}) !== unitKey(unit)) return;
      let points = [];
      let latest = null;
      if (unit.kind === "currency") {
        const [history, spot] = await Promise.all([
          !force && market.altCache[key] ? market.altCache[key] : fetchKasPriceHistory(base, { currency: unit.code }),
          fetchKasPrice({ currency: unit.code, force }),
        ]);
        points = history; latest = spot?.price ?? null;
      } else {
        const [kasUsd, pair, spotUsd] = await Promise.all([
          fetchKasPriceHistory(base, { currency: "usd" }),
          fetchMarketPairHistory(unit.pair, base),
          fetchKasPrice({ currency: "usd" }),
        ]);
        points = dividePoints(kasUsd, pair.points);
        latest = spotUsd?.price && pair.latest > 0 ? spotUsd.price / pair.latest : null;
      }
      // another pair picked meanwhile: these figures are the old one's, not the label's now
      // (audit 2026-12-05 P7)
      if (epoch !== market.epoch || unitKey(alternateUnit() || {}) !== unitKey(unit)) return;
      if (points.length) market.altCache[key] = points;
      if (latest != null) { market.altPrice = latest; market.altPriceAt = Date.now(); }
      // Every retry spent and still no spot price (CoinGecko rate limiting): the series' own
      // latest point stands in, rather than a dash beside a chart that has the figure.
      else if (attempt === delays.length - 1 && points.length && market.altPrice == null) market.altPrice = points[points.length - 1][1];
      emit("pair");
      if (points.length && latest != null) return;
    }
  })().finally(() => { delete altInFlight[key]; });
}
