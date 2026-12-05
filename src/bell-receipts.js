// What the bell's received-Kaspa look decides - pure, so tools/test-ios-46bde0ad-kusdt-bell.mjs runs
// it without the popup (K-Desktop 76e344e ui/address-activity.js, K iOS 46bde0ad
// AddressActivityNotifier): which addresses are in the bell at all, what an increase the history
// doesn't explain really is, whether a transaction is your own, and stable row ids.

/** How many of an address's coins an unexplained increase reads (K 46bde0ad
 *  announceUnattributedCoins: a handful per address per look; the rest are named by the neutral
 *  "Balance increased by"). */
export const UNATTRIBUTED_COIN_READS = 5;

/** How many of a transaction's unresolved inputs are looked up (spendsOwnFunds). */
const UNRESOLVED_INPUT_READS = 8;

/** A REST transaction's block time in ms, 0 when unknown. */
export function txBlockTimeMs(tx) {
  const time = Number(tx?.block_time);
  return Number.isFinite(time) && time > 0 ? time : 0;
}

/** The network's median time runs this far behind the present. */
const MEDIAN_TIME_LAG_MS = 3 * 60_000;

/** How far a clock reading `now` is ahead of a network whose median time is `medianMs`: 0 when it
 *  isn't by more than the median's own lag, a day at most (a node that fell behind says little). */
export function clockAhead(now, medianMs) {
  if (!(Number(medianMs) > 0)) return 0;
  const ahead = Number(now) - Number(medianMs) - MEDIAN_TIME_LAG_MS;
  return ahead > 0 ? Math.min(ahead, 24 * 60 * 60 * 1000) : 0;
}

/** Whether a receive on this address goes in the bell at all (K 46bde0ad listsInBell, owner
 *  2026-12-01: "If you have notifications off for an address it should stay out entirely of the
 *  bell"): its own switch (Manage Addresses' ⋮), and for a Cold Storage address its account's Alerts
 *  unless it is also a spending address or the Chatting Address (`alertsOff`: every list it is on
 *  has them off). */
export function listsInBell({ switchOn = true, alertsOff = false } = {}) {
  return switchOn !== false && alertsOff !== true;
}

/** A short, stable hash (FNV-1a, 64-bit, hex) for bell ids (K 46bde0ad stableHash): the same coins
 *  always give the same id, so the bell keeps one row for them and a deleted one stays gone. */
export function stableNotificationHash(text) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(String(text ?? ""))) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16);
}

/** The bell id of a "Received kUSDT" row: from its coins' outpoints, else the time given. */
export function kusdtBellId(outpoints, stamp) {
  const list = Array.isArray(outpoints) ? outpoints.map((o) => String(o).toLowerCase()).filter(Boolean).sort() : [];
  return `kusdt-${list.length ? stableNotificationHash(list.join(",")) : stamp}`;
}

/**
 * Whether `tx` (as the REST API sends it) spends from any of `own` (lowercased addresses): true as
 * soon as one input is, false when every input is placed and none is, null when some couldn't be
 * placed. An input the API left unresolved (usual for a transaction seconds old) is looked up in the
 * transaction that made it: `outputAddress(txid, index)` -> its address, or null.
 */
export async function spendsOwnFunds(tx, own, { outputAddress = null } = {}) {
  const inputs = Array.isArray(tx?.inputs) ? tx.inputs : [];
  if (!inputs.length) return null;
  const unresolved = [];
  let unknown = false;
  for (const input of inputs) {
    const address = String(input?.previous_outpoint_address || input?.previous_outpoint_resolved?.script_public_key_address || "").trim().toLowerCase();
    if (address) {
      if (own.has(address)) return true;
      continue;
    }
    const hash = String(input?.previous_outpoint_hash ?? "").trim().toLowerCase();
    const index = Number(input?.previous_outpoint_index);
    if (!hash || input?.previous_outpoint_index == null || !Number.isInteger(index) || index < 0) unknown = true;
    else unresolved.push({ hash, index });
  }
  for (const [position, { hash, index }] of unresolved.entries()) {
    if (position >= UNRESOLVED_INPUT_READS) return null;
    let address = null;
    try { address = outputAddress ? await outputAddress(hash, index) : null; } catch { address = null; }
    if (!address) { unknown = true; continue; }
    if (own.has(String(address).toLowerCase())) return true;
  }
  return unknown ? null : false;
}

/** How long a transaction whose inputs can't be placed yet (spendsOwnFunds null: usual for one
 *  seconds old) is left for a later look to decide (audit 2026-12-05 C5). */
export const OWN_UNKNOWN_WAIT_MS = 10 * 60_000;

/**
 * spendsOwnFunds' answer as the bell acts on it (audit 2026-12-05 C5): true and false as they are;
 * null - not known yet - stays null (nothing filed, the address's starting point stays, the next look
 * decides) until the transaction is `wait` old (`ageMs`), then it counts as someone else's, as before:
 * a payment is never held back for good. Your own change no longer rings while its inputs resolve.
 */
export function ownVerdict(own, ageMs, wait = OWN_UNKNOWN_WAIT_MS) {
  if (own === true || own === false) return own;
  return Number(ageMs) > wait ? false : null;
}

/**
 * An increase the address's newest history doesn't explain (its read failed, or none of the
 * transactions it returned pays the address), checked against the coins the address holds now
 * (K 46bde0ad, owner 2026-12-01: the same "Balance increased by 1.94454365 KAS" was filed twice,
 * hours apart):
 * - every coin's transaction handled before: nothing came (`nothingNew`), the balance only read low
 *   once (a lagging node, a send in flight) and is back;
 * - each new coin's transaction is read (`fetchTx(txid)`, at most `maxReads`), newest first as
 *   `coinTxIds` gives them: one at or below `floor` was already looked at (the handled list keeps
 *   only the newest 500, so it can't be what says "seen": audit 2026-12-01-3 N1) and so were all the
 *   older ones after it, which is where this stops; your own (`isOwn(tx, txid)` true: change, a move)
 *   is never news; one whose answer is null (not known yet, ownVerdict) is left for the next look
 *   (`undecided`: not handled, not filed - audit 2026-12-05 C5); anything else is a receipt
 *   `{ txid, amount, blockTime }` (`readTo(tx)` -> BigInt sompi paid to the address, null when unreadable);
 * - only a transaction that can't be read leaves the neutral row (`unread`), for what the receipts
 *   didn't cover (`filed`, audit N2).
 * `handled`: the txids already handled (a Set, lowercased). `handledNow`: what to add to it, read and
 * unread alike. `switched()` true after an await: stop, nothing is filed (`abandoned`).
 */
export async function unattributedCoinReceipts({
  coinTxIds = [], handled = new Set(), floor = 0, fetchTx, isOwn = async () => false, readTo,
  maxReads = UNATTRIBUTED_COIN_READS, switched = () => false,
} = {}) {
  const fresh = [...new Set([...coinTxIds].map((id) => String(id || "").trim().toLowerCase()).filter(Boolean))]
    .filter((id) => !handled.has(id));
  const out = { nothingNew: fresh.length === 0, receipts: [], handledNow: [], unread: [], undecided: [], filed: 0n, abandoned: false };
  const floorMs = Number(floor) > 0 ? Number(floor) : 0;
  for (const [position, txid] of fresh.entries()) {
    if (position >= maxReads) { out.unread.push(txid); continue; }
    let tx = null;
    try { tx = await fetchTx(txid); } catch { tx = null; }
    if (switched()) { out.abandoned = true; return out; }
    if (!tx) { out.unread.push(txid); continue; }
    const blockTime = txBlockTimeMs(tx);
    if (floorMs > 0 && blockTime > 0 && blockTime <= floorMs) { out.handledNow.push(txid); break; }
    let own = false;
    try { own = await isOwn(tx, txid); } catch { own = false; }
    if (switched()) { out.abandoned = true; return out; }
    // not known yet (audit 2026-12-05 C5): neither handled nor filed, the next look decides
    if (own === null) { out.undecided.push(txid); continue; }
    out.handledNow.push(txid);
    if (own === true) continue;
    let amount = null;
    try { amount = readTo(tx); } catch { amount = null; }
    if (amount == null || amount <= 0n) continue;
    out.filed += amount;
    out.receipts.push({ txid, amount, blockTime });
  }
  out.handledNow.push(...out.unread);
  return out;
}
