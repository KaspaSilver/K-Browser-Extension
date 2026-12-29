// The payments of this account that went out and aren't in a block yet (K iOS 5.6 47463893 SlowSends,
// K-Desktop 4423ec5 ui/slow-sends.js; owner 2026-12-17 there). Watched until they land: one that waits
// says so (its send screen, then a row in Notifications), its fee can be raised with the same coins
// (raise-fee.js), and one the network dropped says that, its Kaspa still there. The math and the build are
// shared/engine/slow-sends.js; the node side is wallet.js slowSend*.
//
// Unlike Desktop's: the popup closes when it loses focus, and a full tab can be open beside it. So the
// list lives in localStorage alone, read again for every look and every change (nothing kept here can
// write over the other window's), and a popup opened later goes on watching.
//
// `engine`: { address, kaspa(), snapshot(txid), look(item), coinsThere(item), raise({ item, outputs }),
// feeEstimate(), hold(keys, address), leadWith(keys), release(keys) }. `hooks`: tell(item, { rings }),
// through(item), dropped(item), settled(item), changed(), follow(item, old, new): another try is the one that
// counts, so whatever names the payment by its id moves to it.

import {
  slowSendItem, slowSendShownId, slowSendSompi, slowSendFee, slowSendOutputsAtFee, slowSendAmountIsFixed, slowSendReplaces, slowSendQuote, slowSendFailure,
  SLOW_SENDS_KEPT,
} from "../shared/engine/slow-sends.js";

export const SLOW_SENDS_KEY = "kachat-slow-sends-v1-";
/** A payment waits this long before Notifications says so (K 25 s). */
export const TELL_AFTER_MS = 25_000;
/** Not dropped while a node held it this recently, longer than its coins stay held back. */
const LAST_SEEN_MS = 900_000;
/** How long a send stays on "Sending" for its block (K showsWaiting). */
export const LANDING_MS = 10_000;
const lower = (value) => String(value || "").trim().toLowerCase();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const slowSendsKey = (owner) => `${SLOW_SENDS_KEY}${lower(owner)}`;
const coinKeys = (item) => (item?.coins || []).map((coin) => `${lower(coin.txId)}:${coin.index}`);

/** What one of its tries pays: less when that try's fee came out of it. */
const trySompi = (item, txid) => { const at = (item.txIds || []).indexOf(lower(txid)); return at >= 0 && item.amounts?.[at] != null ? BigInt(item.amounts[at]) : slowSendSompi(item); };

export function createSlowSends({ engine, storage = globalThis.localStorage, now = () => Date.now(), hooks = {}, wait = sleep, locks = globalThis.navigator?.locks } = {}) {
  let account = null;
  let loop = null;
  let loopToken = 0;
  /** The ones a screen of this window is showing: no row in Notifications for those. */
  const onScreen = new Set();
  /** When each was first found nowhere, and how many looks in a row since: one bad read is never "dropped". */
  const unknownSince = new Map();
  const call = (name, ...args) => { try { return hooks[name]?.(...args); } catch { return undefined; } };

  const read = (owner = account) => {
    if (!owner) return [];
    try {
      const saved = JSON.parse(storage?.getItem(slowSendsKey(owner)) || "[]");
      return Array.isArray(saved) ? saved.filter((item) => item && item.id && Array.isArray(item.txIds) && Array.isArray(item.coins)) : [];
    } catch { return []; }
  };
  const write = (list, owner = account) => {
    if (!owner) return;
    try {
      if (list.length) storage?.setItem(slowSendsKey(owner), JSON.stringify(list));
      else storage?.removeItem(slowSendsKey(owner));
    } catch { /* full: it isn't watched past this window */ }
    call("changed");
  };
  /** Follows the account this window shows. */
  function load() {
    const current = lower(engine?.address) || null;
    if (current === account) return;
    loopToken += 1;
    loop = null;
    onScreen.clear();
    unknownSince.clear();
    account = current;
  }
  const findIn = (list, txid) => list.find((item) => item.txIds.includes(lower(txid)) || item.id === lower(txid)) || null;
  const find = (txid) => findIn(read(), txid);
  function update(id, change, owner = account) {
    const list = read(owner);
    const item = list.find((entry) => entry.id === id);
    if (!item) return null;
    change(item);
    write(list, owner);
    return item;
  }

  /** Something sent since (its `snapshot`) spends what's left over from a waiting one: that would go with it,
   *  so its fee stays. */
  function noteSubmitted(snapshot) {
    if (!account || !snapshot) return;
    const list = read();
    if (!list.length) return;
    const parents = new Set((snapshot.inputs || []).map((input) => lower(input.txId)));
    let changed = false;
    for (const item of list) {
      if (item.isSpentOn || item.txIds.includes(lower(snapshot.id))) continue;
      if (item.txIds.some((id) => parents.has(id))) { item.isSpentOn = true; changed = true; }
    }
    if (changed) write(list);
  }

  /** Right after a send went out. `sources`: each address it may spend from with its spending index (null: the
   *  Chatting Address). Returns the item, or null when it isn't one this can rebuild (it isn't watched then). */
  function watch({ txid, owner, recipient, sources, keepsAmount = false }) {
    load();
    const id = lower(txid);
    if (!id || !account || lower(owner) !== account) return null;
    const known = find(id);
    if (known) return known;
    const item = slowSendItem(engine?.snapshot?.(id), { owner, recipient, sources, keepsAmount, now: now() });
    if (!item) return null;
    write([...read(), item].slice(-SLOW_SENDS_KEPT));
    start();
    return item;
  }
  function pending(txid) { load(); return find(txid); }
  // The try that landed and what it paid, by the payment's id, while this page is open: Sent says that one's (K iOS 38e3570e)
  const landedNow = new Map();
  /** `{ txid, sompi }` of the payment with this first id, once it landed; null before. */
  function landedTry(id) { return landedNow.get(lower(id)) || null; }
  /** What the try with this id paid, once it landed; null when that isn't known. */
  function landedSompi(txid) { return [...landedNow.values()].find((one) => one.txid === lower(txid))?.sompi ?? null; }
  function list() { load(); return read(); }

  async function look(item) {
    try { return await engine.look(item, { now: now() }); } catch { return "unknown"; }
  }

  /** It's in a block. Told once, by whichever window finds it first. */
  function done(id, landed, owner = account) {
    const all = read(owner);
    const item = all.find((entry) => entry.id === id);
    unknownSince.delete(id);
    const shown = onScreen.delete(id);
    if (!item) return;
    write(all.filter((entry) => entry.id !== id), owner);
    const paid = landed ? trySompi(item, landed) : null;
    if (landed) landedNow.set(lower(id), { txid: lower(landed), sompi: paid });
    if (landed && slowSendShownId(item) !== landed) call("follow", item, slowSendShownId(item), landed);
    call("settled", item, landed);
    if (item.isTold && !shown) call("through", item, paid);
  }

  /** Until it's in a block, `ms` at most: "waiting" only when a node still holds it at the end. Landed: `{ landed }`. */
  async function landing(txid, ms = LANDING_MS) {
    let item = pending(txid);
    if (!item) return "unknown";
    const { id } = item;
    const owner = account;
    onScreen.add(id);
    const end = now() + ms;
    let last = "unknown";
    while (now() < end) {
      // kept as it was if another window settled it meanwhile: this screen still asks for itself
      item = findIn(read(owner), id) || item;
      last = await look(item);
      if (last?.landed) { done(id, last.landed, owner); return last; }
      await wait(700);
    }
    if (last !== "waiting") onScreen.delete(id);
    return last;
  }
  /** A Still Waiting screen's looks, after its first ten seconds: four five seconds apart, then every thirty,
   *  only while the page shows. `{ landed }` once it's in a block; null once `open()` is false. */
  async function stillWaiting(txid, open, { hidden = () => typeof document !== "undefined" && document.hidden } = {}) {
    let item = pending(txid);
    const owner = account;
    if (!item) return null;
    for (let quick = 4; ; quick -= 1) {
      await wait(quick > 0 ? 5_000 : 30_000);
      while (open() && hidden()) await wait(1_000);
      if (!open()) return null;
      item = findIn(read(owner), item.id) || item;
      onScreen.add(item.id);
      const result = await look(item);
      if (result?.landed) { done(item.id, result.landed, owner); return open() ? result : null; }
      if (!open()) return null;
    }
  }
  /** A screen about it is up: no row over that. */
  function hold(id) { const item = pending(id); onScreen.add(item?.id || lower(id)); }
  /** The screen that showed it is gone: it's watched here again, and a row in Notifications says it waits. */
  function leave(id) {
    const item = pending(id);
    if (!onScreen.delete(item?.id || lower(id))) return;
    if (item && !item.isTold) tell(item, false);
    start();
  }
  function tell(item, rings) {
    const kept = update(item.id, (entry) => { entry.isTold = true; });
    if (kept) call("tell", kept, { rings });
  }

  /** On opening K and on each account: what was left waiting. */
  function run() { load(); start(); }
  function reset() { loopToken += 1; loop = null; account = null; onScreen.clear(); unknownSince.clear(); }

  function start() {
    if (loop || !read().length) return;
    const token = ++loopToken;
    loop = (async () => {
      for (let round = 0; token === loopToken; round += 1) {
        // a look at once (the popup may only be open a moment), quick at first, then now and then
        await wait(round === 0 ? 1_000 : round < 7 ? 5_000 : 30_000);
        if (token !== loopToken) return;
        if (typeof document !== "undefined" && document.hidden && round >= 7) continue;
        await lookAll(token);
        if (token === loopToken && !read().length) break;
      }
      if (token === loopToken) loop = null;
    })();
  }

  async function lookAll(token = loopToken) {
    const owner = account;
    if (!owner) return;
    for (const item of read(owner)) {
      if (onScreen.has(item.id)) continue;
      const result = await look(item);
      if (owner !== account || token !== loopToken) return;
      const kept = findIn(read(owner), item.id);
      if (!kept) continue;
      if (result?.landed) { done(item.id, result.landed, owner); continue; }
      const age = now() - Number(item.startedAt || now());
      // a raise starts a node's day over
      const tryAge = now() - Number(item.raisedAt || item.startedAt || now());
      if (result === "waiting") {
        if (now() - Number(kept.seenAt || 0) > 60_000) update(item.id, (entry) => { entry.seenAt = now(); });
        // its coins stay out of every pick for as long as it waits
        await engine.hold?.(item);
        unknownSince.delete(item.id);
      } else {
        const seen = unknownSince.get(item.id) || { since: now(), looks: 0 };
        unknownSince.set(item.id, { since: seen.since, looks: seen.looks + 1 });
        // longer than its coins stay held back, and over several looks: one node's bad answer isn't "dropped".
        // One a day old was dropped by every node long since, so a short visit of the popup settles it too.
        const long = tryAge > 3_600_000 && now() - seen.since > LAST_SEEN_MS && seen.looks + 1 >= 4;
        const dayOld = tryAge > 90_000_000 && now() - Number(kept.seenAt || 0) > LAST_SEEN_MS && seen.looks + 1 >= 4;
        if (long || dayOld) { await dropped(kept, owner); continue; }
      }
      if (result !== "waiting" || kept.isTold || age <= TELL_AFTER_MS || onScreen.has(item.id)) continue;
      tell(kept, true);
    }
  }

  /** No node holds it any more: they drop one that waited a day. Its coins still there, nothing was paid, and that's said. */
  async function dropped(item, owner) {
    const there = await engine.coinsThere(item).catch(() => null);
    if (there == null || owner !== account) return;
    const all = read(owner);
    if (!all.some((entry) => entry.id === item.id)) return;
    write(all.filter((entry) => entry.id !== item.id), owner);
    unknownSince.delete(item.id);
    call("settled", item, null);
    if (!there) return;
    // sent again, it spends these same coins first, so both can't land: no longer held back, and marked to lead
    // the next pick (K audit 2026-12-17-2 H1)
    const keys = coinKeys(item);
    await engine.release?.(keys);
    await engine.leadWith?.(keys);
    call("dropped", item);
  }

  /** The fees on offer to raise it (slowSendQuote), with the network's own estimate. */
  async function quote(item) {
    let estimate = null;
    try { estimate = await engine.feeEstimate(); } catch { estimate = null; }
    try { return slowSendQuote(await engine.kaspa(), item, estimate); } catch { return null; }
  }

  /** The same payment, same coins, at `fee` (sompi). Returns its new id. One raise at a time across windows. */
  async function raise(id, fee) {
    load();
    const owner = account;
    const run_ = () => raiseNow(id, fee, owner);
    return typeof locks?.request === "function" && find(id) ? locks.request(`kapay-raise-${find(id).id}`, run_) : run_();
  }
  async function raiseNow(id, fee, owner) {
    const before = pending(id);
    if (!before || !owner || owner !== account || owner !== lower(before.owner)) throw slowSendFailure("gone");
    const seen = await look(before);
    if (seen?.landed) { done(before.id, seen.landed, owner); throw slowSendFailure("landed"); }
    // as it is now: something sent meanwhile may spend what's left over from it
    const item = pending(id);
    if (!item || owner !== account) throw slowSendFailure("gone");
    if (item.isSpentOn) throw slowSendFailure("dependedOn");
    const wanted = BigInt(fee);
    if (wanted <= slowSendFee(item)) throw slowSendFailure("tooLow");
    const outputs = slowSendOutputsAtFee(item, wanted);
    if (!outputs) throw slowSendFailure(slowSendAmountIsFixed(item) ? "amountFixed" : "notEnough");
    if (!slowSendReplaces(await engine.kaspa(), item, wanted)) throw slowSendFailure("tooLow");
    const old = slowSendShownId(item);
    // Saved before it's sent, the one before still the one named: a popup closed before the node answers would
    // otherwise never know the try that counts, and say it didn't go through.
    const add = (entry, txid) => {
      if (!entry.txIds.includes(txid)) { entry.txIds.push(txid); entry.amounts.push(String(outputs[0].sompi)); }
      entry.outputs = outputs;
      entry.raisedAt = now();
    };
    const onSigned = (id_) => update(item.id, (entry) => { add(entry, lower(id_)); entry.follows = old; }, owner);
    let txid;
    try {
      txid = lower(await engine.raise({ item, outputs, onSigned }));
    } catch (error) {
      if (error?.answerLost && error.txid) {
        // nobody can say which try counts yet: it's known, and the one before stays named until one lands
        onSigned(error.txid);
        return lower(error.txid);
      }
      // refused: as it was
      update(item.id, (entry) => {
        entry.txIds = item.txIds; entry.amounts = item.amounts; entry.outputs = item.outputs; entry.follows = item.follows;
        if (item.raisedAt) entry.raisedAt = item.raisedAt; else delete entry.raisedAt;
      }, owner);
      const again = await look(findIn(read(owner), item.id) || item);
      if (again?.landed) { done(item.id, again.landed, owner); throw slowSendFailure("landed"); }
      const text = String(error?.message || error || "").toLowerCase();
      if (text.includes("in the mempool") || text.includes("fee")) throw slowSendFailure("tooLow");
      throw error;
    }
    const kept = update(item.id, (entry) => { add(entry, txid); entry.follows = null; }, owner);
    call("follow", kept || item, old, txid);
    return txid;
  }

  return { watch, noteSubmitted, pending, list, landing, stillWaiting, hold, leave, run, reset, quote, raise, look, lookAll, landedTry, landedSompi };
}
