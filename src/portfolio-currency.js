// Portfolio values and the currency each one is in - the pure half, no DOM or storage, so
// tools/test-ios-portfolio-currency.mjs runs it in node.
//
// K e0ecf6ec (K-Desktop caf31b5, 53c3faa, 15a8b34, audit 2026-11-29 wallet 7 and 9): each row and
// priced fee keeps the currency it was recorded in (`fiatCurrency`, a lowercase code). Rows saved
// before it are stamped once with the currency the app counts in. Nothing is converted: a row shows,
// is edited and is exported in its own currency, and a total that would add two currencies together
// (Total Invested, Total P&L, Avg. Buy Price, this year's realized P&L, Fees Spent) shows "—" with
// MIXED_CURRENCY_NOTE. Holdings and Current Value don't depend on it and still show.

import { csvText } from "./csv-text.js";

/** iOS PortfolioAddressImporter.priceUnavailableNote and the older build's sentinel. */
export const PRICE_PENDING_NOTE = "Price loading, will fill in automatically";
const LEGACY_PRICE_UNAVAILABLE_NOTE = "Price unavailable — set manually";
export function isPricePending(notes) {
  // alone, or after the row's transaction ID (K iOS bbb15042)
  const text = String(notes || "");
  return text.endsWith(PRICE_PENDING_NOTE) || text.endsWith(LEGACY_PRICE_UNAVAILABLE_NOTE);
}
/** An entry from an address has its transaction ID as its note (K iOS bbb15042, K-Desktop c40ee43),
 *  followed by the price marker while its price is still loading. */
export function importedNote(txId, pricePending) {
  return pricePending ? (txId ? `${txId} · ${PRICE_PENDING_NOTE}` : PRICE_PENDING_NOTE) : txId || null;
}
/** A note once the price is in: the marker gone, what came before it kept. */
export function settledNote(notes) {
  let text = String(notes || "");
  for (const marker of [PRICE_PENDING_NOTE, LEGACY_PRICE_UNAVAILABLE_NOTE]) if (text.endsWith(marker)) text = text.slice(0, -marker.length);
  return text.replace(/^[·\s]+|[·\s]+$/g, "") || null;
}

/** Still waiting for its price: the marker, and no value typed over it (audit 2026-12-05 P9: the
 *  backfill decided by the note alone and could overwrite a value the user had entered). */
export function isRowPricePending(tx) {
  return isPricePending(tx?.notes) && !(Number(tx?.fiatValue) > 0);
}
/** The transaction ID a note starts with (an entry from an address, or Add to Portfolio), lowercased;
 *  null when it doesn't start with one. How a CSV restore gets the row's sourceTxId back (audit
 *  2026-12-05 P6). */
export function txIdFromNote(notes) {
  const match = /^([0-9a-f]{64})(?![0-9a-z])/i.exec(String(notes || "").trim());
  return match ? match[1].toLowerCase() : null;
}
/** Under the stats while rows wait for their price: they count as nothing in what was paid. */
export const pendingPriceNote = (count) => `${count} ${count === 1 ? "entry is" : "entries are"} still waiting for a price.`;

/** Every portfolio's rows together, a row from an address once however many portfolios imported it
 *  (audit 2026-12-05 P12: the same Kaspa was counted in each). Keyed on its address, transaction and
 *  type; a row typed in by hand always counts. */
export function uniqueAcrossPortfolios(portfolios) {
  const seen = new Set();
  const rows = [];
  for (const p of portfolios || []) {
    for (const tx of p?.transactions || []) {
      if (tx?.sourceAddress && tx?.sourceTxId) {
        const key = `${tx.sourceAddress}|${tx.sourceTxId}|${tx.type}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      rows.push(tx);
    }
  }
  return rows;
}

export const MIXED_CURRENCY_NOTE = "Some entries are in another currency.";
export const MIXED_CURRENCY_DASH = "—";

/** The app's currencies (iOS AppCurrency, src/settings.js CURRENCIES): what a CSV's Currency
 *  column or header may name. */
export const APP_CURRENCY_CODES = Object.freeze([
  "usd", "eur", "gbp", "jpy", "cny", "aud", "cad", "chf", "hkd", "inr",
  "krw", "sgd", "idr", "nzd", "mxn", "brl", "rub", "try", "zar", "btc",
]);
export const isAppCurrency = (code) => APP_CURRENCY_CODES.includes(String(code || "").toLowerCase());

// --- zero-decimal currencies and rounding (K e0ecf6ec CurrencyFormat, K-Desktop 53c3faa) ---------

/** The zero-decimal currencies the app offers: the yen, won and rupiah. */
export const ZERO_DECIMAL_CURRENCIES = Object.freeze(new Set(["jpy", "krw", "idr"]));

/** How many decimals `currency` shows: none for a zero-decimal one, else `decimals`. */
export function fiatDecimalsFor(currency, decimals = 2) {
  return ZERO_DECIMAL_CURRENCIES.has(String(currency || "").toLowerCase()) ? 0 : decimals;
}

/** `value` rounded to `decimals` places, half away from zero as Swift's rounded(), with no
 *  negative zero (K e0ecf6ec roundedForDisplay). */
export function roundedForDisplay(value, decimals) {
  const v = Number(value);
  if (!Number.isFinite(v)) return v;
  const factor = 10 ** Math.max(0, decimals);
  const rounded = (Math.sign(v) * Math.round(Math.abs(v) * factor)) / factor;
  return Number.isFinite(rounded) ? (rounded === 0 ? 0 : rounded) : v;
}

/** Bitcoin's decimals: eight, more for a sliver so its digits show. */
export function bitcoinDecimals(magnitude) {
  return magnitude > 0 && magnitude < 0.0001 ? Math.min(12, Math.max(8, Math.ceil(-Math.log10(magnitude)) + 3)) : 8;
}

/** `value` as a money figure shows it, for its colour and its "+": what rounds to nothing is neither
 *  a gain nor a loss (K e0ecf6ec PortfolioFormat.displayed). */
export function displayedFiat(value, code) {
  const v = Number(value) || 0;
  if (String(code || "").toLowerCase() === "btc") return roundedForDisplay(v, bitcoinDecimals(Math.abs(v)));
  return roundedForDisplay(v, fiatDecimalsFor(code, 2));
}

/** A percent to `decimals` places, never "-0.0" (K e0ecf6ec PortfolioView.percent). */
export function percentFixed(value, decimals = 1) {
  return roundedForDisplay(Number(value) || 0, decimals).toFixed(decimals);
}

// --- the figures (iOS PortfolioFormat; K e0ecf6ec, K-Desktop caf31b5 and 53c3faa) ------------------
// `symbol` is the currency's sign ("$", "¥"); the sign of a value goes on only when the figure as
// shown isn't zero, so nothing reads "-$0.00", "-¥0" or "-₿0.00000000".

/** Bitcoin in full: eight decimals, more for a sliver. */
export function bitcoinText(value) {
  const v = Number(value) || 0;
  const text = Math.abs(v).toFixed(bitcoinDecimals(Math.abs(v)));
  return `${v < 0 && /[1-9]/.test(text) ? "-" : ""}₿${text}`;
}

/** Sign, symbol, grouped decimals - two, none for a zero-decimal currency: -$1,234.56, ¥1,235. */
export function moneyText(value, code, symbol) {
  if (String(code || "").toLowerCase() === "btc") return bitcoinText(value);
  const v = Number(value) || 0;
  const decimals = fiatDecimalsFor(code, 2);
  const magnitude = Math.abs(v).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${v < 0 && /[1-9]/.test(magnitude) ? "-" : ""}${symbol}${magnitude}`;
}

/** Per-KAS price: five decimals under 1, else the currency's own - a zero-decimal one keeps two
 *  under 100, so ¥15.23 isn't ¥15 (K e0ecf6ec) - no grouping. */
export function priceText(value, code, symbol) {
  if (String(code || "").toLowerCase() === "btc") return bitcoinText(value);
  const v = Number(value) || 0;
  const magnitude = Math.abs(v);
  const minor = fiatDecimalsFor(code, 2);
  const decimals = magnitude < 1 ? 5 : minor === 0 && magnitude < 100 ? 2 : minor;
  const rounded = roundedForDisplay(v, decimals);
  return `${rounded < 0 ? "-" : ""}${symbol}${Math.abs(rounded).toFixed(decimals)}`;
}

/** $1.23K, $45.6M: a zero-decimal currency's figure under a thousand is whole (K e0ecf6ec). */
export function compactMoneyText(value, code, symbol) {
  const v = Number(value) || 0;
  const magnitude = Math.abs(v);
  const [scaled, suffix] = magnitude >= 1e12 ? [magnitude / 1e12, "T"] : magnitude >= 1e9 ? [magnitude / 1e9, "B"]
    : magnitude >= 1e6 ? [magnitude / 1e6, "M"] : magnitude >= 1e3 ? [magnitude / 1e3, "K"] : [magnitude, ""];
  const decimals = !suffix && fiatDecimalsFor(code, 2) === 0 ? 0 : scaled < 10 ? 2 : scaled < 100 ? 1 : 0;
  const text = scaled.toFixed(decimals);
  return `${v < 0 && /[1-9]/.test(text) ? "-" : ""}${symbol}${text}${suffix}`;
}

// --- each value's currency ------------------------------------------------------------------------

/** A row's stored currency: a lowercase code, or null when the row predates it or carries
 *  something else. */
export function portfolioFiatCurrency(value) {
  const code = String(value ?? "").trim().toLowerCase();
  return /^[a-z]{3,5}$/.test(code) ? code : null;
}

/** The currency a row's (or fee's) value is in: its own, else `app` (a row saved before it carried
 *  one is stamped on load, so that is only ever a moment). */
export function rowCurrencyOf(row, app) {
  return portfolioFiatCurrency(row?.fiatCurrency) || portfolioFiatCurrency(app) || "usd";
}

/** True when `row`'s value can be added to figures in `currency` (K e0ecf6ec fiatIsIn). */
export function fiatIsIn(row, currency) {
  const own = portfolioFiatCurrency(row?.fiatCurrency);
  return own === null || own === portfolioFiatCurrency(currency);
}

/** K e0ecf6ec hasFiatCurrencyMismatch: a buy or sell whose value is in another currency than
 *  `currency`. Transfers are left out (counted nowhere), and so are rows whose price is still
 *  loading: they count 0 and the backfill prices them in the app currency. */
export function fiatCurrencyMismatch(transactions, currency, isPending = (tx) => isPricePending(tx?.notes)) {
  return (transactions || []).some((tx) => Boolean(tx) && tx.type !== "transfer" && !isPending(tx) && !fiatIsIn(tx, currency));
}

/** K e0ecf6ec feeSummary.fiatCurrencyMismatch: a priced fee in another currency than `currency`.
 *  An unpriced fee has no currency yet. */
export function feeFiatMismatch(fee, currency) {
  return fee?.fiatValue !== null && fee?.fiatValue !== undefined && !fiatIsIn(fee, currency);
}

/** Every row without a currency gets `code`, in place: the portfolios' transactions and the priced
 *  fees (an unpriced one gets its currency when it's priced). True when any changed - the one-time
 *  migration for rows saved before fiatCurrency, and for rows arriving without one. */
export function stampFiatCurrency(portfolios = [], fees = [], code) {
  const currency = portfolioFiatCurrency(code);
  if (!currency) return false;
  let changed = false;
  for (const p of portfolios || []) {
    for (const t of p?.transactions || []) {
      if (!t || portfolioFiatCurrency(t.fiatCurrency)) continue;
      t.fiatCurrency = currency;
      changed = true;
    }
  }
  for (const f of fees || []) {
    if (!f || portfolioFiatCurrency(f.fiatCurrency) || f.fiatValue === null || f.fiatValue === undefined) continue;
    f.fiatCurrency = currency;
    changed = true;
  }
  return changed;
}

// --- row ids (K-Desktop caf31b5, audit 2026-11-29 wallet 8) ---------------------------------------

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A new row or portfolio id: an uppercase UUID, as iOS writes them. */
export function newUuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID().toUpperCase();
  const b = new Uint8Array(16);
  globalThis.crypto?.getRandomValues?.(b);
  if (!b.some(Boolean)) for (let i = 0; i < 16; i += 1) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const s = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`.toUpperCase();
}

/** A UUID worked out from a row id that isn't one (an older build's): the same id always gives the
 *  same UUID, so the row keeps one id everywhere, and nothing but a UUID reaches the page's
 *  attributes (K-Desktop caf31b5 uuidForRowId). */
export function uuidForRowId(raw) {
  const text = String(raw ?? "");
  // cyrb128: four 32-bit lanes from the text
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < text.length; i++) {
    const k = text.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  const hex = [h1 ^ h2 ^ h3 ^ h4, h2 ^ h1, h3 ^ h1, h4 ^ h1].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("").split("");
  hex[12] = "4";
  hex[16] = "89ab"[parseInt(hex[16], 16) & 3];
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`.toUpperCase();
}

/** A stored row id as it is kept: a UUID as is, any other id its stable UUID; "" when none. */
export function rowIdOf(raw) {
  const id = String(raw ?? "").trim();
  return !id ? "" : UUID_RE.test(id) ? id : uuidForRowId(id);
}

// --- the math (PortfolioViewModel's static functions) ---------------------------------------------

/** Holdings, cost and P&L over `transactions` at `currentPrice` (in `currency`). The sums add the
 *  stored values as they are; `fiatCurrencyMismatch` says when that added two currencies together
 *  (K e0ecf6ec), and the screens show "—" for those figures then. */
export function computeSummary(transactions, currentPrice, currency = "usd") {
  let holdingsSompi = 0n;
  let boughtSompi = 0n;
  let totalInvested = 0;
  let totalProceeds = 0;
  // buys and sells still at 0 for want of a price: what was paid isn't known yet (audit 2026-12-05 P4)
  let pendingPriceCount = 0;
  for (const tx of transactions) {
    const amount = BigInt(tx.amountSompi || "0");
    if (tx.type === "sell") { holdingsSompi -= amount; totalProceeds += tx.fiatValue; }
    else if (tx.type === "buy") { holdingsSompi += amount; totalInvested += tx.fiatValue; boughtSompi += amount; }
    // transfer: your own KAS changing address - no holdings, cost or profit move
    if ((tx.type === "buy" || tx.type === "sell") && isRowPricePending(tx)) pendingPriceCount += 1;
  }
  const holdingsKas = Number(holdingsSompi) / 1e8;
  const totalBoughtKas = Number(boughtSompi) / 1e8;
  // no price yet (or it couldn't be loaded): the value and P&L are unknown, never $0 and a 100%
  // loss (audit 2026-11-13). Holdings with nothing in them are worth 0 at any price.
  const priced = currentPrice != null && Number.isFinite(currentPrice) && currentPrice > 0;
  const currentValue = priced ? holdingsKas * currentPrice : holdingsSompi === 0n ? 0 : null;
  const totalPL = currentValue == null ? null : (currentValue + totalProceeds) - totalInvested;
  return {
    holdingsKas, totalInvested, totalProceeds, currentValue, totalPL,
    totalPLPercent: totalPL == null ? null : totalInvested > 0 ? (totalPL / totalInvested) * 100 : 0,
    averageBuyPrice: totalBoughtKas > 0 ? totalInvested / totalBoughtKas : null,
    fiatCurrencyMismatch: fiatCurrencyMismatch(transactions, currency),
    pendingPriceCount,
  };
}

/**
 * FIFO realized profit and loss for the sells dated in `year` (computeRealizedPL). Every buy, from
 * any year, is a lot; each sell, from any year, takes from the oldest lots first, but only this
 * year's sells add to the result. Same timestamp: the buy goes first. A sell larger than the lots
 * left counts the rest at zero cost (uncoveredKas). Transfers are skipped. `fiatCurrencyMismatch`:
 * a buy or sell in another currency than `currency`, so the sums would mix two (K e0ecf6ec).
 */
export function computeRealizedPL(transactions, year, currency = "usd") {
  const result = { year, proceeds: 0, costBasis: 0, sellCount: 0, uncoveredKas: 0, pendingPriceCount: 0, amount: 0, fiatCurrencyMismatch: false };
  const lots = [];
  let lotStart = 0;
  let uncovered = 0n;
  const ordered = [...transactions].sort((a, b) => (a.timestamp === b.timestamp
    ? (a.type === "buy" && b.type === "sell" ? -1 : b.type === "buy" && a.type === "sell" ? 1 : 0)
    : a.timestamp - b.timestamp));
  for (const tx of ordered) {
    const sompi = BigInt(tx.amountSompi || "0");
    if (tx.type === "buy") {
      if (sompi <= 0n) continue;
      lots.push({ sompi, costPerSompi: tx.fiatValue / Number(sompi) });
      if (isPricePending(tx.notes)) result.pendingPriceCount += 1;
    } else if (tx.type === "sell") {
      let remaining = sompi;
      let cost = 0;
      while (remaining > 0n && lotStart < lots.length) {
        const lot = lots[lotStart];
        const take = remaining < lot.sompi ? remaining : lot.sompi;
        cost += Number(take) * lot.costPerSompi;
        lot.sompi -= take;
        remaining -= take;
        if (lot.sompi === 0n) lotStart += 1;
      }
      if (new Date(tx.timestamp).getFullYear() !== year) continue;
      result.proceeds += tx.fiatValue;
      result.costBasis += cost;
      result.sellCount += 1;
      if (remaining > 0n) uncovered += remaining;
      if (isPricePending(tx.notes)) result.pendingPriceCount += 1;
    }
  }
  result.uncoveredKas = Number(uncovered) / 1e8;
  result.amount = result.proceeds - result.costBasis;
  result.fiatCurrencyMismatch = fiatCurrencyMismatch(transactions, currency);
  return result;
}

/** The Fees Spent card's numbers for one portfolio (iOS feeSummary); `fiatCurrencyMismatch` when a
 *  priced fee is in another currency than `currency`, so the total isn't one figure. */
export function computeFeeSummary(fees, portfolioId, currency = "usd") {
  const summary = { totalKas: 0, totalFiat: 0, count: 0, unpricedCount: 0, fiatCurrencyMismatch: false };
  for (const fee of fees || []) {
    if (fee.portfolioId !== portfolioId) continue;
    summary.totalKas += Number(fee.amountSompi) / 1e8;
    summary.count += 1;
    if (fee.fiatValue == null) { summary.unpricedCount += 1; continue; }
    summary.totalFiat += fee.fiatValue;
    if (feeFiatMismatch(fee, currency)) summary.fiatCurrencyMismatch = true;
  }
  return summary;
}

// --- CSV currency (K e0ecf6ec exportCsv / headerCurrency, K-Desktop 53c3faa, 15a8b34) -------------

/** The last column of an export from here: each row's currency code ("EUR"), so rows keep their
 *  currency through a re-import. Read by name. */
export const CSV_CURRENCY_COLUMN = "Currency";

/** The export's header: the money columns name `code`. */
export function csvHeader(code, portfolioColumn = "Portfolio") {
  return `Date (UTC+0:00),Token,Type,Price (${code}),Amount,Total value (${code}),Fee,Fee Currency,Notes,${portfolioColumn},${CSV_CURRENCY_COLUMN}`;
}

/** The currency a CSV header's money columns name - "Total value (EUR)", as CoinMarketCap writes
 *  it - lowercased, when `known(code)` takes it; else null. */
export function csvHeaderCurrency(headerFields, known = isAppCurrency) {
  for (const field of headerFields || []) {
    const text = String(field);
    if (!/value|price/i.test(text)) continue;
    const match = /\(([^()]*)\)\s*$/.exec(text);
    const code = portfolioFiatCurrency(match?.[1]);
    if (code && known(code)) return code;
  }
  return null;
}

const pad2 = (n) => String(n).padStart(2, "0");
/** Swift's Double description: integral values keep ".0", others print shortest round-trip. */
export function swiftDouble(value) {
  const v = Number(value) || 0;
  if (Number.isInteger(v) && Math.abs(v) < 1e16) return `${v}.0`;
  return String(v);
}

/**
 * One portfolio's rows as the CSV text, oldest first, its name and then each row's currency in the
 * last columns. Each row is written in the currency it was recorded in (K e0ecf6ec exportCsv,
 * K-Desktop 53c3faa / 15a8b34): its own code as its Fee Currency and in the Currency column, a row
 * without one in `appCurrency`. The header names the rows' currency when they share one, else the
 * app's (it said USD whatever the figures were in). Notes and the name are written defused (csvText).
 */
export function csvExportText(transactions, portfolioName, appCurrency = "usd", portfolioColumn = "Portfolio") {
  const app = portfolioFiatCurrency(appCurrency) || "usd";
  const rows = [...(transactions || [])].sort((a, b) => a.timestamp - b.timestamp);
  const name = csvText(portfolioName ?? "");
  const codes = new Set();
  const lines = rows.map((tx) => {
    const d = new Date(tx.timestamp);
    const date = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
    const amount = Number(tx.amountSompi || 0) / 1e8;
    const fiat = Number(tx.fiatValue) || 0;
    const perKas = amount !== 0 ? fiat / amount : 0;
    const code = rowCurrencyOf(tx, app).toUpperCase();
    codes.add(code);
    return `"${date}","KAS","${tx.type}","${swiftDouble(perKas)}","${swiftDouble(amount)}","${swiftDouble(fiat)}","0.00","${code}","${csvText(tx.notes || "")}","${name}","${code}"\n`;
  });
  const headerCode = codes.size === 1 ? [...codes][0] : app.toUpperCase();
  return `${csvHeader(headerCode, portfolioColumn)}\n${lines.join("")}`;
}
