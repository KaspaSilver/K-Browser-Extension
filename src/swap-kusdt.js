// Swap's kUSDT side (K iOS 518fdc8c TrestlyTrade / KusdtSwapFromPicker / TrestlyApprovalSheet, as
// K-Desktop d570abd wires them in ui/app.js swapKusdtDeps): Trestly's pinned pool code in its own
// worker (shared/engine/kusdt-wallet-core.js; its fetches go only to the Trestly API and the public
// Kaspa resolvers, straight from the worker), the trade itself (shared/engine/kusdt-trade.js), and
// what only the extension knows - the account's addresses, their keys, the coin holds and the bell.
//
// The key: the trade asks for it synchronously right after Approve, and the vault answers
// asynchronously, so it is fetched on Approve (askAndUnlock), handed over once, for that address
// only, and dropped whatever happens. The approval is the confirmation, as a kUSDT send's is: no
// password (KaPay iOS 5848fb0).

import * as wallet from "./wallet.js";
import * as bell from "./bell.js";
import { kusdt, secretKeyFor, syncKusdtAccount, kusdtAccount } from "./kusdt.js";
import { NETWORK_ID } from "../shared/engine/network.js";
import { getEndpoint } from "../shared/engine/endpoints.js";
import { isQuantumIndex } from "../shared/engine/quantum.js";
import { kusdtDeployment } from "../shared/engine/kusdt.js";
import { kusdtWalletCore } from "../shared/engine/kusdt-wallet-core.js";
import { createTrestlyTrade, TradeError, TRADE_CODE } from "../shared/engine/kusdt-trade.js";
import { coinsInUseReason, enqueueSend } from "../shared/engine/transactions.js";
import { activityId } from "../shared/engine/kusdt-store.js";
import { holdingIdFor } from "../shared/ui/kusdt-wallet.js";

let trade = null;
let unlocked = null;  // { address, hex }: the key for the trade that was just approved
let trading = "";     // the address whose trade is running (the coins it spends are held there)
let tradingMain = ""; // and the account it belongs to
/** How long a trade waits for the node to drop coins a send or trade of K's just spent, polling. */
export const HELD_WAIT_MS = 20_000;
const HELD_POLL_MS = 1_500;

function tradeDeps() {
  return {
    walletCall: (fn, request) => kusdtWalletCore().walletCall(fn, request),
    network: () => NETWORK_ID,
    apiUrl: () => getEndpoint("trestlyApi") || kusdtDeployment(NETWORK_ID).apiBase,
    storage: globalThis.localStorage,
    // every coin the node lists there, held ones included (a hold ends once one is really gone);
    // every window's holds are read first, for coinsInUse right after
    outpointsOf: async (address) => {
      await wallet.refreshCoinHolds();
      let keys = await wallet.outpointsAt(address);
      // A trade or send from here just went out: its coins are held, and the node lists them until
      // it takes the transaction. Trestly's "add only Kaspa" asks for the pool deposit right after
      // its swap (owner 2026-11-30: "it fails the first time and then I have to try again"), so
      // the node gets a moment to drop them before the held coins refuse the trade.
      for (let waited = 0; coinsInUseReason(keys) && waited < HELD_WAIT_MS; waited += HELD_POLL_MS) {
        await new Promise((resolve) => setTimeout(resolve, HELD_POLL_MS));
        await wallet.refreshCoinHolds();
        keys = await wallet.outpointsAt(address);
      }
      return keys;
    },
    // Trestly's code picks its own coins: a trade from an address where one of K's sends still
    // needs a listed coin is refused, nothing sent (K-Desktop 522623c, audit 2026-11-25 #31). The
    // extension's send holds are on the engine's just-spent list (there are no scheduled KaPosts),
    // so every match reads "held", never the engine's scheduled-post words.
    // Coins the node can't list: the engine then refuses the trade while any of those holds is live
    // (K 5d9bb760 coinsClearOfK, its `anyReserved`), as K can't tell whether they're on this address.
    coinsInUse: (keys) => (coinsInUseReason(keys) ? "held" : null),
    anyReserved: () => wallet.heldOutpointKeys().size > 0,
    // the per-address send queue (the engine's default), named here: a send and a trade never
    // pick the same coin
    queue: enqueueSend,
    secretFor: (target) => {
      const key = unlocked;
      unlocked = null;
      return key && key.address === target?.address ? key.hex : null;
    },
    noteSpentOutpoints: (keys) => { wallet.holdSubmittedCoins(keys, trading); },
    // the coins still held back (every window's, read again by outpointsOf just before): a hold
    // ends early on a gone coin only while they're held, so no send of K's could have taken it
    heldOutpoints: () => wallet.heldOutpointKeys(),
    // a swap's KAS side isn't "Received KAS": it can come with no input from an address of yours (the
    // kUSDT coins sit at their contract address), so the bell is told it's this account's own
    markOwnTransaction: (txid) => { if (tradingMain) bell.noteOwnTransaction(tradingMain, txid); },
    // The swap's coins show once Trestly lists them: the kUSDT store looks again on a widening
    // schedule until one does (K 961fc05a TokenWallet.followTrade, K-Desktop 9c30208). A trade
    // with no txid (it may have gone out) gets the one look 4 s later, as before.
    afterTrade: ({ txid = null } = {}) => {
      if (txid) kusdt().followTrade(txid);
      else setTimeout(() => { kusdt().refresh().catch(() => {}); }, 4000);
    },
  };
}

/** The popup's trade (one per popup, so one trade per address at a time). */
export function swapTrade() {
  if (!trade) trade = createTrestlyTrade(tradeDeps());
  return trade;
}

/**
 * The whole trade for `target` ({ label, address, spendingIndex }): `askApproval(request)` shows the
 * approval and answers true (Approve) or false. On Approve the address's key is fetched from the
 * vault for this one execute. Resolves as createTrestlyTrade's run; throws its TradeError.
 */
export async function runKusdtSwap({ params, target, askApproval, isClosed }) {
  return runTrestlyTrade({ method: "kusdt_swap", params, target, native: true, askApproval, isClosed });
}

/** The trades Trestly's site may ask K for (K iOS TrestlyProvider.tradeMethods). */
export const SITE_TRADE_METHODS = Object.freeze(["kusdt_swap", "kusdt_addLiquidity", "kusdt_removeLiquidity"]);

/**
 * One trade on Trestly's pool, from K's own Swap (`native`) or asked by Trestly's site (K iOS
 * TrestlyProvider.trade, through the approval window): Trestly's code prepares it, `askApproval`
 * shows it, and only on Approve is the address's key fetched and handed to their `execute`.
 * `beforeKey()`: a last check right after Approve (the approval window claims the request from
 * the worker there); false declines, nothing signed.
 */
export async function runTrestlyTrade(args) {
  return withAddressTradeLock(args.target?.address, () => runTrestlyTradeNow(args));
}

/** What a second trade from an address hears while one is under way in another window. */
export const TRADE_UNDER_WAY_MESSAGE = "Another kUSDT trade from this address is under way.";
const TRADE_LOCK_PREFIX = "kachat-kusdt-trade:";
const LOCK_TAKEN = Symbol("lock taken");

/** `run()` while this window holds the address's trade lock (audit 2026-12-05 S6): the native Swap
 *  and a trade Trestly's site asks for (src/approve.js, another window) never run at once on one
 *  address - the engine's own guard is per page. Taken or refused at once, never waited for; without
 *  Web Locks, no lock. */
export async function withAddressTradeLock(address, run) {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request || !address) return run();
  const answer = await locks.request(`${TRADE_LOCK_PREFIX}${String(address).toLowerCase()}`, { ifAvailable: true }, (lock) => (lock ? run() : LOCK_TAKEN));
  if (answer === LOCK_TAKEN) throw new TradeError(TRADE_CODE.busy, TRADE_UNDER_WAY_MESSAGE);
  return answer;
}

async function runTrestlyTradeNow({ method, params, target, native = false, askApproval, isClosed, beforeKey = async () => true }) {
  const t = swapTrade();
  trading = target.address;
  tradingMain = kusdtAccount() || "";
  try {
    return await t.run({
      method,
      params,
      target,
      native,
      isClosed,
      ask: async (request) => {
        unlocked = null;
        if ((await askApproval(request)) !== true || isClosed()) return false;
        if ((await beforeKey()) !== true || isClosed()) return false;
        const hex = await secretKeyFor({ spendingIndex: target.spendingIndex ?? null, address: target.address });
        // no key: the trade refuses it itself ("K couldn't unlock this address's key")
        if (hex) unlocked = { address: target.address, hex };
        return true;
      },
    });
  } finally {
    unlocked = null;
    trading = "";
    tradingMain = "";
  }
}

/**
 * Swap From (K iOS KusdtSwapFromPicker): the Chatting Address, every address holding kUSDT, and the
 * regular spending addresses holding KAS - never a quantum-resistant one (Trestly's code trades
 * only from plain Schnorr addresses). -> [{ label, address, spendingIndex, units, kasSompi }]
 */
export async function kusdtFromChoices() {
  await syncKusdtAccount();
  const owner = kusdtAccount();
  if (!owner) return [];
  const w = kusdt();
  const held = w.heldHoldings?.() || [];
  const unitsOf = (address) => held.find((h) => h.address === address)?.units ?? 0n;
  const list = [{ label: "Chatting Address", address: owner, spendingIndex: null, units: unitsOf(owner) }];
  for (const h of held) {
    if (h.spendingIndex == null || isQuantumIndex(h.spendingIndex) || list.some((c) => c.address === h.address)) continue;
    list.push({ label: w.labelOf(h), address: h.address, spendingIndex: h.spendingIndex, units: h.units ?? 0n });
  }
  let rows = [];
  try { rows = (await wallet.spendingList()).rows || []; } catch { rows = []; }
  for (const r of rows) {
    if (r.quantum || isQuantumIndex(r.index) || !(r.balanceSompi > 0n) || list.some((c) => c.address === r.address)) continue;
    list.push({ label: r.label, address: r.address, spendingIndex: r.index, units: 0n });
  }
  let balances = {};
  try { balances = await wallet.balancesFor(list.map((c) => c.address)); } catch { balances = {}; }
  if (kusdtAccount() !== owner) return [];
  return list.map((c) => ({ ...c, kasSompi: balances[c.address] ?? null }));
}

/** The kUSDT `address` holds, in units, as the kUSDT state knows it (K iOS 6b99c6dd kusdtFromUnits). */
export function kusdtUnitsAt(address) {
  const target = String(address || "").toLowerCase();
  if (!target) return 0n;
  return (kusdt().heldHoldings?.() || []).filter((h) => String(h.address).toLowerCase() === target).reduce((sum, h) => sum + BigInt(h.units ?? 0n), 0n);
}

/** The kUSDT state for the active account, looked up again when it's old (Swap's Available). */
export async function kusdtHoldingsFresh() {
  await syncKusdtAccount();
  await kusdt().refreshIfStale?.();
}

/** The swap in that address's kUSDT history and a line in the bell (K iOS TrestlyTrade.recordSwap). */
export function noteKusdtSwap({ record, target, owner }) {
  if (!record || !owner) return;
  try {
    const holdingId = holdingIdFor(target?.spendingIndex ?? null);
    kusdt().storeFor(owner)?.record({
      id: activityId(record.txid, holdingId, "swapped"), kind: "swapped", units: record.kusdtUnits,
      counterparty: "Trestly", holdingId, fee: record.fee, outgoing: record.sold,
    });
  } catch { /* the history's own problem */ }
  bell.record({ id: `trestly-swap-${record.txid}`, source: "wallet", title: record.title, body: record.text, timestamp: Date.now(), targetId: "kusdt", account: owner });
}

/** A kUSDT trade whose outcome isn't known (it may have gone out): a line in the bell of the account
 *  it started on, opening Manage kUSDT, whether or not Swap is still open (K 46bde0ad
 *  TrestlyTrade.recordMaybeSent). `summary`: what was traded ("10 KAS → 0.26 kUSDT"), when known. */
export function noteMaybeSentSwap({ owner, summary = "", message = "" }) {
  if (!owner) return;
  const now = Date.now();
  bell.recordFor(owner, {
    id: `trestly-swap-unknown-${now}`, source: "wallet", title: "Swap Outcome Unknown",
    body: [summary, message].map((t) => String(t || "").trim()).filter(Boolean).join(". "), timestamp: now, targetId: "kusdt",
  });
}

/** A kUSDT trade just approved and being sent: a line in the bell of the account it started on, there
 *  before the pool is asked, so a popup closed mid-send (it closes when it loses focus) still leaves a
 *  trace of a trade that may have landed (audit 2026-12-13 W1). The answer replaces it
 *  (clearSendingSwap, then noteKusdtSwap or noteMaybeSentSwap). -> its id. */
export function noteSendingSwap({ owner, summary = "" }) {
  if (!owner) return null;
  const now = Date.now();
  const id = `trestly-swap-sending-${now}`;
  bell.recordFor(owner, {
    id, source: "wallet", title: "Swap Sending",
    body: [summary, "If K closed before it finished, check Manage kUSDT before trading again."].filter(Boolean).join(". "),
    timestamp: now, targetId: "kusdt",
  });
  return id;
}
/** The trade answered: its Swap Sending line goes. */
export function clearSendingSwap(owner, id) {
  if (owner && id) bell.dropFor(owner, id);
}

/** `/terms` on Trestly's site for this network (trestly.io on mainnet). */
export function trestlyTermsUrl() {
  try {
    const u = new URL(kusdtDeployment(NETWORK_ID).siteUrl);
    return u.protocol === "https:" ? `${u.origin}/terms` : "https://trestly.io/terms";
  } catch { return "https://trestly.io/terms"; }
}
