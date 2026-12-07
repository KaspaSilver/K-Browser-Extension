// Add to Portfolio for a swap (K iOS 5d9bb760, owner 2026-12-01; K-Desktop d0adeed
// ui/swap-portfolio.js): the same two steps as a transaction's (src/portfolio.js
// showAddToPortfolio) - which portfolio, then the type, amount, price, date and note to check over.
// A dollar swap brings its own price when the app counts in dollars, else the day's price is looked
// up. Pure, so tools/test-ios-5d9bb760-swap.mjs runs it in plain node.

import { portfolioPrefill, swapSourceTxId } from "../shared/ui/swap-quote.js";
import { swapPortfolioKeys } from "./portfolio-swap-keys.js";

export const SWAP_PORTFOLIO_TEXT = Object.freeze({
  title: "Add to Portfolio",
  added: "Added to Portfolio",
  unreadable: "Couldn't read this swap's amounts",
});

/** The swap as Add to Portfolio's two steps take it (K SwapService.portfolioCandidate), or null when
 *  its amounts can't be read. `currency`: the app's. `sourceAddress`: your own address on the Kaspa
 *  side - where bought Kaspa landed, or (a past Trestly trade, before Trestly closed) the address that traded; a ChangeNOW sale's pay-in
 *  address is ChangeNOW's, so none. `keys`: every key the swap may already be in a portfolio under. */
export function swapPortfolioCandidate(swap, { currency = "usd" } = {}) {
  const prefill = portfolioPrefill(swap);
  if (!prefill || !(prefill.amountKas > 0)) return null;
  const bought = swap.toTicker === "kas";
  const sourceAddress = bought ? String(swap.payoutAddress || "") : (swap.provider === "trestly" ? String(swap.payinAddress || "") : "");
  const pricePerKas = prefill.fiatCurrency && prefill.fiatCurrency === String(currency || "").toLowerCase() && prefill.fiatValue > 0
    ? prefill.fiatValue / prefill.amountKas
    : null;
  return {
    isSwap: true,
    // what the Swap section shows: ChangeNOW's exchange id, or a past Trestly trade's Kaspa txid
    shownId: String(swap.id),
    sourceTxId: swapSourceTxId(swap.id),
    keys: swapPortfolioKeys(swap),
    sourceAddress: sourceAddress || null,
    amountKas: prefill.amountKas,
    type: prefill.type,
    timestamp: prefill.timestamp,
    pricePerKas,
    notes: prefill.notes,
  };
}
