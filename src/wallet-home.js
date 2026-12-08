// The Wallet tab's pieces (K iOS a512e744 WalletView, K-Desktop 032e31d, owner 2026-12-02): one Assets row
// with what everything is worth, opening a row per asset; Portfolio, Your Usernames and
// Buy/Sell History as squares, two across; and Transact, the pill at the bottom whose panel has Send,
// Receive, Request Payment, Swap and Buy with Debit Card. Markup only: popup.js keeps the state.

import { esc, ICONS } from "./ui.js";
import * as wallet from "./wallet.js";
import { IS_TESTNET } from "./net.js";
import { kaspaCoinIconHtml, kusdtCoinIconHtml } from "./kusdt-icons.js";
import { kusdtDollars, KUSDT_DECIMALS } from "../shared/engine/kusdt.js";
import "./wallet-home.css";

const icon = (body, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
// arrow.up / arrow.down / doc.text / arrow.left.arrow.right / creditcard; the pill's arrow.up.arrow.down;
// the squares' chart.pie, lock.shield and clock.arrow.circlepath
export const HOME_ICONS = {
  send: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  receive: icon('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  request: icon('<path d="M14 3.5H7.4A1.9 1.9 0 0 0 5.5 5.4v13.2a1.9 1.9 0 0 0 1.9 1.9h9.2a1.9 1.9 0 0 0 1.9-1.9V8Z"/><path d="M14 3.5V8h4.5M9 13h6M9 16.5h4"/>'),
  swap: icon('<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4"/>'),
  card: icon('<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M2.5 10h19M6 14.5h4"/>'),
  transact: icon('<path d="M8 20V5M4 9l4-4 4 4M16 4v15M12 15l4 4 4-4"/>', 18),
  portfolio: icon('<path d="M11 3.1A9 9 0 1 0 20.9 13H11z"/><path d="M14 2.6V10h7.4A8.6 8.6 0 0 0 14 2.6z"/>'),
  history: icon('<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4.5V8H7"/><path d="M12 7.5V12l3 2"/>'),
};

/** What Kaspa and kUSDT are worth together, in the currency shown: one figure in US dollars; in another
 *  currency the dollars stay beside Kaspa's worth, never added to it. "" on testnet or with no price,
 *  "--" while a balance is unknown (K WalletAssetsRow.worth). `units`: kUSDT's base units. */
export function assetsWorthText({ kaspaSompi, units, price, testnet = IS_TESTNET }) {
  if (testnet || !price?.price) return "";
  if (kaspaSompi == null || units == null) return "--";
  const held = BigInt(units);
  if (String(price.currency || "usd").toLowerCase() === "usd") {
    const dollars = Number(BigInt(kaspaSompi)) / 1e8 * price.price + Number(held) / 10 ** KUSDT_DECIMALS;
    return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(dollars);
  }
  return [wallet.formatFiat(kaspaSompi, price), ...(held > 0n ? [kusdtDollars(held)] : [])].join(" + ");
}

export function assetsRowHtml(worth) {
  return `
    <button class="wallet-balance-list assets-row" id="assets">
      <span class="assets-icons">${kaspaCoinIconHtml(36)}${kusdtCoinIconHtml(36)}</span>
      <span class="assets-copy"><span class="wallet-balance-row-name">Assets</span><span class="assets-hint">Tap to Manage Addresses</span></span>
      <span class="assets-worth" id="assets-worth">${esc(worth)}</span>
      ${ICONS.chevron}
    </button>`;
}

// arrow.up.right, at every square's top right
const SQUARE_ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8.5 7H17v8.5"/></svg>';

/** One square (K iOS 52d9b709, 7d3fc478 WalletSquare), in K's green: its icon in a glowing circle with
 *  its name beside it, bold (owner, 2026-12-08), and the arrow at the top right; the figure big under
 *  them; the icon again big and faint in the corner. `badge`: trusted markup beside the figure, never
 *  beside the name, which it left no room (K audit 2026-12-08-3 L29). */
export function squareHtml({ id, title, icon: glyph, detail = "", badge = "" }) {
  return `
    <button class="wallet-square" id="${id}">
      <span class="wallet-square-top"><span class="wallet-square-icon">${glyph}</span><span class="wallet-square-title">${esc(title)}</span><span class="wallet-square-arrow" aria-hidden="true">${SQUARE_ARROW}</span></span>
      <span class="wallet-square-bottom"><span class="wallet-square-detail">${esc(detail) || "&nbsp;"}</span>${badge}</span>
      <span class="wallet-square-ghost" aria-hidden="true">${glyph}</span>
    </button>`;
}

export function transactPillHtml() {
  return `<div class="transact-bar"><button class="transact-pill" id="transact">${HOME_ICONS.transact}<span>Transact</span></button></div>`;
}
