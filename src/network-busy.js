// The one-line network fee (K iOS f4e704f4 NetworkCongestion, SendFeeControls; K-Desktop 43b3973; owner 2026-12-25): on a
// quiet network a Review shows the fee and Advanced, which opens the speeds and Edit; on a busy one they're all there from the
// start. Once open they stay open, so nothing moves under a finger. Busy is the usernames' own rule; unknown is not busy.

import * as wallet from "./wallet.js";

const ASK_MS = 20_000;
const AGAIN_MS = 21_000;
const SECOND_LOOK_MS = 2_000;

/** `read()` -> true, false, or null when nobody could say. */
export function createNetworkCongestion({ read, secondLookMs = SECOND_LOOK_MS, now = () => Date.now() }) {
  let isBusy = false;
  let readAt = -Infinity;
  let look = null;
  const busyNow = async () => { try { return (await read()) ?? null; } catch { return null; } };
  async function readNow() {
    if (now() - readAt <= ASK_MS) return isBusy;
    readAt = now();
    let busy = await busyNow();
    if (busy == null) { readAt = -Infinity; return isBusy; }
    if (busy && !isBusy) {
      await new Promise((resolve) => { setTimeout(resolve, secondLookMs); });
      busy = (await busyNow()) ?? false;
    }
    isBusy = busy;
    return isBusy;
  }
  return {
    get isBusy() { return isBusy; },
    /** Asks a node, at most every 20 seconds. Busy only when a second look, 2 seconds on, says so too: a node's estimate
     *  jumps for a second at a time on a quiet network. One look for whoever asks meanwhile. */
    refresh() {
      look ??= readNow().finally(() => { look = null; });
      return look;
    },
  };
}

export const congestion = createNetworkCongestion({
  read: async () => {
    const e = await wallet.feeEstimate();
    // the usernames' engine, loaded only once a Review asks
    const { saneFeeEstimate } = await import("../shared/engine/kachat-names/actions.js");
    const priority = e?.priority;
    if (!(Number(priority?.feerate) > 0)) return null;
    return saneFeeEstimate({
      normal: e.normal?.feerate ?? priority.feerate, normalSeconds: e.normal?.seconds ?? priority.seconds,
      priority: priority.feerate, prioritySeconds: priority.seconds,
    })?.isBusy ?? null;
  },
});

/**
 * One screen's fee section. `onOpen()` repaints it; `isShown()`: whether it's still on screen.
 *   isShort({ tier, custom })   one line now? A speed or a fee of one's own opens it for good.
 *   bind(root)                  its Advanced button, and the look at the network while it's one line
 */
export function createFeeSection({ onOpen, isShown, busy = congestion, againMs = AGAIN_MS }) {
  let isOpen = false;
  let watching = false;
  const watch = async () => {
    if (watching || isOpen) return;
    watching = true;
    while (!isOpen && isShown()) {
      if (await busy.refresh()) { if (!isOpen) { isOpen = true; if (isShown()) onOpen(); } break; }
      await new Promise((resolve) => { setTimeout(resolve, againMs); });
    }
    watching = false;
  };
  return {
    isShort({ tier = "normal", custom = false } = {}) {
      if (tier !== "normal" || custom || busy.isBusy) isOpen = true;
      return !isOpen;
    },
    bind(root) {
      const button = root?.querySelector("#fee-advanced");
      if (!button) return;
      button.onclick = () => { isOpen = true; onOpen(); root.querySelector("[data-tier]")?.focus?.({ preventScroll: true }); };
      watch();
    },
  };
}
