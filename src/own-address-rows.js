// Choose an Address' rows (iOS OwnAddressList; K iOS 01f71184 and 09c9e601, K-Desktop 14489c5 and
// 6dfa609 send-kaspa-components.js): the chatting address, then the spending addresses - regular
// ones by number, then the quantum ones, each with its tag - and, where quantum ones can't be used,
// one holding Kaspa still listed, locked, with why. No DOM: tools/test-ios-cold-send-audit.mjs.

/** Where quantum ones can't be used, one holding Kaspa is still listed with this (K 09c9e601). */
export const QUANTUM_NOT_USABLE_HERE = "A quantum-protected address can't be used here.";

const funded = (row) => { try { return BigInt(row?.balanceSompi ?? 0) > 0n; } catch { return false; } };

/** A quantum row's tag (K 01f71184: the quantum #0 showed beside the regular #0 with nothing to
 *  tell them apart), as Manage Addresses' cards say it: "Quantum Protected" (green) until a spend
 *  put its key on chain, then "Not Quantum Protected", orange while it holds Kaspa. A regular
 *  address gets none. */
export function ownAddressQuantumTagHtml({ quantum = false, spent = false, funded: holds = false } = {}) {
  if (!quantum) return "";
  const tone = !spent ? "safe" : holds ? "warn" : "plain";
  return `<span class="quantum-tag ${tone}">${!spent ? "Quantum Protected" : "Not Quantum Protected"}</span>`;
}

/** Regular ones by number, then the quantum ones by number. */
export function ownAddressSpendingOrder(rows) {
  return [...(rows || [])].sort((a, b) => {
    const aq = a.quantum ? 1 : 0;
    const bq = b.quantum ? 1 : 0;
    return aq !== bq ? aq - bq : a.index - b.index;
  });
}

/**
 * The spending rows from wallet.spendingList()'s (or the saved list's) `rows` - `{ index, address,
 * label, balanceSompi, hidden, quantum, spent }`: every one not hidden and every hidden one holding
 * Kaspa, in ownAddressSpendingOrder. With `excludeQuantum` a quantum one is listed only while it
 * holds Kaspa, and then `blocked` (K 09c9e601: every address with a balance shows).
 */
export function ownAddressSpendingRows(rows, { excludeQuantum = false } = {}) {
  const shown = (rows || [])
    .filter((r) => !r.hidden || funded(r))
    .filter((r) => !excludeQuantum || !r.quantum || funded(r));
  return ownAddressSpendingOrder(shown).map((r) => ({
    key: `spending-${r.index}`, title: r.label, address: r.address, balanceSompi: r.balanceSompi,
    source: { kind: "spending", index: r.index, address: r.address, label: r.label },
    quantum: Boolean(r.quantum), spent: Boolean(r.spent),
    quantumTag: ownAddressQuantumTagHtml({ quantum: Boolean(r.quantum), spent: Boolean(r.spent), funded: funded(r) }),
    blocked: Boolean(excludeQuantum && r.quantum),
  }));
}
