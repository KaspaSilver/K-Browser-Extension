// What K's approval window shows for a trade Trestly's site asked for (K iOS
// Views/Tokens/TrestlyApprovalSheet.swift, the site's side: not `native`): what goes in and comes
// out as Trestly's own code prepared it, the minimum the site set, the network fee, Trestly's
// warnings. Nothing is signed until Approve; closing the window declines.
//
// Pure (amounts are exact BigInt base units); approve.js draws it. Tested by
// tools/test-trestly-site.mjs.

import { tradeUnits, kasAmountLabel } from "../shared/engine/kusdt-trade.js";
import { formatKusdt } from "../shared/engine/kusdt.js";

const kas = (v) => { const n = tradeUnits(v); return n == null ? "--" : kasAmountLabel(n); };
const kusdt = (v) => { const n = tradeUnits(v); return n == null ? "--" : formatKusdt(n); };
const count = (v) => { const n = tradeUnits(v); return n == null ? "--" : n.toString(); };

export const TRESTLY_APPROVAL_TEXT = Object.freeze({
  asks: "Trestly asks K to",
  requote: "The pool moved, and it now gives less than you approved. Nothing was sent. Check the new numbers.",
  paused: "The pool is paused: swaps and new liquidity are stopped for now. Removing liquidity stays open.",
  noSellFits: "No sell fits until the limit refills.",
  belowMinimum: "The pool pays less than the site's minimum right now, so this would be refused.",
  offRatio: "These amounts are too far off the pool's ratio: what's above it would go to the pool for nothing.",
  unread: "This position couldn't be checked on the Kaspa node. If it isn't there as recorded, the node refuses the removal and nothing is sent.",
  feeShare: "The network fee is more than a tenth of what this moves.",
  noteSwap: "Built and checked by Trestly's own code inside K. If the pool moves first, it quotes again: it goes ahead only at this quote or better, asks you again for less, and never goes below the site's minimum.",
  noteLiquidity: "Built and checked by Trestly's own code inside K. If the pool moves first and gives less, K asks you again; it never takes below 99% of this quote.",
  nodes: "Trestly's code reads this address's coins and sends the trade through public Kaspa nodes (kaspa.stream and its mirrors), not the node chosen in Settings. Those nodes see this address and your IP address.",
});

/** The title: Buy kUSDT / Sell kUSDT, Add to the Pool, Remove from the Pool. */
export function trestlyApprovalTitle(method, prepared) {
  if (method === "kusdt_addLiquidity") return "Add to the Pool";
  if (method === "kusdt_removeLiquidity") return "Remove from the Pool";
  return prepared?.side === "buy" ? "Buy kUSDT" : "Sell kUSDT";
}

/** The rows, as K iOS's sheet: [{ label, value, bold }]. */
export function trestlyApprovalRows({ method, prepared = {}, seen = null } = {}) {
  const p = prepared || {};
  const rows = [];
  if (method === "kusdt_addLiquidity") {
    rows.push({ label: "You Add", value: `${kas(p.kasIn)} + ${kusdt(p.tokensIn)}`, bold: true });
    if (String(p.kasIn) !== String(p.askedKasIn) || String(p.tokensIn) !== String(p.askedTokensIn)) {
      rows.push({ label: "The Site Asked", value: `${kas(p.askedKasIn)} + ${kusdt(p.askedTokensIn)}` });
    }
    rows.push({ label: "Pool Shares", value: count(p.quote) });
    if (seen?.quote != null) rows.push({ label: "You Saw", value: count(seen.quote) });
    rows.push({ label: "Kept in the Position", value: kas(p.positionValue) });
    return rows;
  }
  if (method === "kusdt_removeLiquidity") {
    rows.push({ label: "Pool Shares", value: count(p.shares) });
    rows.push({ label: "You Receive About", value: `${kas(p.kasOut)} + ${kusdt(p.tokensOut)}`, bold: true });
    if (seen) rows.push({ label: "You Saw", value: `${kas(seen.kasOut)} + ${kusdt(seen.tokensOut)}` });
    return rows;
  }
  const buy = p.side === "buy";
  const paid = (v) => (buy ? kas(v) : kusdt(v));
  const received = (v) => (buy ? kusdt(v) : kas(v));
  rows.push({ label: "You Pay", value: paid(p.amountIn) });
  rows.push({ label: "You Receive", value: received(p.quote), bold: true });
  if (seen?.quote != null) rows.push({ label: "You Saw", value: received(seen.quote) });
  rows.push({ label: "Minimum the Site Set", value: received(p.minOut) });
  if (buy) rows.push({ label: "Kept in Your Token", value: kas(p.tokenValue) });
  return rows;
}

/** "about 0.0002 KAS" */
export function trestlyFeeText(prepared) {
  return `about ${kas(prepared?.feeAbout)}`;
}

/** Trestly's warnings for this answer (K iOS `warnings`, the site's wording). */
export function trestlyApprovalWarnings(prepared) {
  const p = prepared || {};
  const list = [];
  if (p.paused === true) list.push(TRESTLY_APPROVAL_TEXT.paused);
  if (typeof p.breaker === "string") {
    let b = null;
    try { b = JSON.parse(p.breaker); } catch { b = null; }
    if (b && typeof b === "object") {
      const fit = tradeUnits(b.fit) ?? 0n;
      list.push(`The pool's circuit breaker lets sells take out at most ${kas(b.maxKasOut)} more right now, so this sell would be refused.`);
      list.push(fit > 0n ? `The most that fits now is ${formatKusdt(fit)}.` : TRESTLY_APPROVAL_TEXT.noSellFits);
    }
  }
  if (p.belowMinimum === true) list.push(TRESTLY_APPROVAL_TEXT.belowMinimum);
  if (p.offRatio === true) list.push(TRESTLY_APPROVAL_TEXT.offRatio);
  if (p.unread === true) list.push(TRESTLY_APPROVAL_TEXT.unread);
  if (p.feeShare === true) list.push(TRESTLY_APPROVAL_TEXT.feeShare);
  return list;
}

/** The note under it: a swap's, or a deposit's or withdrawal's. */
export function trestlyApprovalNote(method) {
  return method === "kusdt_swap" ? TRESTLY_APPROVAL_TEXT.noteSwap : TRESTLY_APPROVAL_TEXT.noteLiquidity;
}

/** Approve stays off while Trestly's answer says the trade would be refused. */
export function trestlyApprovalBlocked(prepared) {
  return prepared?.blocked === true;
}

/** What goes back to the page for a finished trade: their result as plain JSON (txid, amountOut,
 *  shares, confirmed), never more than that. */
export function trestlyTradeResult(result) {
  try {
    const text = JSON.stringify(result);
    return text === undefined || text.length > 100_000 ? null : JSON.parse(text);
  } catch { return null; }
}
