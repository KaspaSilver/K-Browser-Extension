// The Wallet tab's pieces (K iOS a512e744 WalletView, K-Desktop 032e31d, owner 2026-12-02): the Kaspa
// row with what it holds, opening Manage Addresses (K iOS cf8b57dd, ea45b47c: Assets with kUSDT beside
// it until Trestly closed); Portfolio, Your Usernames and Buy/Sell History as squares, two across, in
// K's green (K iOS 52d9b709); and Transact, the pill at the bottom whose panel has Send, Receive,
// Request Payment, Swap and Buy. Markup only: popup.js keeps the state.

import { esc, ICONS } from "./ui.js";
import "./wallet-home.css";

const icon = (body, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
// arrow.up / arrow.down / doc.text / arrow.left.arrow.right / cart; the pill's arrow.up.arrow.down;
// the squares' chart.pie and clock.arrow.circlepath
export const HOME_ICONS = {
  send: icon('<path d="M12 19V5M6 11l6-6 6 6"/>'),
  receive: icon('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  request: icon('<path d="M14 3.5H7.4A1.9 1.9 0 0 0 5.5 5.4v13.2a1.9 1.9 0 0 0 1.9 1.9h9.2a1.9 1.9 0 0 0 1.9-1.9V8Z"/><path d="M14 3.5V8h4.5M9 13h6M9 16.5h4"/>'),
  swap: icon('<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4"/>'),
  cart: icon('<path d="M3 4h2.2l2.3 11.2a1.6 1.6 0 0 0 1.6 1.3h8.3a1.6 1.6 0 0 0 1.6-1.2L20.8 8H6.2"/><circle cx="9.5" cy="20" r="1.2"/><circle cx="17" cy="20" r="1.2"/>'),
  transact: icon('<path d="M8 20V5M4 9l4-4 4 4M16 4v15M12 15l4 4 4-4"/>', 18),
  portfolio: icon('<path d="M11 3.1A9 9 0 1 0 20.9 13H11z"/><path d="M14 2.6V10h7.4A8.6 8.6 0 0 0 14 2.6z"/>'),
  history: icon('<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3.5 4.5V8H7"/><path d="M12 7.5V12l3 2"/>'),
};
// arrow.up.right, a square's corner when it has no badge
const SQUARE_ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M8.5 7H17v8.5"/></svg>';

/** The Kaspa logo as a round icon (the toolbar's, public/icons). */
export function kaspaCoinIconHtml(size = 40) {
  return `<span class="kaspa-coin" style="--kaspa-coin:${Number(size) || 40}px" aria-hidden="true"><img src="icons/kaspa-logo.png" alt=""></span>`;
}

/**
 * The Kaspa row (K iOS ea45b47c WalletAssetsRow): the logo; "Kaspa" with its worth beside it; the
 * whole balance on a line of its own, the card's width, so a long one isn't cut; "Tap to Manage
 * Addresses" under it. `amount`: "1,234.5 KAS" or "--"; `worth`: "" on testnet or with no price.
 */
export function kaspaRowHtml({ amount, worth = "" }) {
  return `
    <button class="wallet-balance-list kaspa-row" id="kaspa-row" aria-label="Kaspa balance, open Manage Addresses">
      ${kaspaCoinIconHtml(36)}
      <span class="kaspa-row-copy">
        <span class="kaspa-row-head"><span class="wallet-balance-row-name">Kaspa</span><span class="kaspa-row-worth" id="kaspa-row-worth">${esc(worth)}</span></span>
        <span class="kaspa-row-amount">${esc(amount)}</span>
        <span class="kaspa-row-hint">Tap to Manage Addresses</span>
      </span>
      ${ICONS.chevron}
    </button>`;
}

/** One square (K iOS 52d9b709 WalletSquare): its icon in a glowing circle, the figure big over its
 *  name, the icon again big and faint in the corner. `badge`: trusted markup at the top right, in
 *  place of the arrow. */
export function squareHtml({ id, title, icon: glyph, detail = "", badge = "" }) {
  return `
    <button class="wallet-square" id="${id}">
      <span class="wallet-square-top"><span class="wallet-square-icon">${glyph}</span>${badge || `<span class="wallet-square-arrow" aria-hidden="true">${SQUARE_ARROW}</span>`}</span>
      <span class="wallet-square-detail">${esc(detail) || "&nbsp;"}</span>
      <span class="wallet-square-title">${esc(title)}</span>
      <span class="wallet-square-ghost" aria-hidden="true">${glyph}</span>
    </button>`;
}

export function transactPillHtml() {
  return `<div class="transact-bar"><button class="transact-pill" id="transact">${HOME_ICONS.transact}<span>Transact</span></button></div>`;
}
