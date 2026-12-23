// Buy/Sell History as saved, per chatting address: read and written without the Buy/Sell screens, so
// the Wallet can show its count (K iOS 5d9bb760 SwapService.savedHistoryCount).
//
// Every change reads the saved list again first. A swap still being made when Swap is closed files
// itself from a screen that is gone (K 46bde0ad, audit 2026-12-01-3 W1), and the popup and a tab can
// both be open: a list kept from before is never written over what the other saved since.

import { changeNowFinalAmount } from "../shared/ui/swap-quote.js";

export const SWAP_HISTORY_KEY = "kachat-swap-history-v1"; // then ":<chatting address, lower case>"

const keyFor = (main) => (main ? `${SWAP_HISTORY_KEY}:${String(main).toLowerCase()}` : "");
// lists storage wouldn't take (full or blocked), kept for as long as the page is open: an order just
// made still shows its deposit
const unsaved = new Map();
const listeners = new Set();

const newestFirst = (list) => list.sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0));

/** The account's orders, newest first; [] without any. */
export function readSwapHistory(main) {
  const key = keyFor(main);
  if (!key) return [];
  if (unsaved.has(key)) return structuredClone(unsaved.get(key));
  let list = null;
  try { list = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { list = null; }
  return newestFirst((Array.isArray(list) ? list : []).filter((swap) => swap && typeof swap === "object" && swap.id != null));
}

/** How many orders Buy/Sell History holds, for the Wallet's card: only what's saved is read. */
export function savedHistoryCount(main) {
  return readSwapHistory(main).length;
}

/** `change(list)` on the list as saved now: it edits it in place or answers a new one; false leaves
 *  it as it was, nothing written. -> the list as it is after. */
export function updateSwapHistory(main, change) {
  const key = keyFor(main);
  const list = readSwapHistory(main);
  const answer = change(list);
  if (answer === false || !key) return Array.isArray(answer) ? answer : list;
  const next = newestFirst(Array.isArray(answer) ? answer : list);
  try {
    localStorage.setItem(key, JSON.stringify(next));
    unsaved.delete(key);
  } catch {
    unsaved.set(key, structuredClone(next));
  }
  for (const fn of [...listeners]) { try { fn(String(main)); } catch { /* a listener's own problem */ } }
  return next;
}

/** fn(main) after each change made in this window. Returns an unsubscribe. */
export function onSwapHistoryChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** ChangeNOW's status answer noted on its order: the status, and once finished the amounts that really
 *  moved in place of the quote's (K 46bde0ad SwapService, audit
 *  2026-12-01-3 W5). True when something changed; else the list needn't be saved. */
export function noteChangeNowStatus(order, response) {
  const status = response?.status || null;
  if (!order || !status) return false;
  let moved = order.status !== status;
  order.status = status;
  if (String(status).toLowerCase() === "finished") {
    const from = changeNowFinalAmount(response.amountFrom);
    const to = changeNowFinalAmount(response.amountTo);
    if (from && from !== order.fromAmount) { order.fromAmount = from; moved = true; }
    if (to && to !== order.toAmount) { order.toAmount = to; moved = true; }
  }
  return moved;
}

/** "Couldn't reach ChangeNOW. Last checked 3:04 PM." (its day too when that isn't today), or the plain words when it
 *  never answered (K iOS SwapDepositScreen unreachableText, audit 2026-12-10-5 M11). */
export function changeNowUnreachableText(lastChecked, now = Date.now()) {
  if (!lastChecked) return "Couldn't reach ChangeNOW - try again";
  const at = new Date(lastChecked);
  const today = at.toDateString() === new Date(now).toDateString();
  return `Couldn't reach ChangeNOW. Last checked ${at.toLocaleString(undefined, { ...(today ? {} : { dateStyle: "medium" }), timeStyle: "short" })}.`;
}
