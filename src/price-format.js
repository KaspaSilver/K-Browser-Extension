// How the Kaspa price and its charts write money - the pure half, no DOM or storage, so node tests
// run it (K iOS PortfolioFormat / CurrencyFormat, K e0ecf6ec; K-Desktop caf31b5, 53c3faa). It came out
// of the Portfolio files when Portfolio left the extension (owner, 2026-12-13): the Wallet's Kaspa Price
// card and its chart still use it.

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
