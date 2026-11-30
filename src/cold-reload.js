// Cold Storage's reloads (K iOS 01f71184 release audit C1 / L1 and C4 / L4, as K-Desktop 14489c5
// cold-cards.js has them): which empty addresses are asked about Used again after a reload, and one
// reload for a burst of coin activity. No DOM: tools/test-ios-cold-send-audit.mjs runs it in node.

const big = (value) => {
  if (value === null || value === undefined) return null;
  try { return BigInt(value); } catch { return null; }
};

/**
 * Which zero-balance addresses get their Used answer again after an account's balances are read.
 * The earlier answers carry over, so a used-but-empty address never drops into Unused while the list
 * reloads; but one whose balance moved since it was last shown (a send's change landed and left
 * again), or whose last check failed ("unknown"), is asked again, so it doesn't stay Unused until a
 * refresh. One that held Kaspa when last shown was used (`heldBefore`, no request).
 * `entries`: `{ address, balanceSompi }` with the fresh balances (only the empty ones are looked at);
 * `usedState`: address -> true / false / "unknown"; `balanceBefore`: address -> the balance shown
 * before this read (absent when none was).
 * -> { heldBefore, toProbe } - `toProbe` includes addresses never asked (no answer at all).
 */
export function coldUsedRecheck(entries, usedState, balanceBefore) {
  const heldBefore = [];
  const toProbe = [];
  for (const entry of entries || []) {
    const balance = big(entry?.balanceSompi);
    if (!entry || balance !== 0n) continue;
    const shown = balanceBefore?.has?.(entry.address);
    const before = shown ? big(balanceBefore.get(entry.address)) : undefined;
    if (before !== undefined && before !== null && before > 0n) { heldBefore.push(entry); continue; }
    const known = usedState?.get?.(entry.address);
    if (known === true) continue;
    const moved = shown && before !== balance;
    if (known === false && !moved) continue;
    toProbe.push(entry);
  }
  return { heldBefore, toProbe };
}

/**
 * Coin activity reloads an open account once, a second after the last notice, and never cuts short
 * a load in progress: activity during one queues a single reload after it (K 01f71184 C4 / L4,
 * ColdStorageDetailView.reloadAfterActivity). `load()` returns a Promise; `timers` is
 * `{ setTimeout, clearTimeout }`. Returns `request()`.
 */
export function coldActivityReloader(load, { delayMs = 1000, timers = globalThis } = {}) {
  let timer = null;
  let running = false;
  let queued = false;
  function request() {
    if (running) { queued = true; return; }
    if (timer !== null) timers.clearTimeout(timer);
    timer = timers.setTimeout(async () => {
      timer = null;
      running = true;
      try { await load(); } catch { /* the next notice tries again */ }
      running = false;
      if (queued) { queued = false; request(); }
    }, delayMs);
  }
  return request;
}
