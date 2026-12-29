// Slow sends and Raise the Fee (K iOS 5.6 47463893, K-Desktop 4423ec5): src/slow-sends.js with the real
// engine math and SDK against a pretend network, two windows sharing one localStorage.
// Run: node tools/test-slow-sends.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const kaspa = await import("../shared/kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(new URL("../shared/kaspa/kaspa_bg.wasm", import.meta.url)) });
kaspa.PendingTransaction.prototype.submit = function submit(rpc) { return rpc.submitTransaction({ transaction: this.transaction, allowOrphan: false }); };
const { sendKaspa, submittedTransactionSnapshot, clearJustSpentOutpoints } = await import("../shared/engine/transactions.js");
const { buildRaisedSlowSend, slowSendFee, slowSendSompi } = await import("../shared/engine/slow-sends.js");
const { createSlowSends, slowSendsKey, TELL_AFTER_MS } = await import("../src/slow-sends.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const KEY = "b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef";
const privateKey = new kaspa.PrivateKey(KEY);
const SOURCE = privateKey.toAddress("mainnet").toString();
const DEST = new kaspa.PrivateKey("c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9").toAddress("mainnet").toString();
const txid = (n) => n.toString(16).padStart(64, "0");
const coin = (n, sompi) => ({ address: SOURCE, outpoint: { transactionId: txid(n), index: 0 }, amount: BigInt(sompi), scriptPublicKey: kaspa.payToAddressScript(SOURCE), blockDaaScore: 10n, isCoinbase: false });

/** A real send of `amountKas` from `coins`; -> its txid. */
async function sendOut(coins, amountKas) {
  clearJustSpentOutpoints();
  const node = { getUtxosByAddresses: async () => ({ entries: coins }), submitTransaction: async ({ transaction }) => ({ transactionId: String(transaction.id) }) };
  const result = await sendKaspa({ kaspa, rpc: node, withRpc: async (fn) => fn(node), privateKey: KEY, sourceAddress: SOURCE, destinationAddress: DEST, amountKas });
  return result.txids.at(-1);
}
function world() {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  const net = { state: new Map(), there: true, estimate: null, raised: [], held: [], led: [], refuse: null };
  let clock = 1_000_000;
  const open = () => {
    const told = [];
    const hook = (name) => (item, extra) => told.push([name, item.id, extra]);
    const slow = createSlowSends({
      engine: {
        address: SOURCE, kaspa: async () => kaspa, snapshot: submittedTransactionSnapshot,
        look: async (item) => { for (const id of [...item.txIds].reverse()) { const s = net.state.get(id); if (s === "landed") return { landed: id }; if (s === "waiting") return "waiting"; } return "unknown"; },
        coinsThere: async () => net.there,
        feeEstimate: async () => { if (!net.estimate) throw new Error("none"); return net.estimate; },
        raise: async ({ item, outputs, onSigned }) => {
          const tx = buildRaisedSlowSend(kaspa, item, outputs, { [SOURCE]: { privateKey: KEY } });
          onSigned(String(tx.id));
          if (net.closes) { for (const id of item.txIds) net.state.set(id, "gone"); net.state.set(String(tx.id), "waiting"); return new Promise(() => {}); }
          if (net.refuse) { const e = net.refuse; if (e.answerLost) e.txid = String(tx.id); throw e; }
          net.raised.push(tx); for (const id of item.txIds) net.state.set(id, "gone"); net.state.set(String(tx.id), "waiting");
          return String(tx.id);
        },
        hold: async (item) => net.held.push(item.id), release: () => {}, leadWith: (keys) => net.led.push(...keys),
      },
      storage, now: () => clock, locks: null,
      wait: async (ms) => { clock += ms; await new Promise((r) => setImmediate(r)); },
      hooks: { tell: hook("tell"), through: hook("through"), dropped: hook("dropped"), settled: hook("settled"), follow: hook("follow") },
    });
    return { slow, told };
  };
  return { net, store, open, pass: (ms) => { clock += ms; } };
}
const watchArgs = (id) => ({ txid: id, owner: SOURCE, recipient: DEST, sources: { [SOURCE]: null } });

await check("a send that lands is Sent, and nothing is kept", async () => {
  const w = world(); const { slow, told } = w.open();
  const id = await sendOut([coin(1, 5e8)], "1.5");
  assert.ok(slow.watch(watchArgs(id)));
  w.net.state.set(id, "landed");
  assert.deepEqual(await slow.landing(id, 10_000), { landed: id });
  assert.equal(w.store.size, 0);
  assert.deepEqual(told.map((t) => t[0]), ["settled"]);
});

await check("one still in the mempool after ten seconds is waiting; leaving it files a quiet row, landing later says it went through", async () => {
  const w = world(); const { slow, told } = w.open();
  const id = await sendOut([coin(2, 5e8)], "1.5");
  slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  assert.equal(await slow.landing(id, 10_000), "waiting");
  slow.leave(id);
  assert.deepEqual(told, [["tell", id, { rings: false }]]);
  w.net.state.set(id, "landed");
  await slow.lookAll();
  assert.deepEqual(told.slice(1).map((t) => t[0]), ["settled", "through"]);
  assert.equal(slow.list().length, 0);
  slow.reset();
});

await check("the popup closed on Still Waiting: the next one watches it, says so once, and holds its coins", async () => {
  const w = world(); const first = w.open();
  const id = await sendOut([coin(3, 5e8)], "1.5");
  first.slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  await first.slow.landing(id, 10_000);
  first.slow.reset(); // gone with the popup, no leave()
  w.pass(TELL_AFTER_MS);
  const next = w.open(); next.slow.list();
  await next.slow.lookAll(); await next.slow.lookAll();
  assert.deepEqual(next.told, [["tell", id, { rings: true }]]);
  assert.ok(w.net.held.includes(id));
  next.slow.reset();
});

await check("raised: the same coins and payment, a higher fee out of the change, the new try is what counts", async () => {
  const w = world(); const { slow } = w.open();
  const id = await sendOut([coin(4, 5e8)], "1.5");
  const item = slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  const before = slowSendFee(item);
  const quote = await slow.quote(item);
  assert.ok(quote.least > before && quote.suggested >= before * 2n && quote.most >= quote.suggested);
  const raised = await slow.raise(id, quote.suggested);
  const tx = w.net.raised[0];
  assert.equal(String(tx.id), raised);
  assert.equal(String([...tx.inputs][0].previousOutpoint.transactionId), txid(4));
  assert.equal([...tx.outputs][0].value, 150_000_000n, "the payment is what it was");
  const now = slow.pending(raised);
  assert.equal(now.id, id); assert.deepEqual(now.txIds, [id, raised]);
  assert.equal(slowSendFee(now), quote.suggested);
  assert.equal(slowSendSompi(now), 150_000_000n);
  await assert.rejects(slow.raise(id, quote.suggested), (e) => e.slowSend === "tooLow");
  slow.reset();
});

await check("Sent names the try that landed and what that one paid (K iOS 38e3570e)", async () => {
  const w = world(); const { slow, told } = w.open();
  const id = await sendOut([coin(41, 5e8)], "4.9979"); // nothing left over: a raise comes out of the amount
  slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  await slow.landing(id, 1);
  const first = slow.pending(id);
  const paid = BigInt(first.amounts[0]);
  assert.equal(slow.landedTry(id), null, "nothing landed yet");
  const raised = await slow.raise(id, 10_000_000n);
  assert.ok(BigInt(slow.pending(id).amounts[1]) < paid);
  // the first try lands after all
  w.net.state.set(id, "landed"); w.net.state.set(raised, "gone");
  await slow.landing(id, 10_000);
  assert.deepEqual(slow.landedTry(id), { txid: id, sompi: paid });
  assert.equal(slow.landedSompi(id), paid);
  assert.equal(slow.landedSompi(raised), null);
  assert.ok(told);
});

await check("a raise is refused once it landed, once something spends its change, and past what's left", async () => {
  const w = world(); const { slow } = w.open();
  const id = await sendOut([coin(5, 5e8)], "1.5");
  slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  await assert.rejects(slow.raise(id, 9_000_000_000n), (e) => e.slowSend === "notEnough");
  slow.noteSubmitted({ id: txid(99), inputs: [{ txId: id }] });
  await assert.rejects(slow.raise(id, 10_000_000n), (e) => e.slowSend === "dependedOn");
  w.net.state.set(id, "landed");
  await assert.rejects(slow.raise(id, 10_000_000n), (e) => e.slowSend === "landed");
  await assert.rejects(slow.raise(id, 10_000_000n), (e) => e.slowSend === "gone");
});

await check("a raise whose answer was lost keeps both tries; whichever lands settles it", async () => {
  const w = world(); const { slow, told } = w.open();
  const id = await sendOut([coin(6, 5e8)], "1.5");
  slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  w.net.refuse = Object.assign(new Error("Connection lost"), { answerLost: true });
  const raised = await slow.raise(id, 10_000_000n);
  assert.equal(slow.pending(id).follows, id);
  w.net.state.set(id, "landed");
  await slow.lookAll();
  assert.equal(slow.pending(raised), null);
  assert.equal(told.at(-1)[0], "settled");
});

await check("the popup closes mid-raise: the new try is known, still waiting, and never said to have failed (review 2)", async () => {
  const w = world(); const first = w.open();
  const id = await sendOut([coin(20, 5e8)], "1.5");
  first.slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  w.net.closes = true;
  first.slow.raise(id, 10_000_000n);
  await new Promise((r) => setTimeout(r, 50));
  first.slow.reset();
  const next = w.open(); next.slow.list();
  w.pass(3_700_000);
  for (let i = 0; i < 6; i += 1) { await next.slow.lookAll(); w.pass(400_000); }
  assert.ok(!next.told.some((t) => t[0] === "dropped"));
  const item = next.slow.pending(id);
  assert.equal(item.txIds.length, 2); assert.equal(item.follows, id);
  w.net.state.set(item.txIds[1], "landed");
  await next.slow.lookAll();
  assert.deepEqual(next.told.at(-3).slice(0, 2), ["follow", id]);
  next.slow.reset();
});

await check("a raise the node refuses leaves the payment as it was", async () => {
  const w = world(); const { slow } = w.open();
  const id = await sendOut([coin(21, 5e8)], "1.5");
  const before = structuredClone(slow.watch(watchArgs(id))); w.net.state.set(id, "waiting");
  w.net.refuse = new Error("Rejected transaction: fee rate");
  await assert.rejects(slow.raise(id, 10_000_000n), (e) => e.slowSend === "tooLow");
  const now = slow.pending(id);
  assert.deepEqual([now.txIds, now.outputs, now.amounts, now.follows], [before.txIds, before.outputs, before.amounts, null]);
  slow.reset();
});

await check("a day old but seen waiting minutes ago isn't dropped yet; a raise starts the day over (review 1)", async () => {
  const w = world(); const { slow, told } = w.open();
  const id = await sendOut([coin(22, 5e8)], "1.5");
  slow.watch(watchArgs(id)); w.net.state.set(id, "waiting");
  w.pass(100_000_000); await slow.lookAll();
  w.net.state.set(id, "gone");
  for (let i = 0; i < 6; i += 1) await slow.lookAll();
  assert.equal(slow.list().length, 1);
  w.pass(1_000_000); for (let i = 0; i < 2; i += 1) await slow.lookAll();
  assert.equal(told.at(-1)[0], "dropped");
  slow.reset();
});

await check("two windows: a change in one is seen by the other, and it's told once", async () => {
  const w = world(); const a = w.open(); const b = w.open();
  const one = await sendOut([coin(7, 5e8)], "1.5"); const two = await sendOut([coin(8, 5e8)], "1.1");
  a.slow.watch(watchArgs(one)); b.slow.watch(watchArgs(two));
  assert.equal(a.slow.list().length, 2); assert.equal(b.slow.list().length, 2);
  w.net.state.set(one, "waiting"); w.net.state.set(two, "landed"); w.pass(60_000);
  await a.slow.lookAll(); await b.slow.lookAll();
  assert.equal([...a.told, ...b.told].filter((t) => t[0] === "tell").length, 1);
  assert.equal([...a.told, ...b.told].filter((t) => t[0] === "settled").length, 1);
  a.slow.reset(); b.slow.reset();
});

await check("never dropped on a bad read; dropped after hours of looks, its coins leading the next pick", async () => {
  const w = world(); const { slow, told } = w.open();
  const id = await sendOut([coin(9, 5e8)], "1.5");
  slow.watch(watchArgs(id));
  for (let i = 0; i < 6; i += 1) await slow.lookAll();
  assert.equal(slow.list().length, 1);
  w.pass(3_700_000);
  for (let i = 0; i < 6; i += 1) await slow.lookAll();
  assert.equal(told.at(-1)[0], "dropped");
  assert.deepEqual(w.net.led, [`${txid(9)}:0`]);
  assert.equal(w.store.has(slowSendsKey(SOURCE)), false);
  slow.reset();
});

await check("another account's send isn't watched, nor a payment from an address that isn't the account's", async () => {
  const w = world(); const { slow } = w.open();
  const id = await sendOut([coin(10, 5e8)], "1.5");
  assert.equal(slow.watch({ ...watchArgs(id), owner: DEST }), null);
  assert.equal(slow.watch({ ...watchArgs(id), sources: { [DEST]: null } }), null);
});

console.log(`\n${passed} passed`);
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n\n")}`); process.exit(1); }
