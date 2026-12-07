// The keys a swap or a Kaspa transaction may be in a portfolio under (K iOS 46bde0ad SwapService
// kaspaTxIds(of:), isInPortfolio, portfolioKeys(forKaspaTxId:), kaspaTxIdsHeldAsSwaps(keys:);
// K-Desktop 76e344e ui/portfolio-swap-keys.js; audits 2026-12-01-2 M11 and -3 W2). Buy/Sell History's
// Add to Portfolio records a swap as `changenow:<id>`; the same money can also come in from the
// address's history under its Kaspa txid (a Trestly trade's id is its Kaspa txid; a ChangeNOW sale K
// paid has its own kasSendTxId). `history`: the account's saved orders (src/swap-history.js).
// Pure, so tools/test-ios-46bde0ad-portfolio.mjs runs it under node.

import { swapSourceTxId } from "../shared/ui/swap-quote.js";

const TXID = /^[0-9a-f]{64}$/i;

/** A swap's Kaspa transactions (K kaspaTxIds(of:)): a past Trestly trade's own id, and the deposit K
 *  paid (kasSendTxId; "sent" when K doesn't know it isn't one). */
export function swapKaspaTxIds(swap) {
  const ids = [];
  if (swap?.provider === "trestly" && TXID.test(String(swap.id))) ids.push(String(swap.id));
  const sent = String(swap?.kasSendTxId || "");
  if (TXID.test(sent) && !ids.includes(sent)) ids.push(sent);
  return ids;
}

/** Every key a portfolio may hold this swap under: its swap key, then its Kaspa transactions. */
export function swapPortfolioKeys(swap) {
  return swap ? [swapSourceTxId(swap.id), ...swapKaspaTxIds(swap)] : [];
}

/** Whether a portfolio holding `keys` (its rows' sourceTxIds) holds this swap (K isInPortfolio). */
export function swapHeldUnderKeys(swap, keys) {
  return Boolean(keys?.size) && swapPortfolioKeys(swap).some((key) => keys.has(key));
}

/** The other keys a Kaspa transaction may be in a portfolio under (K portfolioKeys(forKaspaTxId:)):
 *  the swap it was part of, added from Buy/Sell History - a Trestly trade with this txid, or a
 *  ChangeNOW sale whose deposit K paid with it. */
export function portfolioKeysForKaspaTxId(txId, history = []) {
  const id = String(txId || "").trim();
  if (!id) return [];
  const keys = [swapSourceTxId(id)];
  for (const swap of history || []) {
    if (String(swap?.id) !== id && String(swap?.kasSendTxId || "") === id) keys.push(swapSourceTxId(swap.id));
  }
  return keys;
}

/** The Kaspa transactions of the account's swaps that `keys` (one portfolio's sourceTxIds) already
 *  hold as a swap (K kaspaTxIdsHeldAsSwaps(keys:)): Import Address leaves these out, so a swap isn't
 *  counted twice (audit 2026-12-01-3 W2). */
export function kaspaTxIdsHeldAsSwaps(keys, history = []) {
  const ids = new Set();
  if (!keys?.size) return ids;
  for (const swap of history || []) {
    if (swapHeldUnderKeys(swap, keys)) for (const id of swapKaspaTxIds(swap)) ids.add(id);
  }
  return ids;
}
