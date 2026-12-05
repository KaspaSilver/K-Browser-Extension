// The coins a send spends, around the engine (shared/engine/transactions.js, which isn't edited
// here): the ones a send just spent are held out of the next send, Max and fee for a while, an
// address with more coins than one transaction can spend gets a Max (and a Compound) of its largest
// coins, and a node's rejection is reported as one even when another node timed out first
// (KaPay iOS 0799cec). A send rebuilt at the swipe that would pay more than the Review showed
// sends nothing, and only a node's verdict on the transaction counts as a rejection (KaPay iOS
// 1652437). Coins aren't held after "Not confirmed", so a resend can't pay twice, and the Review
// prices change at the script it really goes to (KaPay iOS 2da5f4b). No DOM and no wallet here, so
// tools/test-send-coins.mjs runs it in node.

import { isRpcConnectionError } from "../shared/engine/rpc.js";
import { MAX_SEND_INPUT_LIMIT, SEND_OUTCOME_UNKNOWN, SEND_FEE_CHANGED as ENGINE_FEE_CHANGED, outpointKeysFrom, sendOutcomeUnknownError } from "../shared/engine/transactions.js";
import { utxoAmountSompi } from "../shared/engine/amounts.js";

// --- Coins a send just spent (iOS WalletService.recordSpend / unreservedUtxos) ------------------
//
// The node goes on listing a spent coin until its spend is in a block, so the next send, Max or fee
// would pick it again and be refused. Its key ("txid:index") is held for SPENT_COIN_HOLD_MS (iOS
// spentOutpointHold: 600 s since KaPay iOS 5848fb0, was 120). Not after "Not confirmed" (KaPay iOS
// 2da5f4b): a resend then picks the same coins, so at most one of the two can land. Holds are
// { key: { until, address } } records; nothing here mutates one.
export const SPENT_COIN_HOLD_MS = 600_000;
// iOS has no words of its own for this (its send just finds "No spendable UTXOs").
export const HELD_COINS_MESSAGE = "Your last send is still settling. Try again in a moment.";

/** The holds still running at `now`. */
export function liveHolds(holds, now = Date.now()) {
  const live = {};
  for (const [key, hold] of Object.entries(holds || {})) {
    if (Number(hold?.until) > now) live[key] = { until: Number(hold.until), address: String(hold.address || "") };
  }
  return live;
}

/** Two sets of holds as one (another window's, this one's): the later expiry wins. */
export function mergeHolds(a, b, now = Date.now()) {
  const merged = liveHolds(a, now);
  for (const [key, hold] of Object.entries(liveHolds(b, now))) {
    if (!merged[key] || merged[key].until < hold.until) merged[key] = hold;
  }
  return merged;
}

/** `holds` plus `keys` (a send's inputs, from `address`) held until `now` + SPENT_COIN_HOLD_MS. */
export function holdSpentCoins(holds, keys, address, now = Date.now()) {
  const next = liveHolds(holds, now);
  const until = now + SPENT_COIN_HOLD_MS;
  for (const key of outpointKeysFrom(keys)) next[key] = { until, address: String(address || "") };
  return next;
}

/** The held keys, for the engine's setReservedOutpoints. */
export function heldKeys(holds, now = Date.now()) {
  return Object.keys(liveHolds(holds, now));
}

/** How many coins are held at `address`. */
export function heldCountAt(holds, address, now = Date.now()) {
  const lowered = String(address || "").toLowerCase();
  return Object.values(liveHolds(holds, now)).filter((hold) => hold.address.toLowerCase() === lowered).length;
}

/** The earliest expiry still to come, or null: when the engine's list next needs refreshing. */
export function nextHoldExpiry(holds, now = Date.now()) {
  const times = Object.values(liveHolds(holds, now)).map((hold) => hold.until);
  return times.length ? Math.min(...times) : null;
}


/** The coins of sends whose outcome is unknown, still remembered at `now`: { "txid:index": until }. */
export function liveUnknownCoins(stored, now = Date.now()) {
  return Object.fromEntries(Object.entries(stored && typeof stored === "object" ? stored : {}).map(([key, until]) => [key, Number(until)]).filter(([, until]) => until > now));
}
/** `stored` plus `keys`, remembered as long as a hold lasts (K 5d9bb760 UnknownOutcomeCoins). */
export function noteUnknownCoins(stored, keys, now = Date.now()) {
  const next = liveUnknownCoins(stored, now);
  for (const key of outpointKeysFrom(keys)) next[key.toLowerCase()] = now + SPENT_COIN_HOLD_MS;
  return next;
}

const keyOf = (coin) => (typeof coin?.key === "string" ? coin.key : `${coin?.outpoint?.transactionId}:${coin?.outpoint?.index}`);

/** `coins` (node entries with an `outpoint`, or wallet.utxos rows with a `key`) less the held ones. */
export function withoutHeldCoins(coins, holds, now = Date.now()) {
  const held = liveHolds(holds, now);
  if (!Object.keys(held).length) return Array.isArray(coins) ? coins : [];
  return (coins || []).filter((coin) => !held[keyOf(coin)]);
}

/** The engine's words for "every coin is reserved" are about scheduled KaPosts, which the extension
 *  doesn't have: there it means every coin is held by the last send. Since KaChat-Desktop Build 268
 *  the engine also leaves just-spent coins out itself and then says it found none: with coins of
 *  this address held (`holding`), that means the same. */
export function heldCoinsError(error, { holding = false } = {}) {
  const message = String(error?.message || "");
  const held = /reserved by a scheduled post/i.test(message) || (holding && /^No UTXOs/i.test(message));
  if (!held) return error;
  const settling = new Error(HELD_COINS_MESSAGE);
  settling.code = error?.code;
  return settling;
}

// --- One transaction's worth (iOS WalletService.oneTransactionChunk) ----------------------------
//
// The engine's Max refuses past MAX_SEND_INPUT_LIMIT (80) coins ("Too many coins...") and its
// sweep compounds every coin smallest first in several transactions. iOS gives such an address a
// Max of its largest 80 coins, and a Compound of those 80 in one transaction, one chunk at a time.

const amountOf = (coin) => (typeof coin?.amount === "bigint" ? coin.amount : (utxoAmountSompi(coin) ?? 0n));

/**
 * The largest `limit` coins when there are more than one transaction can spend; null when every
 * coin fits. Equal amounts are ordered by key, so the Max worked out on screen and the send that
 * follows (each from its own fetch) pick the same coins. `lead`: a coin that must be among them, the
 * one of a send whose outcome is unknown (K 5d9bb760 unknownOutcomeLead).
 */
export function oneTransactionChunk(coins, limit = MAX_SEND_INPUT_LIMIT, lead = null) {
  const list = Array.isArray(coins) ? coins : [];
  if (list.length <= limit) return null;
  const leads = (coin) => lead != null && keyOf(coin).toLowerCase() === String(lead).toLowerCase();
  return [...list].sort((a, b) => {
    if (leads(a) !== leads(b)) return leads(a) ? -1 : 1;
    const x = amountOf(a);
    const y = amountOf(b);
    if (x !== y) return x > y ? -1 : 1;
    const ka = keyOf(a);
    const kb = keyOf(b);
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  }).slice(0, limit);
}

/** The keys a Max (or Compound) spends: the coin-control pick, else the largest chunk, else null
 *  (every coin, the engine's own choice). */
export function maxCoinKeys(coins, selectedOutpoints = null, lead = null) {
  if (Array.isArray(selectedOutpoints) && selectedOutpoints.length) return selectedOutpoints;
  const chunk = oneTransactionChunk(coins, MAX_SEND_INPUT_LIMIT, lead);
  return chunk ? chunk.map(keyOf) : null;
}

// --- What a send built -----------------------------------------------------------------------------
//
// sendMaxKaspa returns its `outpoints` and sendKaspa its pending transactions (each carries its
// inputs), but a send that ends "Not confirmed" returns nothing, and sendKaspa's "total minus fee"
// path returns no transactions. So the engine is handed a Kaspa module that notes the inputs of
// the last transaction it builds - the one it signs and submits - before anything is submitted.

/** "txid:index" of every input of one SDK transaction (any node-pool submit: a .kachat name's,
 *  a profile record's); none when they can't be read. */
export function transactionInputKeys(transaction) {
  const keys = [];
  try {
    for (const input of transaction?.inputs || []) {
      const outpoint = input?.previousOutpoint;
      if (outpoint?.transactionId != null && outpoint?.index != null) keys.push(`${outpoint.transactionId}:${outpoint.index}`);
    }
  } catch { /* an input that can't be read: the rest still count */ }
  return keys;
}

/** "txid:index" of every input of the generator's pending transactions. */
export function pendingInputKeys(transactions) {
  const keys = [];
  for (const pending of transactions || []) {
    let transaction = null;
    try { transaction = pending?.transaction; } catch { transaction = null; }
    keys.push(...transactionInputKeys(transaction));
  }
  return keys;
}

// --- The fee the Review showed (iOS WalletService.checkFeeAgainstReview, KaPay iOS 1652437) --------
//
// A send is built again at the swipe from that moment's coins. If they changed since the Review
// (another send spent one, a coin arrived) the generator can pick other coins and pay more, change
// too small to keep included. Its summary says what the whole send pays before anything is signed,
// so a fee past the Review's by more than REVIEW_FEE_MARGIN_SOMPI throws SEND_FEE_CHANGED there and
// nothing is sent; the Review then shows that fee, and the next swipe pays it. (Max and Compound are
// pinned already.)
//
// The Review's fee is the engine's estimate, priced with the real recipient and the script the change
// goes to (K 46bde0ad). The margin is iOS's 1,000 sompi (KaPay iOS 2da5f4b).
export const REVIEW_FEE_MARGIN_SOMPI = 1_000n;
export const SEND_FEE_CHANGED = "sendFeeChanged";

/** Sompi as KAS with no trailing zeros ("0.0002", "1"), as iOS's "%.8f" trimmed. */
export function trimmedKasText(sompi) {
  const value = BigInt(sompi);
  const whole = value / 100_000_000n;
  const fraction = String(value % 100_000_000n).padStart(8, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

/** The error a send stops with when it would pay `feeSompi`, more than the Review showed. */
export function sendFeeChangedError(feeSompi, unit = "KAS") {
  const error = new Error(`The network fee is now ${trimmedKasText(feeSompi)} ${unit}, more than the Review showed. Nothing was sent: check the new fee and tap again.`);
  error.code = SEND_FEE_CHANGED;
  error.feeSompi = BigInt(feeSompi);
  return error;
}

/** Throws SEND_FEE_CHANGED when a generator `summary` pays more than `expectedFeeSompi` (plus the
 *  margin). A summary without a readable fee, or no expected fee, checks nothing (as iOS, whose
 *  check needs every input's amount). */
export function checkFeeAgainstReview(summary, expectedFeeSompi, unit = "KAS") {
  if (expectedFeeSompi == null) return;
  let fee;
  try { fee = BigInt(summary?.fees); } catch { return; }
  if (fee > BigInt(expectedFeeSompi) + REVIEW_FEE_MARGIN_SOMPI) throw sendFeeChangedError(fee, unit);
}

/** `kaspa` with createTransaction / createTransactions noting the inputs they build. -> { kaspa, keys, keysOf, failedTxid }
 *  `keysOf(txids)`: the inputs of those of the generator's transactions (a chained send's earlier
 *  ones). `expectedFeeSompi`: the fee the Review showed; a generator build that would pay more throws
 *  SEND_FEE_CHANGED before anything is signed (checkFeeAgainstReview). `everyBuild` (one send,
 *  watchedSend): generator builds in a row add up instead of replacing each other (audit 2026-12-05
 *  D7) - the engine rebuilds a send whose change moves to a fresh slot and may then discard that
 *  rebuild and send the first build, so holding only the last build's coins would hold the wrong
 *  ones. Holding a coin it didn't spend for a while is safe; missing one it did spend is not. A plain
 *  createTransaction (a draft, or the transaction itself) still replaces what came before. */
export function recordBuiltInputs(kaspa, { expectedFeeSompi = null, unit = "KAS", everyBuild = false } = {}) {
  let keys = [];
  let pendings = [];
  // each generator build's transaction ids, in order, since the last plain createTransaction
  let builds = [];
  const recording = Object.create(kaspa, {
    createTransaction: {
      value: (entries, ...rest) => {
        const tx = kaspa.createTransaction(entries, ...rest);
        keys = outpointKeysFrom(entries);
        builds = [];
        return tx;
      },
    },
    createTransactions: {
      value: async (settings) => {
        const result = await kaspa.createTransactions(settings);
        const built = [...(result?.transactions || [])];
        const adding = everyBuild && builds.length > 0;
        keys = adding ? [...new Set([...keys, ...pendingInputKeys(built)])] : pendingInputKeys(built);
        pendings = adding ? [...pendings, ...built] : built;
        builds = adding ? [...builds, built.map(idOf)] : [built.map(idOf)];
        checkFeeAgainstReview(result?.summary, expectedFeeSompi, unit);
        return result;
      },
    },
  });
  const idOf = (pending) => { try { return String(pending?.id ?? ""); } catch { return ""; } };
  return {
    kaspa: recording,
    keys: () => [...keys],
    keysOf: (txids) => pendingInputKeys(pendings.filter((pending) => (txids || []).includes(idOf(pending)))),
    /** The id of the generator transaction a send stopped at (the first of its build not among
     *  `submittedTxids`), or "" when that can't be told: no generator build, or several builds
     *  whose first unsent transactions differ (which of them was sent isn't known here). */
    failedTxid: (submittedTxids) => {
      const sent = new Set((submittedTxids || []).map(String));
      const firsts = new Set(builds.map((ids) => ids.find((id) => id && !sent.has(id))).filter(Boolean));
      return firsts.size === 1 ? [...firsts][0] : "";
    },
  };
}

// --- A node's rejection is its verdict (iOS NodePoolService wasRejected) ----------------------------
//
// The engine's submitConfirmingAcceptance ends in SEND_OUTCOME_UNKNOWN ("Not confirmed") whenever
// any submit lost its answer, even when a node then rejected the transaction. The node wrapper a
// send hands the engine notes how each "... broadcast" call ended: only an error a node sent back
// about the transaction counts as a rejection (iOS markRejected, set from the response alone), so a
// reconnect that fails, a dropped socket or a timeout never does - any of those may hide a send that
// went out, and calling it rejected would invite paying twice. It is judged inside the function the
// wrapper runs on a node, never around the wrapper, whose own reconnect can fail. Each broadcast call
// starts afresh, as each iOS submit has its own flag: the orphan-allowed resubmit that loses its
// answer may still land, whatever the first submit heard.

/** The Kaspa module words a node's answer "RPC Server (remote error) -> Rejected transaction ...".
 *  Only a verdict on the transaction itself counts (iOS NodePoolService.isVerdict, KaPay iOS
 *  1652437): "already" in a mempool or accepted, its inputs spent by it, a missing outpoint or an
 *  orphan is what a node also says when another node - the one whose answer was lost - already took
 *  and relayed this very transaction, so the lost answer stands. Same list as KaPlay and KaPost. */
// "spent" as a word, never inside "unspent"
const NOT_A_VERDICT = /already|orphan|double spend|\bspent\b|missing outpoint|mempool|memory pool/i;
export const isNodeRejection = (error) => {
  const message = String(error?.message || error || "");
  return /remote error|rejected/i.test(message) && !NOT_A_VERDICT.test(message);
};

// Since KaChat-Desktop Build 268 the engine itself calls any submit error that isn't one of its
// connection patterns (shared/engine/rpc.js) a rejection, and a dropped socket the module words
// "WebSocket disconnected" or "RPC: channel receive error" isn't one of them: after a timeout it
// turned a send that may have gone out into a plain failure, inviting a second payment. Inside the
// node call such an error is handed to the engine as the lost connection it is, so the engine looks
// for the transaction and ends "Not confirmed" if it can't tell. (Belongs in the engine's patterns;
// until then, here.)
const SOCKET_FAILURE = /websocket|disconnect|socket|channel (receive|send)|rpc client/i;
// A payment never waits in a node's orphan pool (KaPay iOS 2da5f4b: a withdrawal and a spending
// address's send submit with escalateOrphan: false). The engine takes that flag on sendKaspa
// (KaChat-Desktop Build 276) but not on sendMaxKaspa, so for a Max or a Compound the orphan-allowed
// resubmit is refused here, before any node sees it: the engine then asks the network for the
// transaction as it does after any refusal, and otherwise reports the node's orphan answer, as iOS
// does. The words keep "orphan" in them, so the engine never takes this for a node's verdict (that
// would turn a send whose first answer was lost from "Not confirmed" into a plain failure).
export const ORPHAN_POOL_REFUSED = "Not submitted to a node's orphan pool: a payment never waits there.";

/** The node as the engine's submit sees it: the same client, its submit's socket failures worded
 *  as a lost connection (the engine reads them before any wrapper around it can). With
 *  `orphanPool: false`, a submit that allows an orphan is refused without reaching the node. */
export function submittingAsLost(node, { orphanPool = true } = {}) {
  if (!node || typeof node.submitTransaction !== "function") return node;
  return new Proxy(node, {
    get(target, key) {
      if (key === "submitTransaction") {
        return async (...args) => {
          if (!orphanPool && args[0]?.allowOrphan === true) throw new Error(ORPHAN_POOL_REFUSED);
          try { return await target.submitTransaction(...args); } catch (error) { throw asConnectionLoss(error); }
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
export function asConnectionLoss(error, isConnectionError = isRpcConnectionError) {
  if (!isSocketFailure(error, isConnectionError)) return error;
  const lost = new Error(`Connection lost: ${messageOf(error)}`);
  lost.cause = error;
  return lost;
}
const messageOf = (error) => String(error?.message || error || "");
/** A dropped socket the engine's connection patterns miss ("WebSocket disconnected", "RPC: channel
 *  receive error"), and not a node's answer: what asConnectionLoss rewords. */
export function isSocketFailure(error, isConnectionError = isRpcConnectionError) {
  return !isConnectionError(error) && !isNodeRejection(error) && SOCKET_FAILURE.test(messageOf(error));
}

// A normal send's generator transactions are submitted by the Kaspa module itself
// (pending.submit(rpc) in shared/engine/transactions.js), which reads the node's client straight from
// the wrapper and never calls submittingAsLost's submitTransaction: its dropped socket reaches the
// engine as it came, which takes it for the node's refusal, frees the coins and rethrows it - "Failed"
// with Try Again for a send the node may have taken (audit 2026-12-05 D1). The broadcast wrapper sees
// the error as the node call ends, so watchedSend ends such a send as the engine ends any lost answer:
// SEND_OUTCOME_UNKNOWN, "Not confirmed", nothing held (the coins lead the next pick). (Belongs in the
// engine; until then, here.)
/** `error` (what the engine threw) as SEND_OUTCOME_UNKNOWN, keeping what it says about the send. */
export function unknownAfterLostSocket(error, txid = "") {
  const unknown = sendOutcomeUnknownError(String(txid || ""));
  unknown.cause = error;
  if (error && typeof error === "object") {
    for (const key of ["submittedTxids", "changeLanded", "sourceEmptied", "changeAddress"]) {
      if (error[key] !== undefined) unknown[key] = error[key];
    }
  }
  return unknown;
}

/** -> { withRpc, verdict(error), wentOut() }: `withRpc` for the engine, `verdict` for what it threw,
 *  `wentOut` whether a node took one of its broadcasts (a .kas transfer's commit, before its reveal
 *  failed: those coins are spent). `orphanPool: false`: its broadcasts never go in an orphan pool. */
export function rejectionAwareRpc(withRpc, isRejection = isNodeRejection, { orphanPool = true } = {}) {
  let rejection = null;
  let went = false;
  let tried = false;
  // a broadcast's socket dropped inside the node call (audit 2026-12-05 D1): its transaction may
  // have reached the node, until a node took one (the next of a chain starts afresh) or gave its
  // verdict; it outlasts the engine's own resubmits of the same transaction (orphan)
  let socketLost = false;
  const watched = (fn, options) => {
    if (!/broadcast$/i.test(String(options?.label || ""))) return withRpc(fn, options);
    rejection = null;
    tried = true;
    return withRpc(async (node) => {
      try {
        const result = await fn(submittingAsLost(node, { orphanPool }));
        rejection = null;
        socketLost = false;
        went = true;
        return result;
      } catch (error) {
        if (error?.code !== SEND_OUTCOME_UNKNOWN && isRejection(error)) rejection = error;
        if (isSocketFailure(error)) socketLost = true;
        throw error;
      }
    }, options);
  };
  return {
    withRpc: watched,
    // an error that already names transactions that went out (a chained send part way) stands
    verdict: (error) => (error?.code === SEND_OUTCOME_UNKNOWN && rejection && !error?.submittedTxids?.length ? rejection : error),
    wentOut: () => went,
    // whether any transaction was handed to a node at all, whatever came of it
    broadcastTried: () => tried,
    // whether the engine's `error` hides a dropped socket after which the node may have the
    // transaction: no node's verdict since, and not one already (D1)
    lostSocketUnder: (error) => socketLost && !rejection && error?.code !== SEND_OUTCOME_UNKNOWN && !isRejection(error),
  };
}

/**
 * One engine send, watched: `start({ kaspa, withRpc })` runs it with the recording module and the
 * rejection-aware wrapper. The coins it spent go to `onSpent(keys)` once it is out, or when it fails
 * after one of its broadcasts went out (a .kas transfer's reveal after its commit); a rejection or
 * any other failure spends nothing. "Not confirmed" holds none of its coins (KaPay iOS 2da5f4b: a
 * resend picks the same ones, so at most one can land): only the earlier transactions of a chained
 * send, which did go out. What's thrown is the verdict, with the engine's scheduled-post words for held coins rewritten. The holding
 * is bookkeeping: if it fails, the send still reads as it went. `expectedFeeSompi`: the fee the Review
 * showed (recordBuiltInputs). `orphanPool: false` (a Max or a Compound): none of its transactions is
 * resubmitted into a node's orphan pool (ORPHAN_POOL_REFUSED). `onUnknown(keys)`: the coins of a send
 * that ended "Not confirmed". What's thrown says `broadcastTried`: false when nothing reached a node.
 * A broadcast whose socket dropped under the engine's own submit also ends "Not confirmed"
 * (unknownAfterLostSocket, audit 2026-12-05 D1).
 */
export async function watchedSend({ kaspa, withRpc, start, onSpent = async () => {}, holding = () => false, isRejection = isNodeRejection, onUnknown = async () => {}, expectedFeeSompi = null, unit = "KAS", orphanPool = true }) {
  const built = recordBuiltInputs(kaspa, { expectedFeeSompi, unit, everyBuild: true });
  const guard = rejectionAwareRpc(withRpc, isRejection, { orphanPool });
  const spent = async (keys) => { try { await onSpent(keys); } catch { /* the send's outcome stands */ } };
  let result;
  try {
    result = await start({ kaspa: built.kaspa, withRpc: guard.withRpc });
  } catch (error) {
    // a dropped socket the engine took for a refusal: "Not confirmed", never Try Again (D1)
    const engineVerdict = guard.verdict(error);
    const outcome = guard.lostSocketUnder(engineVerdict) ? unknownAfterLostSocket(engineVerdict, built.failedTxid(engineVerdict?.submittedTxids)) : engineVerdict;
    const held = heldCoinsError(outcome, { holding: holding() });
    // a quantum-safe source's fee is checked by the engine: the same error, in the extension's words
    const verdict = held?.code === ENGINE_FEE_CHANGED ? sendFeeChangedError(held.feeSompi, unit) : held;
    if (verdict && typeof verdict === "object") verdict.broadcastTried = guard.broadcastTried();
    if (verdict?.code === SEND_OUTCOME_UNKNOWN) {
      const earlier = built.keysOf(verdict.submittedTxids);
      await spent(earlier);
      try { await onUnknown(built.keys().filter((key) => !earlier.includes(key))); } catch { /* the send's outcome stands */ }
    } else if (guard.wentOut()) {
      await spent(built.keys());
    }
    throw verdict;
  }
  await spent([...new Set([...built.keys(), ...outpointKeysFrom(result?.outpoints)])]);
  return result;
}

/** Whether a send that failed certainly spent nothing, so a change slot it claimed (a quantum-safe
 *  send's change, a quantum Compound's destination) can go back to fresh (audit 2026-12-05 D6):
 *  nothing reached a node (watchedSend's `broadcastTried` false, or an error from before watchedSend
 *  ran, which carries no flag at all), or a node gave its verdict refusing it. Never after "Not
 *  confirmed", nor once a chained send's earlier transactions went out; a thrown non-object says
 *  nothing, so the slot stays claimed (watched, and listed once it holds Kaspa). */
export function sendSpentNothing(error, isRejection = isNodeRejection) {
  if (!error || typeof error !== "object") return false;
  if (error.code === SEND_OUTCOME_UNKNOWN || error.submittedTxids?.length) return false;
  if (error.broadcastTried === false || error.broadcastTried === undefined) return true;
  return isRejection(error);
}
