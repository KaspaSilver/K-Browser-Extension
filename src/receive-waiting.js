// Fresh receive addresses and the Wallet tab's choices (K iOS 09c9e601 / e0ecf6ec, as K-Desktop
// ui/receive-waiting.js has them at 6dfa609, caf31b5 and 53c3faa).
//
// A fresh receive address waits off Manage Addresses until its first payment (owner 2026-11-28):
// Receive's Fresh Address and a swap's payout are revealed (so
// they're watched for payments) but hidden while they hold nothing, and come back by themselves once
// they hold Kaspa (WalletManager.hideWaitingReceiveAddress / revealSpendingAddress(shown:)). Only a
// slot the call newly revealed, or one already hidden, is hidden: an address you picked or showed by
// hand stays as it is. Hiding or showing one by hand forgets it; Hide All forgets them all.
//
// Fresh addresses are never handed out twice (K e0ecf6ec): every receive address ever handed out
// to wait, Receive's own pointer, and the fresh slots another screen shows but hasn't revealed yet
// (a swap's payout) are skipped by every other hand-out. (Receive kUSDT and the debit
// card buy held slots too, until Trestly closed, K iOS cf8b57dd.)
//
// Pure: wallet.js keeps the lists in the account's spending record (removed with the account) and
// the holds in this page's memory. Tested by tools/test-ios-wallet-home-receive.mjs.


/** A clean list of public indices: whole, not negative, each once, sorted. */
export function indexList(values) {
  const list = Array.isArray(values) || values instanceof Set ? [...values] : [];
  return [...new Set(list.map(Number).filter((n) => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b);
}

/** The slots already handed out to be paid (K-Desktop caf31b5, K e0ecf6ec isFreshRegularIndexTaken):
 *  the waiting fresh receive addresses, Receive's stored pointer, plus `extra` (every receive address
 *  ever handed out, and the fresh slots a screen holds). */
export function reservedReceiveIndices(waiting = [], pointer = null, extra = []) {
  const set = new Set(indexList([...(waiting || []), ...(extra || [])]));
  const p = Number(pointer);
  if (pointer != null && pointer !== "" && Number.isInteger(p) && p >= 0) set.add(p);
  return set;
}

/** Who holds a fresh slot it shows but hasn't revealed yet (K e0ecf6ec FreshSlotPurpose): a swap's
 *  payout alone, since the card buy and Receive kUSDT left with kUSDT and Receive claims a quantum
 *  slot as it picks it (K cf8b57dd). */
export const FRESH_SLOT_PURPOSE = Object.freeze({ swapPayout: "swapPayout" });

/** The next fresh regular slot (Manage Addresses' Generate, a swap's payout): past every revealed regular slot, skipping
 *  the ones `takenIndices` names. Moved from shared/ui/kusdt-wallet.js when kUSDT left K (K cf8b57dd, K-Desktop b9fb0de). */
export function freshRegularIndex(maxIndex, takenIndices = []) {
  const taken = new Set(takenIndices.map(Number));
  let index = Math.max(-1, Number(maxIndex)) + 1;
  while (taken.has(index)) index += 1;
  return index;
}

/** Why no fresh slot was handed out (audit 2026-11-29 #4). */
export const FRESH_SLOT_UNCHECKED_MESSAGE = "K couldn't check that a fresh address was never used. Check your connection and try again.";
export const FRESH_SLOT_ALL_USED_MESSAGE = "K couldn't find a fresh address: the next ones have all been used. Choose an address instead.";

/** The first slot from `start` the network says was never used (audit 2026-11-29 #4), every candidate checked, the last
 *  one too: `usedState(index)` answers true (used), false (never used) or null (couldn't tell), and a null is asked once
 *  more before the search stops - a slot that can't be checked is never taken as fresh. `next(index)` is the candidate
 *  after `index`. Resolves { index } or { index: null, reason: "unchecked" | "allUsed" | "noAddress" } (`usedState`
 *  answering undefined: there's no address there). */
export async function firstVerifiedFreshIndex({ start, next = (i) => i + 1, usedState, tries = 20 } = {}) {
  let index = start;
  for (let n = 0; n < tries; n += 1) {
    let used = await usedState(index);
    if (used === undefined) return { index: null, reason: "noAddress" };
    if (typeof used !== "boolean") used = await usedState(index);
    if (typeof used !== "boolean") return { index: null, reason: "unchecked" };
    if (used === false) return { index };
    index = next(index);
  }
  return { index: null, reason: "allUsed" };
}

/**
 * The fresh regular slots shown on a screen and not yet revealed (K e0ecf6ec holdFreshRegularIndex /
 * releaseFreshRegularIndex): in memory, one per purpose and account. Every other hand-out skips them
 * (`indices(owner, { except })`), so two flows open at once never show the same address.
 */
export function createFreshSlotHolds() {
  const holds = new Map(); // `${owner}|${purpose}` -> public index
  const keyOf = (owner, purpose) => `${owner}|${purpose}`;
  return {
    hold(owner, purpose, index) {
      if (!owner || !purpose || !Number.isInteger(index) || index < 0) return;
      holds.set(keyOf(owner, purpose), index);
    },
    held(owner, purpose) {
      const index = owner && purpose ? holds.get(keyOf(owner, purpose)) : undefined;
      return Number.isInteger(index) ? index : null;
    },
    release(owner, purpose) {
      if (owner && purpose) holds.delete(keyOf(owner, purpose));
    },
    /** `purpose`'s hold on every account (a page leaving its account). */
    releaseEverywhere(purpose = null) {
      for (const key of [...holds.keys()]) if (!purpose || key.endsWith(`|${purpose}`)) holds.delete(key);
    },
    /** The slots `owner`'s screens hold, but `except`'s own. */
    indices(owner, { except = null } = {}) {
      const out = new Set();
      if (!owner) return out;
      const prefix = `${owner}|`;
      const own = except ? keyOf(owner, except) : null;
      for (const [key, index] of holds) if (key.startsWith(prefix) && key !== own) out.add(index);
      return out;
    },
  };
}

/**
 * The waiting addresses that now hold Kaspa come back (K getSpendingAddressList): `kasOf(index)`
 * answers the balance (a number or BigInt, or null when unknown; unknown never counts as funded).
 * -> { released, waiting, hidden }: the indices shown again, and the lists after.
 */
export function releaseFundedWaiting(waiting, hidden, kasOf) {
  const released = indexList(waiting).filter((index) => {
    const kas = kasOf(index);
    return kas != null && Number(kas) > 0;
  });
  if (!released.length) return { released, waiting: indexList(waiting), hidden: indexList(hidden) };
  const gone = new Set(released);
  return {
    released,
    waiting: indexList(waiting).filter((i) => !gone.has(i)),
    hidden: indexList(hidden).filter((i) => !gone.has(i)),
  };
}

/** Whether the top bar shows Tap To Fund Your Chatting Address (K FundOrBalance): a chatting
 *  balance known to be exactly 0 (never "--" while it loads), or a fund flow still open from it
 *  (audit 2026-11-28 H1: the Kaspa arriving mustn't swap the button out under its own sheet). */
export function showsFundButton(chattingSompi, flowOpen = false) {
  if (flowOpen) return true;
  if (chattingSompi == null || chattingSompi === "") return false;
  try { return BigInt(chattingSompi) === 0n; } catch { return false; }
}
export const FUND_BUTTON_TEXT = "Tap To Fund Your Chatting Address";

/** Receive's two buttons (K iOS 5d9bb760 ReceiveSwitcherSheet, owner 2026-12-01: the QR at once, a fresh
 *  address first, in place of a choice asked first), and how long the fresh address is on screen before
 *  it counts as handed out (copying it counts at once). */
export const RECEIVE_PAGES = Object.freeze([
  Object.freeze({ id: "fresh", title: "Fresh Address" }),
  Object.freeze({ id: "chatting", title: "Chatting Address" }),
]);

/** The fund button's Buy half sheet row (K BuyKaspaSheet onReceive). */
export const FUND_RECEIVE_OPTION = Object.freeze({
  id: "receive", title: "Receive Kaspa", subtitle: "Show your Chatting Address's QR code to be paid, or copy the address.",
});

/** The Kaspa total the Wallet tab can show from the figures kept last time (K e0ecf6ec: unknown
 *  balances show "--"): the chatting balance plus every revealed spending address's, or null when
 *  any of them was never read - a partial sum would read as the whole wallet. `revealed`: the
 *  account's revealed public indices. */
export function knownWalletTotal(known, revealed = []) {
  if (!known || known.main == null) return null;
  let total;
  try { total = BigInt(known.main); } catch { return null; }
  for (const index of revealed) {
    const sompi = known.spending?.[index] ?? known.spending?.[String(index)];
    if (sompi == null) return null;
    try { total += BigInt(sompi); } catch { return null; }
  }
  return total;
}
