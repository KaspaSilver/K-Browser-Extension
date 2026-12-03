// Manage Addresses only grows when you add an address (K iOS 46bde0ad, K-Desktop 76e344e
// ui/spending-replace.js; owner 2026-12-01: "It should only add an address to my list if I
// explicitly added one"):
// - a regular address's change stays on it, unless the send is from the primary and empties it
//   (engine sendEmptiesSource): then it goes to a fresh quantum-safe slot. A quantum-safe source's
//   always does. An emptied address is replaced by the one its change went to: its name and the
//   primary move there, and it hides as an address waiting for a payment.
// - slots K takes by itself (a change slot until its send is settled, a payment request's Fresh
//   Address, slots a probe skipped as used elsewhere) are watched, but hidden until they hold Kaspa.
// - once per account, the empty used addresses already listed are hidden.
//
// Pure: wallet.js does the reads and writes. Tested by tools/test-ios-46bde0ad-send.mjs.

import { QUANTUM_INDEX_BASE, isQuantumIndex, chainLocalIndex } from "../shared/engine/quantum.js";
import { indexList } from "./receive-waiting.js";

/** Where a Send Kaspa's change goes: "fresh" (a quantum-safe slot claimed before the build),
 *  "ifEmptied" (on the source unless the send empties it), or null (on the source). */
export const CHANGE_MODE = Object.freeze({ fresh: "fresh", ifEmptied: "ifEmptied" });
export function spendingChangeMode({ source, primaryIndex = null, selfSend = false } = {}) {
  if (source?.kind !== "spending" || !Number.isInteger(source.index) || selfSend) return null;
  if (isQuantumIndex(source.index)) return CHANGE_MODE.fresh;
  return source.index === primaryIndex ? CHANGE_MODE.ifEmptied : null;
}

/** The quantum chain's end raised to `index`, every slot it newly covers hidden as waiting, `index`
 *  itself too unless `shown`. -> a spending-state patch */
export function quantumEndPatch(state, index, { shown = false } = {}) {
  const local = chainLocalIndex(index);
  const hidden = new Set(indexList(state.hidden));
  const waiting = new Set(indexList(state.receiveWaiting));
  for (let n = state.qMaxIndex + 1; n <= local; n += 1) {
    hidden.add(QUANTUM_INDEX_BASE + n);
    waiting.add(QUANTUM_INDEX_BASE + n);
  }
  if (shown) { hidden.delete(index); waiting.delete(index); }
  return { qMaxIndex: Math.max(state.qMaxIndex, local), hidden: [...hidden], receiveWaiting: [...waiting] };
}

/** `index` shown on the list and no longer waiting; the primary too when `primary`. */
export function showSlotPatch(state, index, { primary = false } = {}) {
  return {
    hidden: indexList(state.hidden).filter((i) => i !== index),
    receiveWaiting: indexList(state.receiveWaiting).filter((i) => i !== index),
    ...(primary ? { activeIndex: index } : {}),
  };
}

/** `newIndex` in `oldIndex`'s place (K WalletManager.replaceSpendingAddress): shown, and the primary
 *  if the old one was. When `hidesOld`, the old one hides as waiting, so Kaspa landing there later
 *  brings it back, and its name moves to the new one if that has none. */
export function replaceSpendingPatch(state, { oldIndex, newIndex, hidesOld }) {
  const patch = showSlotPatch(state, newIndex, { primary: state.activeIndex === oldIndex });
  if (!hidesOld) return patch;
  patch.hidden = indexList([...patch.hidden, oldIndex]);
  patch.receiveWaiting = indexList([...patch.receiveWaiting, oldIndex]);
  const name = String(state.labels?.[oldIndex] ?? "").trim();
  if (name && !String(state.labels?.[newIndex] ?? "").trim()) {
    patch.labels = { ...state.labels, [newIndex]: name };
  }
  return patch;
}

/**
 * The addresses the one-time tidy hides (K hideEmptyUsedAddressesOnce): every shown spending address
 * that is used and holds nothing, except `keep` (the primary, what Manage kUSDT lists, .kachat name
 * holders). `rows`: { index, hidden, used, balanceSompi }. Null while any shown row's use or balance
 * is unknown: it waits for a later load.
 */
export function emptyUsedTidyTargets(rows, keep = new Set()) {
  const shown = (rows || []).filter((row) => !row.hidden);
  if (shown.some((row) => typeof row.used !== "boolean" || row.balanceSompi == null)) return null;
  return shown.filter((row) => row.used && BigInt(row.balanceSompi) === 0n && !keep.has(row.index)).map((row) => row.index);
}
