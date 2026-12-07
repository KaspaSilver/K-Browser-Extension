// Portfolio data, math, formatting and the price pipeline - the non-UI half of the iOS port
// (PortfolioModels, PortfolioManager, PortfolioLedgerStore, PortfolioViewModel,
// PortfolioAddressImporter, CoinGeckoService / MarketPairService).
//
// Everything is scoped per wallet account, as iOS scopes it per wallet: one chrome.storage.local
// key holds the account's portfolios (up to 5) with their buy/sell rows. Prices go through the
// desktop engine (CoinGecko, Gate.io behind it, Yahoo for VOO / gold / silver), which keeps its
// own localStorage caches - the extension page's localStorage is per extension, so the caches
// survive closing the popup.

import { netKey } from "./net.js";
import { getLocal, setLocal, ext } from "./browser.js";
import * as vault from "./vault.js";
import { settings } from "./ui.js";
import {
  fetchKasPrice, peekKasPrice, fetchKasPriceHistory, peekKasPriceHistory, fetchKasMarketStats,
  baseDaysFor, cutPoints, yearToDateDays, CHART_PAIRS, fetchMarketPairHistory, dividePoints,
  resolveDailyPrices, resolveDailyPriceSingle, peekDailyPrices, utcDayKey, PRICE_REQUEST_SPACING_MS, isBeyondPriceHistory,
} from "../shared/engine/prices.js";
import { getEndpoint } from "../shared/engine/endpoints.js";
import { transactionBelongsInHistory } from "../shared/engine/sync.js";
import { csvTextBack, csvRowMatcher } from "./csv-text.js";
import { kaspaTxIdsHeldAsSwaps } from "./portfolio-swap-keys.js";
import {
  PRICE_PENDING_NOTE, isPricePending, importedNote, settledNote, MIXED_CURRENCY_NOTE, MIXED_CURRENCY_DASH,
  displayedFiat, percentFixed, bitcoinText, moneyText, priceText, compactMoneyText, portfolioFiatCurrency, rowCurrencyOf, stampFiatCurrency, rowIdOf, newUuid,
  computeSummary, computeRealizedPL, computeFeeSummary, csvExportText, csvHeaderCurrency, CSV_CURRENCY_COLUMN, isAppCurrency,
  isRowPricePending, txIdFromNote, pendingPriceNote, uniqueAcrossPortfolios,
} from "./portfolio-currency.js";

export { yearToDateDays, CHART_PAIRS, utcDayKey };
export { PRICE_PENDING_NOTE, isPricePending, importedNote, settledNote, MIXED_CURRENCY_NOTE, MIXED_CURRENCY_DASH, computeSummary, computeRealizedPL, percentFixed, pendingPriceNote };

export const MAX_PORTFOLIOS = 5;
export const MASKED = "••••••";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HIDDEN_KEY = "kachat.portfolio.valuesHidden";   // iOS kachat_portfolio_values_hidden
const PAIR_KEY = "kachat.portfolio.chartPair";        // iOS kachat_chart_pair: the pair last picked (bitcoin to start with)
// Per network, as iOS keys portfolios by the network's address (net.js netKey).
const storeKey = (accountId) => netKey(`kachat.portfolios.${accountId}`);
/** The fee records, beside the ledger (iOS kachat_portfolio_fees_<wallet>). */
const feesKey = (accountId) => netKey(`kachat.portfolioFees.${accountId}`);

/** buy, sell, or transfer - KAS moved between your own addresses, a record only. */
export const TYPES = ["buy", "sell", "transfer"];
const normalType = (type) => (TYPES.includes(type) ? type : "buy");

// an uppercase UUID, as iOS writes them (K-Desktop caf31b5: row ids are UUIDs)
const uuid = newUuid;

// --- listeners: the screens repaint when data or prices change ----------------------------------

const listeners = new Set();
/** fn(kind) - kind is "data", "price", "history" or "pair". Returns an unsubscribe. */
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(kind) { for (const fn of [...listeners]) { try { fn(kind); } catch (error) { console.warn("[Portfolio]", error); } } }

// =================================================================================================
// Store (iOS PortfolioManager + PortfolioLedgerStore)
// =================================================================================================

export const store = {
  accountId: null,
  currency: "usd",
  data: { activeId: null, portfolios: [] },
  /** PortfolioFeeRecord: { txId, portfolioId, sourceAddress, amountSompi (string), timestamp, fiatValue|null } */
  fees: [],
  valuesHidden: false,
  chartPair: "bitcoin",
  loaded: false,
};

function normalizeData(raw) {
  const portfolios = Array.isArray(raw?.portfolios) ? raw.portfolios.filter((p) => p && p.id) : [];
  portfolios.forEach((p, i) => {
    p.name = String(p.name || `Portfolio ${i + 1}`);
    p.createdAt = Number(p.createdAt) || Date.now();
    p.transactions = Array.isArray(p.transactions) ? p.transactions.filter((t) => t && t.id) : [];
    for (const t of p.transactions) {
      // a UUID, or a stable one worked out from an older id (K-Desktop caf31b5, audit 2026-11-29
      // wallet 8): the same id every time, so the popup and a tab agree on it
      t.id = rowIdOf(t.id);
      t.type = normalType(t.type);
      t.amountSompi = String(t.amountSompi ?? "0");
      t.fiatValue = Number(t.fiatValue) || 0;
      // the currency the value is in (K e0ecf6ec); one without is stamped on load
      const code = portfolioFiatCurrency(t.fiatCurrency);
      if (code) t.fiatCurrency = code; else delete t.fiatCurrency;
      t.timestamp = Number(t.timestamp) || Date.now();
      t.portfolioId = p.id;
    }
  });
  // Sorted by sortOrder, then createdAt; renumbered 0..n-1 (PortfolioManager.load).
  portfolios.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.createdAt - b.createdAt);
  portfolios.forEach((p, i) => { p.sortOrder = i; });
  return { activeId: raw?.activeId || null, portfolios };
}

// this account saved a portfolio list before, an empty one too
let hasSavedList = false;
/**
 * Loads (or reloads) the active account's portfolios, the currency and the two device-wide
 * switches. Seeds "Portfolio 1" only for an account that never saved a list (K iOS 5213b7a2
 * hasSavedPortfolioList): an empty saved one is every portfolio deleted, and stays empty. Cheap enough to call on every tab visit; it
 * returns what changed so the price caches can be reset on a currency switch.
 */
export async function loadStore() {
  const accounts = await vault.readAccounts().catch(() => null);
  const accountId = accounts?.activeAccountId || accounts?.accounts?.[0]?.id || "default";
  const currency = String((await settings()).currency || "usd").toLowerCase();
  const accountChanged = accountId !== store.accountId;
  const currencyChanged = store.loaded && currency !== store.currency;
  if (accountChanged || !store.loaded) {
    const saved = await getLocal(storeKey(accountId));
    hasSavedList = Array.isArray(saved?.portfolios);
    store.data = normalizeData(saved);
    store.fees = normalizeFees(await getLocal(feesKey(accountId)));
    store.accountId = accountId;
  }
  store.currency = currency;
  // rows and priced fees saved before each value carried its currency are in the one counted in
  // now - stamped once (K e0ecf6ec, K-Desktop caf31b5 loadState)
  if (stampFiatCurrency(store.data.portfolios, store.fees, currency)) {
    await save();
    await saveFees();
  }
  const hidden = await getLocal(HIDDEN_KEY);
  store.valuesHidden = hidden === true;
  const pair = await getLocal(PAIR_KEY);
  // always one: "none" was the gear's, which went (K iOS 7e0a520b)
  store.chartPair = CHART_PAIRS[pair] ? pair : "bitcoin";
  if (!store.data.portfolios.length && !hasSavedList) {
    store.data.portfolios.push(newPortfolio(SEED_NAME, 0));
    await save();
  }
  if (!store.data.portfolios.some((p) => p.id === store.data.activeId)) store.data.activeId = store.data.portfolios[0]?.id ?? null;
  if (hasSavedList) await fillTransactionIdNotesOnce(accountId);
  store.loaded = true;
  if (currencyChanged) onCurrencyChanged();
  if (accountChanged) {
    backfillRunning = null; // the old account's loop notices and stops
    startPriceBackfillIfNeeded();
  }
  return { accountChanged, currencyChanged };
}

/** Entries imported from an address before their note held the transaction ID get it, once per
 *  account (K iOS bbb15042 fillTransactionIdNotesOnce, K-Desktop c40ee43): only where the note is
 *  empty, or still the price marker. */
const txidNotesKey = (accountId) => netKey(`kachat.portfolioTxidNotes.${accountId}`);
async function fillTransactionIdNotesOnce(accountId) {
  if (await getLocal(txidNotesKey(accountId))) return;
  let changed = false;
  for (const p of store.data.portfolios) {
    for (const tx of p.transactions) {
      if (!tx.sourceAddress || !/^[0-9a-f]{64}$/i.test(String(tx.sourceTxId || "")) || settledNote(tx.notes)) continue;
      tx.notes = importedNote(tx.sourceTxId, isPricePending(tx.notes));
      changed = true;
    }
  }
  if (changed) await save();
  await setLocal(txidNotesKey(accountId), true);
}

/** The name a first portfolio starts with. */
export const SEED_NAME = "Portfolio 1";
const newPortfolio = (name, sortOrder) => ({ id: uuid(), name, sortOrder, createdAt: Date.now(), transactions: [] });

function normalizeFees(raw) {
  return (Array.isArray(raw) ? raw : []).filter((f) => f && f.txId && f.portfolioId).map((f) => {
    const fiatValue = f.fiatValue == null || !Number.isFinite(Number(f.fiatValue)) ? null : Number(f.fiatValue);
    const code = fiatValue == null ? null : portfolioFiatCurrency(f.fiatCurrency);
    return {
      txId: String(f.txId), portfolioId: f.portfolioId, sourceAddress: String(f.sourceAddress || ""),
      amountSompi: String(f.amountSompi ?? "0"), timestamp: Number(f.timestamp) || 0, fiatValue,
      // a priced fee's currency (K e0ecf6ec); an unpriced one gets it when it's priced
      ...(code ? { fiatCurrency: code } : {}),
    };
  });
}

let lastSavedFees = "";
async function saveFees() {
  if (!store.accountId) return;
  stampFiatCurrency([], store.fees, store.currency);
  lastSavedFees = JSON.stringify(store.fees);
  await setLocal(feesKey(store.accountId), store.fees);
}

let lastSaved = "";
export async function save() {
  if (!store.accountId) return;
  // a row added without a currency is in the one counted in now (K-Desktop caf31b5 saveState)
  stampFiatCurrency(store.data.portfolios, [], store.currency);
  store.data.portfolios.forEach((p, i) => { p.sortOrder = i; });
  lastSaved = JSON.stringify(store.data);
  hasSavedList = true;
  await setLocal(storeKey(store.accountId), store.data);
}

// The popup and a tab can both be open: a change saved by one shows up in the other.
ext?.storage?.onChanged?.addListener((changes, area) => {
  if (area !== "local" || !store.accountId) return;
  const feeChange = changes[feesKey(store.accountId)];
  if (feeChange?.newValue && JSON.stringify(feeChange.newValue) !== lastSavedFees) {
    store.fees = normalizeFees(feeChange.newValue);
    emit("data");
  }
  const change = changes[storeKey(store.accountId)];
  if (!change?.newValue || JSON.stringify(change.newValue) === lastSaved) return;
  const activeBefore = store.data.activeId;
  store.data = normalizeData(change.newValue);
  if (!store.data.portfolios.some((p) => p.id === store.data.activeId)) store.data.activeId = activeBefore;
  if (!store.data.portfolios.some((p) => p.id === store.data.activeId)) store.data.activeId = store.data.portfolios[0]?.id || null;
  emit("data");
});

export async function setValuesHidden(hidden) {
  store.valuesHidden = Boolean(hidden);
  await setLocal(HIDDEN_KEY, store.valuesHidden);
  emit("data");
}

export const portfolios = () => store.data.portfolios;
export const activeId = () => store.data.activeId;
/** The portfolio shown, or null when there's none (every one deleted, K 5213b7a2). */
export function activePortfolio() {
  return store.data.portfolios.find((p) => p.id === store.data.activeId) || store.data.portfolios[0] || null;
}
export function portfolioById(id) { return store.data.portfolios.find((p) => p.id === id) || null; }

export async function setActivePortfolio(id) {
  if (!portfolioById(id)) return;
  store.data.activeId = id;
  await save();
  emit("data");
}

/** PortfolioManager.addPortfolio: at most 5; appended; becomes active. */
export async function addPortfolio(name) {
  const list = store.data.portfolios;
  if (list.length >= MAX_PORTFOLIOS) return null;
  const trimmed = String(name || "").trim() || `Portfolio ${list.length + 1}`;
  const portfolio = newPortfolio(trimmed, list.length);
  list.push(portfolio);
  store.data.activeId = portfolio.id;
  await save();
  emit("data");
  return portfolio;
}

export async function renamePortfolio(id, name) {
  const trimmed = String(name || "").trim();
  const portfolio = portfolioById(id);
  if (!trimmed || !portfolio) return;
  portfolio.name = trimmed;
  await save();
  emit("data");
}

/** Its rows go with it; the first remaining becomes active if needed. The last one can go too (K iOS
 *  5213b7a2, owner 2026-12-01), leaving none until one is made. */
export async function deletePortfolio(id) {
  const list = store.data.portfolios;
  const index = list.findIndex((p) => p.id === id);
  if (index < 0) return;
  list.splice(index, 1);
  if (store.data.activeId === id) store.data.activeId = list[0]?.id ?? null;
  // Its fee records go with it (iOS forgetPortfolio), or they would linger under no portfolio.
  const before = store.fees.length;
  store.fees = store.fees.filter((f) => f.portfolioId !== id);
  if (store.fees.length !== before) await saveFees();
  await save();
  emit("data");
}

/** A full permutation of the current ids. */
export async function reorderPortfolios(ids) {
  const list = store.data.portfolios;
  if (ids.length !== list.length || !list.every((p) => ids.includes(p.id))) return;
  store.data.portfolios = ids.map((id) => portfolioById(id));
  await save();
  emit("data");
}

// --- transactions -------------------------------------------------------------------------------

export const amountKasOf = (tx) => Number(tx.amountSompi) / 1e8;

/** The most KAS a row may hold: 29 billion, the supply's ceiling (KaPay iOS 5848fb0
 *  KaspaUnit.maxTypedSompi; it was the Int64 limit). */
export const MAX_TYPED_SOMPI = 29_000_000_000n * 100_000_000n;

/** round(kas x 1e8), refused when not finite or past MAX_TYPED_SOMPI (PortfolioViewModel.sompi). */
export function kasToSompiString(kas) {
  const value = Math.round(Number(kas) * 1e8);
  if (!Number.isFinite(value) || Math.abs(value) > Number(MAX_TYPED_SOMPI)) return null;
  return BigInt(value).toString();
}

export function scopedTransactions(portfolioId = store.data.activeId) {
  return portfolioById(portfolioId)?.transactions || [];
}

/** Newest first (transactionsDescending). */
export function transactionsDescending() {
  return [...scopedTransactions()].sort((a, b) => b.timestamp - a.timestamp);
}

export function findTransaction(id) {
  for (const p of store.data.portfolios) {
    const tx = p.transactions.find((t) => t.id === id);
    if (tx) return tx;
  }
  return null;
}

/**
 * A new row. `fiatCurrency`: the currency `fiatValue` is in - the app's when left out (the caller
 * priced it in the currency counted in now), or the caller's own ("usd" for a dollar stablecoin's
 * swap). `pricePending`: it has no value yet - a swap for a coin that isn't money, whose prefill
 * says `fiatCurrency: null` (K e0ecf6ec SwapService.portfolioPrefill, K-Desktop 53c3faa): it goes
 * in at 0 with the pending marker, in the app's currency, and the backfill prices it by its date.
 */
export async function addTransaction({
  type, amountKas, fiatValue, timestamp, notes = null, portfolioId = store.data.activeId, sourceAddress = null, sourceTxId = null,
  fiatCurrency = undefined, pricePending = fiatCurrency === null,
}) {
  const portfolio = portfolioById(portfolioId);
  const amountSompi = kasToSompiString(amountKas);
  if (!portfolio || amountSompi == null) return null;
  const tx = {
    id: uuid(), type: normalType(type), amountSompi, fiatValue: pricePending ? 0 : Number(fiatValue) || 0,
    fiatCurrency: (!pricePending && portfolioFiatCurrency(fiatCurrency)) || store.currency,
    timestamp: Number(timestamp) || Date.now(), notes: importedNote(notes, pricePending), portfolioId: portfolio.id,
  };
  if (sourceAddress) tx.sourceAddress = sourceAddress;
  if (sourceTxId) tx.sourceTxId = sourceTxId;
  portfolio.transactions.push(tx);
  await save();
  emit("data");
  if (pricePending) startPriceBackfillIfNeeded();
  return tx;
}

/**
 * iOS updateTransaction: the edited fields, in the row's own portfolio - and its sourceAddress /
 * sourceTxId kept, since they are how a re-import of the address recognises it (dropping them
 * made the next import add the same transaction again, undoing a sell re-marked a transfer).
 */
export async function updateTransaction(id, { type, amountKas, fiatValue, fiatCurrency = null, timestamp, notes }) {
  for (const p of store.data.portfolios) {
    const index = p.transactions.findIndex((t) => t.id === id);
    if (index < 0) continue;
    const amountSompi = kasToSompiString(amountKas);
    if (amountSompi == null) return;
    const previous = p.transactions[index];
    p.transactions[index] = {
      id, type: normalType(type), amountSompi, fiatValue: Number(fiatValue) || 0,
      // typed in the row's own currency (K e0ecf6ec PortfolioTransactionEditor.currency)
      fiatCurrency: portfolioFiatCurrency(fiatCurrency) || rowCurrencyOf(previous, store.currency),
      // priced now: the marker goes, the transaction ID before it stays (K iOS bbb15042)
      timestamp: Number(timestamp) || Date.now(), notes: (Number(fiatValue) > 0 && isPricePending(notes) ? settledNote(notes) : notes) || null, portfolioId: p.id,
    };
    if (previous.sourceAddress) p.transactions[index].sourceAddress = previous.sourceAddress;
    if (previous.sourceTxId) p.transactions[index].sourceTxId = previous.sourceTxId;
    await save();
    emit("data");
    return;
  }
}

export async function deleteTransactions(ids) {
  const set = new Set(ids);
  for (const p of store.data.portfolios) p.transactions = p.transactions.filter((t) => !set.has(t.id));
  await save();
  emit("data");
}

/** Same id, same source - so a later Add to Portfolio still recognises it. */
export async function moveTransaction(id, toPortfolioId) {
  const target = portfolioById(toPortfolioId);
  if (!target) return;
  for (const p of store.data.portfolios) {
    const index = p.transactions.findIndex((t) => t.id === id);
    if (index < 0 || p.id === target.id) continue;
    const [tx] = p.transactions.splice(index, 1);
    tx.portfolioId = target.id;
    target.transactions.push(tx);
    await save();
    emit("data");
    return;
  }
}

/** Portfolios already holding a row recorded from this on-chain transaction. */
export function portfolioIdsContaining(sourceTxId) {
  const ids = new Set();
  if (!sourceTxId) return ids;
  for (const p of store.data.portfolios) if (p.transactions.some((t) => t.sourceTxId === sourceTxId)) ids.add(p.id);
  return ids;
}

/** Every key a row of any portfolio was recorded under: whether one holds a swap now (K iOS 5d9bb760
 *  SwapService.swapKeysInPortfolios). */
export function allSourceTxIds() {
  const keys = new Set();
  for (const p of store.data.portfolios) for (const t of p.transactions) if (t.sourceTxId) keys.add(t.sourceTxId);
  return keys;
}

// =================================================================================================
// Math (PortfolioViewModel's static functions)
// =================================================================================================

/** Holdings as of each price point (rows at or before it) times that point's price. */
export function valueHistory(transactions, points) {
  if (!points?.length) return [];
  const sorted = [...transactions].sort((a, b) => a.timestamp - b.timestamp);
  let holdings = 0n;
  let i = 0;
  return points.map(([ts, price]) => {
    while (i < sorted.length && sorted[i].timestamp <= ts) {
      const amount = BigInt(sorted[i].amountSompi || "0");
      if (sorted[i].type === "sell") holdings -= amount;
      else if (sorted[i].type === "buy") holdings += amount;
      i += 1;
    }
    return [ts, (Number(holdings) / 1e8) * price];
  });
}

export function realizedPLThisYear() {
  return computeRealizedPL(scopedTransactions(), new Date().getFullYear(), store.currency);
}

/** The Fees Spent card's numbers for the active portfolio. */
export function feeSummary(portfolioId = store.data.activeId) {
  return computeFeeSummary(store.fees, portfolioId, store.currency);
}

/** Fees are fractions of a KAS: en_US grouping, 2 to 8 decimals. */
export function feeKas(value) {
  return `${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 8 })} KAS`;
}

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

/** The last 24 hours: what it's worth now (`currentValue`, at the live price; else the series' last
 *  point) against the last point at least 24 hours ago - the one figure for the portfolio cards and
 *  the Value card at 1D, so they agree (K iOS e15d1503, K-Desktop 3c3d518). Null without such a
 *  point, or when the series stops well before 24 hours ago (an old saved copy; K iOS 1e8a5e22,
 *  audit 2026-12-06 M1). */
export function todayChangeOf(points, { currentValue = null, now = Date.now() } = {}) {
  if (!points?.length) return null;
  const latest = Number.isFinite(currentValue) ? currentValue : points[points.length - 1][1];
  const dayAgo = now - 86_400_000;
  let base = null;
  for (const point of points) { if (point[0] <= dayAgo) base = point; else break; }
  // from nothing there is no percentage (L19)
  if (!base || !(base[1] > 0)) return null;
  if (dayAgo - base[0] > 2 * 3_600_000) return null;
  const amount = latest - base[1];
  return { amount, percent: (amount / base[1]) * 100 };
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
// caf31b5 / 53c3faa): portfolio-currency.js has the figures.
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

/** A row's (or fee's) value in the currency it was recorded in (K e0ecf6ec rowFiatText). */
export function rowCurrency(row) { return rowCurrencyOf(row, store.currency); }
export function rowMoney(row) { return currency(Number(row?.fiatValue) || 0, rowCurrency(row)); }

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

/** en_US grouping, 0-4 decimals, " KAS". */
export function kas(value) {
  return `${Number(value || 0).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 4 })} KAS`;
}

/** A chart unit: { kind: "currency", code } or { kind: "pair", pair }. */
export function unitCode(unit) { return unit.kind === "currency" ? unit.code.toUpperCase() : CHART_PAIRS[unit.pair].code; }
export function priceIn(value, unit) { return unit.kind === "currency" ? price(value, unit.code) : pairAmount(value, unit.pair); }
export function amountIn(value, unit) { return unit.kind === "currency" ? currency(value, unit.code) : pairAmount(value, unit.pair); }

export function percentText(value) { return `${fixed(Math.abs(value), 2)}%`; }

/** "Mar 5, 2026 at 3:42 PM" - .abbreviated date, .shortened time. */
export function dateTimeText(ms) {
  const d = new Date(ms);
  return `${d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })} at ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/** "%.8f" (or maxDecimals) with trailing zeros trimmed down to two decimals. */
export function trimmedTwo(value, maxDecimals = 8) {
  let text = Number(value).toFixed(maxDecimals);
  while (text.endsWith("0") && (text.split(".")[1] || "").length > 2) text = text.slice(0, -1);
  return text;
}

/** "%.8f" with every trailing zero and a trailing "." trimmed (the editor's prefill). */
export function trimmedAll(value) {
  let text = Number(value).toFixed(8);
  while (text.endsWith("0")) text = text.slice(0, -1);
  if (text.endsWith(".")) text = text.slice(0, -1);
  return text;
}

// --- number input (PortfolioNumber.parse, DecimalInputFormat) -----------------------------------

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

export function parsePortfolioNumber(text) {
  let cleaned = asciiDigits(text).replace(/[^0-9,.\-]/g, "");
  if (!cleaned) return null;
  const commas = (cleaned.match(/,/g) || []).length;
  const dots = (cleaned.match(/\./g) || []).length;
  if (commas > 0 && dots > 0) {
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) cleaned = cleaned.replace(/\./g, "").replace(/,/g, ".");
    else cleaned = cleaned.replace(/,/g, "");
  } else if (commas > 0) {
    const parts = cleaned.split(",");
    cleaned = commas === 1 && parts.length === 2 && parts[1].length !== 3 ? cleaned.replace(",", ".") : cleaned.replace(/,/g, "");
  } else if (dots > 1) {
    cleaned = cleaned.replace(/\./g, "");
  }
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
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

// --- per-portfolio derived numbers --------------------------------------------------------------

export function summaryFor(portfolioId = store.data.activeId) {
  return computeSummary(scopedTransactions(portfolioId), market.price?.price ?? null, store.currency);
}

/** What every portfolio holds together, at the price now: a row from an address that two portfolios
 *  imported counted once (audit 2026-12-05 P12: adding each portfolio's value counted it twice). */
export function allPortfoliosValue() {
  return computeSummary(uniqueAcrossPortfolios(store.data.portfolios), market.price?.price ?? null, store.currency).currentValue;
}

export function todayChangeFor(portfolioId) {
  // against the value shown now, at the live price (K iOS e15d1503: the card and the Value chart disagreed)
  const currentValue = market.price?.price != null ? summaryFor(portfolioId).currentValue : null;
  return todayChangeOf(valueHistory(scopedTransactions(portfolioId), market.sevenDay), { currentValue });
}

/** The active ledger's value along a price series; All starts a day before the first transaction when
 *  at least two points remain. */
function activeValueHistory(prices) {
  const txs = scopedTransactions();
  // none with nothing bought yet: not a flat line of zeros (K iOS 345a03c3, K-Desktop 48c3a4f)
  if (!txs.length) return [];
  const points = valueHistory(txs, prices);
  if (market.rangeDays !== 0 || !txs.length) return points;
  const first = txs.reduce((earliest, t) => Math.min(earliest, t.timestamp), Infinity) - 86_400_000;
  const trimmed = points.filter((p) => p[0] >= first);
  return trimmed.length >= 2 ? trimmed : points;
}
/** The Value Over Time series: drawn price series x the active ledger. */
export function chartValueHistory() { return activeValueHistory(chartPriceHistory()); }
/** The same in the app's currency whatever the chart is flipped to (the page's Value card). */
export function baseValueHistory() { return activeValueHistory(priceHistory()); }

export function chartCurrentValue() {
  const summary = summaryFor();
  if (!(market.flipped && canFlip())) return summary.currentValue;
  return market.altPrice == null ? null : summary.holdingsKas * market.altPrice;
}

// =================================================================================================
// CSV (CoinMarketCap "Transaction History" format)
// =================================================================================================

/** The export's file name: the name you gave the portfolio ("Long Term 2026-10-08....csv"), so
 *  it is recognizable; "Portfolio" if it has none (iOS 87b2a0b). Characters a file name
 *  can't hold are dropped. */
function exportBaseName() {
  const name = store.data.portfolios.find((p) => p.id === store.data.activeId)?.name ?? "";
  const cleaned = String(name).replace(/[\/\\:?*"<>|\u0000-\u001f\u007f]/g, "").trim();
  return cleaned ? cleaned.slice(0, 60) : "Portfolio";
}

// An export from here adds one last column, Portfolio, with the portfolio's name on every row, so
// an import puts the rows back into the portfolio of that name (iOS 59593af). A CoinMarketCap file
// has no such column and imports into the active portfolio, as before. The note and the name are
// written defused (csvText: one starting with = + - @ would run as a spreadsheet formula), and an
// import of a file with that column takes the mark off again (csvTextBack).
const PORTFOLIO_COLUMN = "Portfolio";

/** { filename, csv } for the active portfolio, oldest first; null when it is empty. Each row in
 *  its own currency, the header naming theirs (K e0ecf6ec, portfolio-currency.js csvExportText). */
export function buildCsv() {
  const rows = scopedTransactions();
  if (!rows.length) return null;
  const csv = csvExportText(rows, activePortfolio()?.name ?? "", store.currency, PORTFOLIO_COLUMN);
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
  return { filename: `${exportBaseName()} ${stamp}.csv`, csv };
}

/**
 * A CSV document as records of fields (RFC 4180): commas and line breaks inside double quotes
 * belong to the field, "" inside quotes is one quote, LF / CRLF / CR outside quotes end the
 * record, and blank lines yield none - so a note with line breaks survives a round trip.
 */
export function parseCsvRecords(content) {
  const records = [];
  let fields = [];
  let current = "";
  let quoted = false;
  const endRecord = () => {
    fields.push(current);
    if (!(fields.length === 1 && !fields[0].trim())) records.push(fields);
    fields = [];
    current = "";
  };
  const text = String(content || "");
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { current += '"'; i += 1; } else quoted = false;
      } else current += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { fields.push(current); current = ""; }
    else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      endRecord();
    } else current += c;
  }
  if (current || fields.length) endRecord();
  return records;
}

const lenient = (raw) => {
  const text = String(raw ?? "").trim().replace(/,/g, "");
  if (!text) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};

/** "Date (UTC-4:00)" -> -240 minutes; UTC when it can't be read. */
function headerOffsetMinutes(header) {
  const match = /UTC\s*([+-]?)(\d{1,2})(?::(\d{2}))?\)/i.exec(header || "");
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] || 0);
  return match[1] === "-" ? -minutes : minutes;
}

/** "Portfolio 1" as it was seeded: never renamed, nothing in it (iOS PortfolioSync.isPristineSeed). */
function isPristineSeed(p) {
  return p.name === SEED_NAME && !p.transactions.length && !store.fees.some((f) => f.portfolioId === p.id);
}

/** The portfolio a CSV row naming `name` goes into (iOS resolveImportPortfolio): the one of that
 *  name (any case), else this wallet's untouched "Portfolio 1" renamed to it, else a new one -
 *  null at the portfolio limit (the caller uses the active portfolio). Saved by the caller. */
function resolveImportPortfolio(name) {
  const list = store.data.portfolios;
  const existing = list.find((p) => String(p.name).trim().toLowerCase() === name.toLowerCase());
  if (existing) return existing;
  if (list.length === 1 && isPristineSeed(list[0])) { list[0].name = name; return list[0]; }
  if (list.length >= MAX_PORTFOLIOS) return null;
  const portfolio = newPortfolio(name, list.length);
  list.push(portfolio);
  return portfolio;
}

/**
 * Imports a CSV; a row of the same second, type and amount in its portfolio is replaced in place
 * (keeping its id), so a corrected or re-exported file updates the ledger instead of piling up
 * copies. Which portfolio (iOS 59593af): a row's Portfolio column names it (resolveImportPortfolio);
 * a row without one goes into the active portfolio. The portfolio imported into becomes the active
 * one. Returns { count: imported + replaced, portfolioNames: where the rows went, in file order }.
 */
export async function importCsv(text) {
  const records = parseCsvRecords(text);
  if (!records.length) return { count: 0, portfolioNames: [] };
  const headerFields = records.shift();
  const offset = headerOffsetMinutes(headerFields.join(","));
  const nameColumn = headerFields.findIndex((h) => String(h).trim().toLowerCase() === PORTFOLIO_COLUMN.toLowerCase());
  // Which currency the money columns are in (K e0ecf6ec, K-Desktop 53c3faa): a row's Currency
  // column (exports from here), else what the header names ("Total value (EUR)"), else the app's.
  // Each row is stamped with it, so it's never read as another currency later.
  const currencyColumn = headerFields.findIndex((h) => String(h).trim().toLowerCase() === CSV_CURRENCY_COLUMN.toLowerCase());
  const fileCurrency = csvHeaderCurrency(headerFields, isAppCurrency) || store.currency;
  const rowCurrency = (f) => {
    const own = currencyColumn >= 0 && f.length > currencyColumn ? portfolioFiatCurrency(f[currencyColumn]) : null;
    return own && isAppCurrency(own) ? own : fileCurrency;
  };
  // with every portfolio deleted an import still makes one (K iOS 5213b7a2 seedIfNone): "Portfolio 1",
  // renamed to the file's; it goes again when nothing was imported
  const seeded = store.data.portfolios.length ? null : newPortfolio(SEED_NAME, 0);
  if (seeded) { store.data.portfolios.push(seeded); store.data.activeId = seeded.id; }
  const active = activePortfolio();
  const targetByName = new Map();
  const target = (f) => {
    if (nameColumn < 0 || f.length <= nameColumn) return active;
    const name = csvTextBack(f[nameColumn]).trim();
    if (!name) return active;
    const key = name.toLowerCase();
    if (!targetByName.has(key)) targetByName.set(key, resolveImportPortfolio(name) || active);
    return targetByName.get(key);
  };
  const targets = [];
  // the rows each portfolio had before this import, matched on the second, type and amount, each once
  // (KaPay iOS 1652437, audit 2026-12-05 P11)
  const matchers = new Map();
  const matchIn = (portfolio, timestamp, row) => {
    if (!matchers.has(portfolio.id)) matchers.set(portfolio.id, csvRowMatcher(portfolio.transactions));
    return matchers.get(portfolio.id)(portfolio.id, timestamp, row);
  };
  let count = 0;
  for (const f of records) {
    if (f.length < 6) continue;
    if (String(f[1]).trim().toUpperCase() !== "KAS") continue;
    const typeRaw = String(f[2]).trim().toLowerCase();
    // CoinMarketCap writes "Transfer In" / "Transfer Out"; both are a transfer here.
    const type = TYPES.includes(typeRaw) ? typeRaw : typeRaw.startsWith("transfer") ? "transfer" : null;
    if (!type) continue;
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(f[0]).trim());
    if (!m) continue;
    const timestamp = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) - offset * 60_000;
    const amount = lenient(f[4]);
    let total = lenient(f[5]);
    if (amount == null || total == null) continue;
    // a negative amount or total isn't a trade: the form refuses them, and so does the import
    // (audit 2026-11-13)
    if (!(amount > 0) || total < 0) continue;
    const fiatCurrency = rowCurrency(f);
    // a fee in the row's own currency folds in; any other can't be added to it
    if (f.length > 7 && String(f[7]).trim().toLowerCase() === fiatCurrency) {
      const fee = lenient(f[6]) || 0;
      if (type === "buy") total += fee;
      else if (type === "sell") total = Math.max(total - fee, 0);
    }
    // this app's export (it has the Portfolio column) wrote the note defused
    const notes = f.length > 8 && f[8] && nameColumn !== 8 && currencyColumn !== 8 ? (nameColumn >= 0 ? csvTextBack(f[8]) : f[8]) : null;
    const amountSompi = kasToSompiString(amount);
    if (amountSompi == null) continue;
    const portfolio = target(f);
    if (!targets.includes(portfolio)) targets.push(portfolio);
    const existing = matchIn(portfolio, timestamp, { type, amountSompi });
    // a row with a value isn't waiting for one: the marker goes, or the backfill would price over
    // what was entered (audit 2026-12-05 P9)
    const kept = total > 0 && isPricePending(notes) ? settledNote(notes) : notes;
    const row = { type, amountSompi, fiatValue: total, fiatCurrency, timestamp, notes: kept, portfolioId: portfolio.id };
    // the transaction ID the note starts with is the row's source again, so a later Add Kaspa Address
    // recognises it (audit 2026-12-05 P6: a restored export imported everything a second time)
    const noteTxId = txIdFromNote(kept);
    if (noteTxId) row.sourceTxId = noteTxId;
    if (existing >= 0) {
      // the row keeps its own time to the millisecond, and the address and transaction it came from
      // (how a re-import of the address recognises it)
      const previous = portfolio.transactions[existing];
      portfolio.transactions[existing] = { ...row, id: previous.id, timestamp: previous.timestamp };
      if (previous.sourceAddress) portfolio.transactions[existing].sourceAddress = previous.sourceAddress;
      if (previous.sourceTxId) portfolio.transactions[existing].sourceTxId = previous.sourceTxId;
    } else {
      portfolio.transactions.push({ ...row, id: uuid() });
    }
    count += 1;
  }
  if (count) {
    // show where the rows went
    if (targets[0]) store.data.activeId = targets[0].id;
    await save();
    emit("data");
    // A re-imported export can carry rows whose price was still loading: price them by date.
    startPriceBackfillIfNeeded();
  } else if (seeded) {
    store.data.portfolios = store.data.portfolios.filter((p) => p !== seeded);
    store.data.activeId = null;
  }
  return { count, portfolioNames: count ? targets.map((p) => p.name) : [] };
}

// =================================================================================================
// "Add Kaspa Address" import (PortfolioAddressImporter) and the background price backfill
// =================================================================================================

function restBase() {
  return String(getEndpoint("kaspaApi") || "https://api.kaspa.org").replace(/\/+$/, "");
}

/** The whole history, up to 10,000 transactions, 200 a page (K iOS 7d1617b9, audit 2026-12-04 L18:
 *  it stopped at the newest 500 and called that all of it); a failing page retries the same offset
 *  (0/1/3/8 s), then the import goes ahead with what it has, marked incomplete. */
const IMPORT_MAX_TRANSACTIONS = 10_000;
const IMPORT_PAGE_SIZE = 200;
/** More Kaspa than there is: a server's nonsense, not a ledger row (audit 2026-12-04 L19). */
const IMPOSSIBLE_SOMPI = 3_000_000_000_000_000_000n;
async function fetchHistoryResumable(address, onProgress) {
  const all = [];
  let offset = 0;
  while (all.length < IMPORT_MAX_TRANSACTIONS) {
    const url = `${restBase()}/addresses/${encodeURIComponent(address)}/full-transactions?limit=${IMPORT_PAGE_SIZE}&offset=${offset}&resolve_previous_outpoints=light`;
    let page = null;
    for (const delay of [0, 1000, 3000, 8000]) {
      if (delay) await sleep(delay);
      try {
        const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
        if (!response.ok) continue;
        const json = await response.json();
        if (Array.isArray(json)) { page = json; break; }
      } catch { /* the next attempt waits longer */ }
    }
    if (page === null) return { transactions: all, complete: false };
    if (!page.length) break;
    // a block reward the chain never accepted paid nothing: not a ledger row (iOS d194a38; the
    // page's full count still decides whether there is another page)
    all.push(...page.filter(transactionBelongsInHistory));
    onProgress(`Fetching transactions… (${all.length})`);
    if (page.length < IMPORT_PAGE_SIZE) break;
    offset += IMPORT_PAGE_SIZE;
  }
  // more history than this: what's here goes in, and it isn't called all of it
  return { transactions: all.slice(0, IMPORT_MAX_TRANSACTIONS), complete: all.length < IMPORT_MAX_TRANSACTIONS };
}

/** direction(for:) - sell = what went to someone else (the smallest output when several did); buy =
 *  everything paid to us. `isOwnAddress(to)`: one of this account's own addresses - change sent there
 *  (a quantum fresh change slot, a send that empties the source) isn't someone else, and a send only
 *  to your own addresses is a move, not a sell (audit 2026-12-05 P1: the change was recorded as the
 *  sale). */
function directionFor(tx, address, isOwnAddress = () => false) {
  const weAreSender = (tx.inputs || []).some((input) => input.previous_outpoint_address === address);
  let toUs = 0n; let toOthers = 0n; let recipient = null;
  for (const output of tx.outputs || []) {
    const to = output.script_public_key_address;
    if (!to) continue;
    // an amount a server sent that isn't one: not this ledger's row, and no crash (audit 2026-12-04 L19)
    let amount;
    try { amount = BigInt(output.amount || 0); } catch { return null; }
    if (amount < 0n) return null;
    if (to === address) toUs += amount;
    else if (isOwnAddress(to)) continue;
    else { toOthers += amount; if (recipient === null || amount < recipient) recipient = amount; }
  }
  if (weAreSender && toOthers > 0n) return { isOutgoing: true, amountSompi: recipient };
  if (!weAreSender && toUs > 0n) return { isOutgoing: false, amountSompi: toUs };
  return null;
}

export class ImportError extends Error {
  constructor(code) {
    super({
      invalidAddress: "That doesn't look like a valid Kaspa address.",
      noTransactions: "No new transactions found for this address.",
      noActivePortfolio: "No active portfolio to import into.",
      historyFetchFailed: "Couldn't fetch this address's transactions. Check your connection and try again.",
    }[code] || "Import failed.");
    this.code = code;
  }
}

/** Every received transaction a buy, every sent one a sell, at that UTC day's price. Rows are
 *  saved before anything else can fail; unpriced ones get the sentinel note and the backfill.
 *  `swapHistory`: the account's orders (swap-history.js). A swap the portfolio holds already, added
 *  from Buy/Sell History under its swap key, isn't imported again under its Kaspa transaction (K iOS
 *  46bde0ad, audit 2026-12-01-3 W2). */
export async function importAddress(addressInput, onProgress = () => {}, { swapHistory = [], isOwnAddress = null } = {}) {
  // an address from a QR can be in capitals: the panel takes it, so does this (audit 2026-12-05 P8)
  const address = String(addressInput || "").trim().toLowerCase();
  if (!/^kaspa(test)?:[a-z0-9]{50,90}$/.test(address)) throw new ImportError("invalidAddress");
  const ownAddress = typeof isOwnAddress === "function" ? (to) => { try { return Boolean(isOwnAddress(to)); } catch { return false; } } : () => false;
  const startedIn = activePortfolio()?.id;
  if (!startedIn) throw new ImportError("noActivePortfolio");
  const accountId = store.accountId;
  // only what this portfolio holds: another one holding them doesn't keep them out of here (K iOS
  // 7d1617b9, audit 2026-12-04 M20: a second portfolio imported nothing, or only fees)
  const existing = new Set();
  // a row restored from a CSV has its transaction ID back but not the address: it's here already
  // (audit 2026-12-05 P6)
  for (const t of scopedTransactions(startedIn)) if (t.sourceTxId && (t.sourceAddress === address || !t.sourceAddress)) existing.add(t.sourceTxId);
  const held = new Set(scopedTransactions(startedIn).map((t) => t.sourceTxId).filter(Boolean));
  for (const txId of kaspaTxIdsHeldAsSwaps(held, swapHistory)) existing.add(txId);
  // Fees dedupe per portfolio: the same fee may be counted once in each portfolio.
  const existingFees = new Set(store.fees.filter((f) => f.portfolioId === startedIn).map((f) => f.txId));

  onProgress("Fetching transactions…");
  const history = await fetchHistoryResumable(address, onProgress);
  const candidates = [];
  const feeCandidates = [];
  for (const tx of history.transactions) {
    const txId = tx.transaction_id;
    const time = Number(tx.block_time);
    const dated = Number.isFinite(time) && time > 0;
    // Fees first and on their own terms: a message to yourself has no buy or sell in it, but it
    // still paid a fee.
    if (txId && dated && !existingFees.has(txId)) {
      const fee = feeSompiOf(tx, address);
      if (fee != null) { existingFees.add(txId); feeCandidates.push({ txId, sompi: fee, timestamp: time, day: utcDayKey(time) }); }
    }
    if (!txId || existing.has(txId) || !dated) continue;
    const direction = directionFor(tx, address, ownAddress);
    if (!direction || direction.amountSompi > IMPOSSIBLE_SOMPI) continue;
    existing.add(txId);
    candidates.push({ txId, ...direction, timestamp: time, day: utcDayKey(time) });
  }
  if (!candidates.length && !feeCandidates.length) throw new ImportError(history.complete ? "noTransactions" : "historyFetchFailed");

  onProgress("Fetching prices…");
  const cur = store.currency;
  let prices = {};
  const days = [...candidates.map((c) => c.day), ...feeCandidates.map((c) => c.day)];
  try { prices = await resolveDailyPrices(days, cur); } catch { prices = peekDailyPrices(days, cur); }
  // The portfolio it started in, as it is now: another window's change replaced the list meanwhile, or
  // it was deleted.
  const portfolio = store.accountId === accountId ? portfolioById(startedIn) : null;
  if (!portfolio) throw new ImportError("noActivePortfolio");

  let missing = 0;
  for (const c of candidates) {
    const dayPrice = prices[c.day];
    const priced = Number.isFinite(dayPrice);
    if (!priced) missing += 1;
    const amountKas = Number(c.amountSompi) / 1e8;
    portfolio.transactions.push({
      id: uuid(), type: c.isOutgoing ? "sell" : "buy", amountSompi: c.amountSompi.toString(),
      fiatValue: amountKas * (priced ? dayPrice : 0), fiatCurrency: cur, timestamp: c.timestamp,
      notes: importedNote(c.txId, !priced), portfolioId: portfolio.id,
      sourceAddress: address, sourceTxId: c.txId,
    });
  }
  const fees = feeCandidates.map((c) => ({
    txId: c.txId, portfolioId: portfolio.id, sourceAddress: address, amountSompi: c.sompi.toString(), timestamp: c.timestamp,
    fiatValue: Number.isFinite(prices[c.day]) ? (Number(c.sompi) / 1e8) * prices[c.day] : null,
    // priced in the app's currency (K e0ecf6ec); an unpriced fee gets its currency when it's priced
    ...(Number.isFinite(prices[c.day]) ? { fiatCurrency: cur } : {}),
  }));
  await save();
  if (fees.length) { store.fees.push(...fees); await saveFees(); }
  emit("data");
  startPriceBackfillIfNeeded();
  return { imported: candidates.length, feeCount: fees.length, missingPriceCount: missing, incomplete: !history.complete };
}

/**
 * The network fee `address` paid on `tx` (feeSompi(of:paidBy:)): inputs spent minus outputs paid
 * out, only for a transaction it sent and only when every input's amount is known. Null when
 * nothing was paid.
 */
function feeSompiOf(tx, address) {
  const inputs = tx.inputs || [];
  if (!inputs.some((input) => input.previous_outpoint_address === address)) return null;
  let spent = 0n;
  for (const input of inputs) {
    if (input.previous_outpoint_amount == null) return null;
    try { spent += BigInt(input.previous_outpoint_amount); } catch { return null; }
  }
  let paidOut = 0n;
  for (const o of tx.outputs || []) { try { paidOut += BigInt(o.amount || 0); } catch { return null; } }
  return spent > paidOut && spent - paidOut <= IMPOSSIBLE_SOMPI ? spent - paidOut : null;
}

// Days a whole run of passes couldn't price, in a currency (`${currency}:${day}`): older than the
// keyless CoinGecko API reaches (~365 days). Skipped for the rest of this page's life, so each
// Portfolio visit doesn't start the four passes over for them and use up the rate limit (audit
// 2026-12-05 P3). Their rows keep the marker; a new page tries them again.
const givenUpDays = new Set();
// a day past what the keyless API keeps (K-Desktop 8b1b75c isBeyondPriceHistory) isn't even tried,
// unless a price for it is cached already
const givenUp = (t, cur = store.currency) => {
  const day = utcDayKey(t.timestamp);
  return givenUpDays.has(`${cur}:${day}`) || (isBeyondPriceHistory(day) && peekDailyPrices([day], cur)[day] === undefined);
};

/** Rows waiting on their price, but for the given-up days; a value typed in over the marker is kept,
 *  never overwritten (audit 2026-12-05 P9). */
function pendingRows() {
  const rows = [];
  for (const p of store.data.portfolios) for (const t of p.transactions) if (isRowPricePending(t) && !givenUp(t)) rows.push(t);
  return rows;
}

// Any row still waiting on its price - from an address import or a CSV re-import of one (which
// carries the marker but no on-chain source) - and any fee not priced yet. Only the date is needed.
const pendingFees = () => store.fees.filter((f) => f.fiatValue == null && !givenUp(f));
const hasPending = () => pendingRows().length > 0 || pendingFees().length > 0;

let backfillRunning = null;
/** Passes at 0 s, 30 s, 2 min and 5 min while rows are pending (restarted on wallet load); none for
 *  rows whose days have been given up. */
export function startPriceBackfillIfNeeded() {
  if (backfillRunning || !store.loaded || !hasPending()) return;
  const accountId = store.accountId;
  const token = {};
  backfillRunning = token;
  (async () => {
    const delays = [0, 30_000, 120_000, 300_000];
    let firstDays = null; // the days the first pass tried, in its currency
    let passes = 0;
    for (const delay of delays) {
      if (delay) await sleep(delay);
      if (backfillRunning !== token || store.accountId !== accountId || !hasPending()) break;
      const tried = await backfillPass(accountId, token);
      if (!firstDays) firstDays = tried;
      passes += 1;
    }
    // every pass ran: a day the first one tried that is still unpriced is given up for now
    if (passes === delays.length && backfillRunning === token && store.accountId === accountId && firstDays?.currency === store.currency) {
      const still = new Set([...pendingRows(), ...pendingFees()].map((t) => utcDayKey(t.timestamp)));
      for (const day of firstDays.days) if (still.has(day)) givenUpDays.add(`${firstDays.currency}:${day}`);
    }
    if (backfillRunning === token) backfillRunning = null;
  })();
}

async function backfillPass(accountId, token) {
  const cur = store.currency;
  const days = [...new Set([...pendingRows(), ...pendingFees()].map((t) => utcDayKey(t.timestamp)))];
  const tried = { currency: cur, days };
  if (!days.length) return tried;
  const prices = await resolveDailyPrices(days, cur).catch(() => ({}));
  const missing = days.filter((d) => prices[d] === undefined).sort().reverse().slice(0, 30);
  for (const day of missing) {
    if (backfillRunning !== token || store.accountId !== accountId) return tried;
    const value = await resolveDailyPriceSingle(day, cur).catch(() => null);
    if (value != null) prices[day] = value;
    await sleep(PRICE_REQUEST_SPACING_MS);
  }
  if (store.accountId !== accountId || store.currency !== cur) return tried;
  let changed = false;
  for (const tx of pendingRows()) {
    const dayPrice = prices[utcDayKey(tx.timestamp)];
    if (!Number.isFinite(dayPrice)) continue;
    tx.fiatValue = amountKasOf(tx) * dayPrice;
    tx.fiatCurrency = cur; // priced in the app's currency (K e0ecf6ec)
    tx.notes = settledNote(tx.notes);
    changed = true;
  }
  if (changed) await save();
  let feesChanged = false;
  for (const fee of pendingFees()) {
    const dayPrice = prices[utcDayKey(fee.timestamp)];
    if (!Number.isFinite(dayPrice)) continue;
    fee.fiatValue = (Number(fee.amountSompi) / 1e8) * dayPrice;
    fee.fiatCurrency = cur;
    feesChanged = true;
  }
  if (feesChanged) await saveFees();
  if (changed || feesChanged) emit("data");
  return tried;
}

/** CoinGecko's /coins/kaspa/history for one UTC day (AddToPortfolioSheet's price lookup). */
export async function historicalPrice(ms) {
  try { return await resolveDailyPriceSingle(utcDayKey(ms), store.currency); } catch { return null; }
}
