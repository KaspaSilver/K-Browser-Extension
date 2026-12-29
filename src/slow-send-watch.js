// This window's slow sends (slow-sends.js), wired to the wallet and to Notifications: a payment still
// waiting is a row there that opens Raise the Fee (K iOS 5.6 47463893; K-Desktop app.js slowSends).

import * as wallet from "./wallet.js";
import * as bell from "./bell.js";
import { toast } from "./ui.js";
import { entryFor, entryName } from "./address-book.js";
import { KAS_UNIT } from "./net.js";
import { createSlowSends, LANDING_MS } from "./slow-sends.js";
import { slowSendSompi, slowSendWaitingText, SLOW_SEND_RAISE_TEXT } from "../shared/engine/slow-sends.js";
import { onSubmittedTransaction } from "../shared/engine/transactions.js";
import { ownAddressLabel } from "./own-addresses.js";
import { trimmedKas } from "./send-pieces.js";
import { updateSwapHistory } from "./swap-history.js";

let owner = null;
/** A Notifications row's target for a waiting payment: opens Raise the Fee. */
export const SLOW_SEND_TARGET = "slow-send:";
const rowId = (item) => `slow-send-${item.id}`;

/** What to call an address on a slow send: yours, a contact's name, or the address shortened. */
export function slowSendName(address) {
  const clean = String(address || "").trim();
  const own = ownAddressLabel(clean);
  if (own) return own;
  const saved = entryFor(clean);
  if (saved && String(saved.name || "").trim()) return entryName(saved);
  return clean.length > 24 ? `${clean.slice(0, 12)}...${clean.slice(-6)}` : clean;
}
export const slowSendSummary = (item, sompi = slowSendSompi(item)) => `${trimmedKas(sompi)} ${KAS_UNIT} to ${slowSendName(item.recipient)}`;

export const slowSends = createSlowSends({
  engine: {
    get address() { return owner; },
    kaspa: () => wallet.kaspa(),
    snapshot: wallet.slowSendSnapshot,
    look: wallet.slowSendLook,
    coinsThere: wallet.slowSendCoinsThere,
    raise: wallet.raiseSlowSend,
    feeEstimate: wallet.feeEstimate,
    hold: wallet.holdSlowSendCoins,
    release: wallet.releaseSlowSendCoins,
    leadWith: wallet.rememberUnknownCoins,
  },
  hooks: {
    tell: (item, { rings }) => {
      bell.recordFor(item.owner, {
        id: rowId(item), source: "wallet", title: "Your Payment Is Still Waiting",
        body: `Tap to raise its fee. ${slowSendSummary(item)}`, timestamp: Date.now(), targetId: `${SLOW_SEND_TARGET}${item.id}`,
      });
      if (rings) toast("Your Payment Is Still Waiting. Open it from Notifications to raise its fee.");
    },
    // a ChangeNOW deposit's order names the try that counts (K iOS SwapService.sendReplaced)
    follow: (item, old, next) => updateSwapHistory(item.owner, (list) => {
      const swap = list.find((x) => String(x.kasSendTxId || "").toLowerCase() === old);
      if (!swap) return false;
      swap.kasSendTxId = next;
      return list;
    }),
    settled: (item) => bell.dropFor(item.owner, rowId(item)),
    through: (item, sompi) => toast(`Your Payment Went Through: ${slowSendSummary(item, sompi)}`),
    dropped: (item) => {
      bell.recordFor(item.owner, {
        id: `slow-send-dropped-${item.id}`, source: "wallet", title: "Your Payment Didn't Go Through",
        body: `${slowSendSummary(item)}. It waited too long, so the network dropped it. The Kaspa is still on your address.`,
        timestamp: Date.now(),
      });
      toast("Your Payment Didn't Go Through. The Kaspa is still on your address.");
    },
  },
});
onSubmittedTransaction((snapshot) => slowSends.noteSubmitted(snapshot));

/** The account this window shows (its chatting address; null when none): its waiting payments are watched. */
export function watchSlowSendsOf(main) {
  const next = main ? String(main) : null;
  if (next === owner) { if (next) slowSends.run(); return; }
  owner = next;
  if (next) slowSends.run(); else slowSends.reset();
}

/**
 * A send that just went out: watched, and kept on its sending screen until it's in a block, ten seconds at most (K 5.6
 * showsWaiting). Resolves the waiting item, or null when it landed or isn't one that can be watched.
 */
export async function landOrWait({ txid, recipient, sources, keepsAmount = false }) {
  let item = null;
  try { item = slowSends.watch({ txid, owner, recipient, sources, keepsAmount }); } catch { item = null; }
  if (!item) return null;
  const result = await slowSends.landing(txid, LANDING_MS).catch(() => "unknown");
  return result === "waiting" ? item : null;
}

/**
 * "Still Waiting" on a swipe-up screen, with Raise the Fee and Leave It; through by itself while it's read, it says
 * Sent. `sent`: what setSent shows. `onRaise()` opens Raise the Fee in this screen's place; `onLeave()` leaves it.
 */
export function showStillWaiting(swipe, { item, txid, sent, onRaise, onLeave }) {
  const leave = () => { slowSends.leave(item.id); onLeave?.(); };
  const show = (seconds, canRaise) => swipe.setWaiting({
    text: slowSendWaitingText(seconds) + (canRaise ? ` ${SLOW_SEND_RAISE_TEXT}` : ""), onRaise: canRaise ? onRaise : null, onLeave: leave,
  });
  show(null, true);
  const open = () => Boolean(swipe.waiting);
  (async () => {
    const now = slowSends.pending(item.id);
    const quote = now ? await slowSends.quote(now) : null;
    if (open()) show(quote?.seconds ?? null, Boolean(quote));
    const later = await slowSends.stillWaiting(txid, open);
    if (later?.landed && open()) swipe.setSent({ ...sent, txid: later.landed, amountSompi: slowSends.landedSompi(later.landed) ?? sent.amountSompi, explorerUrl: wallet.explorerTxUrl(later.landed) });
  })();
}
