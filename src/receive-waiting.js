// Fresh receive addresses and the Wallet tab's choices (K iOS 09c9e601 / e0ecf6ec, as K-Desktop
// ui/receive-waiting.js has them at 6dfa609, caf31b5 and 53c3faa).
//
// A fresh receive address waits off Manage Addresses until its first payment (owner 2026-11-28):
// Receive's Fresh Address, Receive kUSDT's fresh one and the debit card buy's are revealed (so
// they're watched for payments) but hidden while they hold nothing, and come back by themselves once
// they hold Kaspa (WalletManager.hideWaitingReceiveAddress / revealSpendingAddress(shown:)). Only a
// slot the call newly revealed, or one already hidden, is hidden: an address you picked or showed by
// hand stays as it is. Hiding or showing one by hand forgets it; Hide All forgets them all.
//
// Fresh addresses are never handed out twice (K e0ecf6ec): every receive address ever handed out
// to wait, Receive's own pointer, and the fresh slots another screen shows but hasn't revealed yet
// (the card buy's, Receive kUSDT's, a swap's payout) are skipped by every other hand-out.
//
// Pure: wallet.js keeps the lists in the account's spending record (removed with the account) and
// the holds in this page's memory. Tested by tools/test-ios-wallet-home-receive.mjs.

import { QUANTUM_INDEX_BASE, isQuantumIndex, chainLocalIndex } from "../shared/engine/quantum.js";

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

/** Who holds a fresh slot it shows but hasn't revealed yet (K e0ecf6ec FreshSlotPurpose). */
export const FRESH_SLOT_PURPOSE = Object.freeze({ cardBuy: "cardBuy", kusdtReceive: "kusdtReceive", swapPayout: "swapPayout", receive: "receive", generate: "generate", kusdtGenerate: "kusdtGenerate" });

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
 * The reveal of `index` on its own chain (K revealSpendingAddress(at:owner:shown:)): the chain's
 * bound raised to it with the slots between hidden. `shown: true` shows the slot itself; `shown:
 * false` (a receive address handed out) leaves it as it was, and hides it as waiting only when this
 * call newly revealed it or it was hidden already. -> { patch, waiting }
 */
export function revealReceivePatch(state, index, { shown = true } = {}) {
  const quantum = isQuantumIndex(index);
  const local = chainLocalIndex(index);
  const bound = quantum ? state.qMaxIndex : state.maxIndex;
  const publicOf = (n) => (quantum ? QUANTUM_INDEX_BASE + n : n);
  const before = new Set((state.hidden || []).map(Number));
  const newlyRevealed = local > bound;
  const hidden = new Set(before);
  const patch = {};
  if (newlyRevealed) {
    if (quantum) patch.qMaxIndex = local; else patch.maxIndex = local;
    for (let n = bound + 1; n < local; n += 1) hidden.add(publicOf(n));
  }
  const waiting = !shown && (newlyRevealed || before.has(index));
  if (shown) hidden.delete(index);
  else if (waiting) hidden.add(index);
  const changed = hidden.size !== before.size || [...hidden].some((n) => !before.has(n));
  if (changed) patch.hidden = [...hidden];
  return { patch, waiting };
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

/** Receive's question (K iOS 4ae506da / 95e4fc40 ReceiveSwitcherSheet, owner 2026-12-12: asked first
 *  again, the Fresh Address / Chatting Address buttons gone), its choices, and how long a fresh address
 *  is on screen before it counts as handed out (copying it counts at once). */
export const RECEIVE_CHOICES = Object.freeze([
  Object.freeze({ id: "kaspa-where", icon: "kaspa", title: "Kaspa", subtitle: "Your Chatting Address, or a fresh quantum-resistant address." }),
  Object.freeze({ id: "kusdt", icon: "kusdt", title: "kUSDT", subtitle: "A fresh regular address, for kUSDT and Kaspa." }),
]);
/** Receive > Kaspa's second question (K iOS 1b1327c7; K-Desktop 7be647d WALLET_RECEIVE_KASPA_TEXT). */
export const RECEIVE_KASPA_CHOICES = Object.freeze([
  Object.freeze({ id: "chatting", icon: "chatting", title: "Chatting Address", subtitle: "The address you chat from. It's the same every time." }),
  Object.freeze({ id: "kaspa", icon: "quantum", title: "Fresh Quantum-Resistant Address", subtitle: "A new address each time, for Kaspa only." }),
]);
export const RECEIVE_TEXT = Object.freeze({
  question: "What do you want to receive?",
  kaspaQuestion: "Where should your Kaspa land?",
  preparing: "Preparing a fresh address",
  kaspaFailed: "Couldn't prepare the next address. Try again.",
  kusdtFailed: "Couldn't work out a fresh address. Try again.",
  changed: "This address was taken meanwhile. The new one is shown: copy it again.",
});
export const RECEIVE_REVEAL_MS = 1000;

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
