// Multi Send (K iOS 5.6 01fb2214, 47463893; K-Desktop f960e87), a slow send's Raise the Fee and Send's Fresh Address,
// through the real src/wallet.js, engine and SDK against a pretend node (fake-node.mjs).
// Run: node tools/test-multi-send.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";
import { createFakeNode } from "./fake-node.mjs";

const root = new URL("..", import.meta.url);
installPage();
// only the extension's storage is wanted here: with a `window`, the SDK's generator takes this for a browser and stops
delete globalThis.window; delete globalThis.document;
const kaspa = await import("../shared/kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(new URL("../shared/kaspa/kaspa_bg.wasm", import.meta.url)) });
const node = createFakeNode(kaspa);
const account = { id: "acc", name: "A", mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about", passphrase: "", family: "kaspaStandard", identityIndex: 0 };
stubModules(root, {
  "src/vault.js": { activeAccountSecrets: async () => account, accountSecretsById: async () => account, readAccounts: async () => ({ activeAccountId: "acc", accounts: [account] }), hasVault: async () => true },
  "shared/engine/rpc.js": { keepRest: true, createRpc: async () => node, disconnectRpc: async () => {}, knownPublicNodes: () => [] },
  "shared/engine/wasm-loader.js": { loadKaspaModule: async () => kaspa },
});
// the REST API: no address has any history, no transaction is known
globalThis.fetch = async (url) => (String(url).includes("transactions-count") ? new Response('{"total":0}') : new Response("[]", { status: 404 }));

const wallet = await import("../src/wallet.js");
const { isQuantumIndex, QUANTUM_INDEX_BASE } = await import("../shared/engine/quantum.js");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const DEST = new kaspa.PrivateKey("c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9").toAddress("mainnet").toString();
const { main } = await wallet.deriveAddresses();
const spending = async (index) => (await wallet.spendingAddressRange(index, 1))[index];
const Q = QUANTUM_INDEX_BASE;
const [r0, r1, q0, q1] = [await spending(0), await spending(1), await spending(Q), await spending(Q + 1)];
const pick = (index, address) => ({ kind: index == null ? "main" : "spending", index, address, label: null, balanceSompi: 0n });
const total = () => [main, r0, r1, q0, q1, DEST].reduce((sum, a) => sum + node.balance(a), 0n);

await check("two regular addresses in one transaction: the Chatting Address last, the change back to it", async () => {
  node.fund(main, 10e8); node.fund(r0, 3e8);
  const picks = [pick(null, main), pick(0, r0)];
  assert.equal(await wallet.multiSendBalance(picks), 1_300_000_000n);
  const plan = await wallet.planMulti({ picks, recipient: DEST, amountSompi: 500_000_000n });
  assert.deepEqual(plan.leaving.map((l) => l.address), [r0, main]);
  assert.equal(plan.leaving.reduce((s, l) => s + l.sompi, 0n), 500_000_000n + plan.feeSompi, "what leaves adds up to the total");
  assert.equal(plan.changeOwner, main); assert.equal(plan.changeGoesToFresh, false);
  const result = await wallet.sendMulti({ picks, recipient: DEST, amountSompi: 500_000_000n, expectedFeeSompi: plan.feeSompi, expectedFrom: new Set(plan.leaving.map((l) => l.address)) });
  assert.equal(result.txids.length, 1);
  assert.equal(node.log.at(-1).spends.length, 2);
  node.mine();
  assert.equal(node.balance(DEST), 500_000_000n);
  assert.equal(node.balance(r0), 0n);
  assert.equal(node.balance(main), 1_300_000_000n - 500_000_000n - plan.feeSompi);
});

await check("its coins are held for the next send; one address is enough when it covers the amount", async () => {
  node.fund(r1, 9e8);
  const plan = await wallet.planMulti({ picks: [pick(1, r1), pick(null, main)], recipient: DEST, amountSompi: 100_000_000n });
  assert.deepEqual(plan.leaving.map((l) => l.address), [r1]);
  await wallet.sendMulti({ picks: [pick(1, r1), pick(null, main)], recipient: DEST, amountSompi: 100_000_000n });
  assert.equal(await wallet.multiSendBalance([pick(1, r1)]), 0n, "held though the node still lists it");
  node.mine();
  assert.ok(await wallet.multiSendBalance([pick(1, r1)]) > 0n);
});

await check("a quantum address goes first, whole; its change goes to a fresh quantum slot that takes its place", async () => {
  await wallet.generateSpendingAddress(); // quantum #0 listed
  await wallet.setPrimarySpending(Q);
  node.fund(q0, 4e8);
  const picks = [pick(Q, q0), pick(null, main)];
  const plan = await wallet.planMulti({ picks, recipient: DEST, amountSompi: 200_000_000n });
  assert.deepEqual(plan.leaving.map((l) => l.address), [q0]);
  assert.equal(plan.changeGoesToFresh, true);
  await wallet.sendMulti({ picks, recipient: DEST, amountSompi: 200_000_000n, expectedFeeSompi: plan.feeSompi, expectedFrom: new Set([q0]) });
  node.mine();
  const state = await wallet.spendingState("acc");
  assert.ok(isQuantumIndex(state.activeIndex) && state.activeIndex !== Q, "the primary moved to the fresh slot");
  const fresh = await spending(state.activeIndex);
  assert.equal(node.balance(fresh), 400_000_000n - 200_000_000n - plan.feeSompi);
  assert.equal(node.balance(q0), 0n);
  assert.ok(state.qSpent.includes(q0.toLowerCase()), "its key is on chain");
});

await check("Max is everything, one output; the total adds up", async () => {
  const picks = [pick(1, r1), pick(null, main)];
  const before = await wallet.multiSendBalance(picks);
  const had = node.balance(DEST);
  const plan = await wallet.planMulti({ picks, recipient: DEST, amountSompi: null });
  assert.equal(plan.amount + plan.feeSompi, before);
  await wallet.sendMulti({ picks, recipient: DEST, amountSompi: plan.amount, expectedFeeSompi: plan.feeSompi });
  assert.equal(node.log.at(-1).outputs.length, 1);
  node.mine();
  assert.equal(node.balance(DEST) - had, plan.amount);
  assert.equal(node.balance(r1) + node.balance(main), 0n);
});

await check("refused, nothing sent: a higher fee than the Review, other payers, more than they hold, a quantum one paying itself", async () => {
  node.fund(r0, 3e8); node.fund(main, 3e8);
  const picks = [pick(0, r0), pick(null, main)];
  const sent = node.log.length;
  await assert.rejects(wallet.sendMulti({ picks, recipient: DEST, amountSompi: 100_000_000n, extraFeeSompi: 50_000n, expectedFeeSompi: 1n }), (e) => /fee/i.test(e.message) && e.feeSompi > 50_000n);
  await assert.rejects(wallet.sendMulti({ picks, recipient: DEST, amountSompi: 100_000_000n, expectedFrom: new Set([main]) }), (e) => e.code === wallet.MULTI_CHANGED);
  await assert.rejects(wallet.sendMulti({ picks, recipient: DEST, amountSompi: 900_000_000n }), /more than the addresses you picked hold/);
  node.fund(q1, 2e8);
  await assert.rejects(wallet.sendMulti({ picks: [pick(Q + 1, q1), pick(0, r0)], recipient: q1, amountSompi: 100_000_000n }), /can't pay itself/);
  await assert.rejects(wallet.sendMulti({ picks: [{ ...pick(0, r1) }, pick(null, main)], recipient: DEST, amountSompi: 100_000_000n }), "a key that isn't the address shown");
  assert.equal(node.log.length, sent);
});

await check("a slow send's fee raised through the wallet: replaced in the mempool, paid once; a Multi Send's too", async () => {
  const { createSlowSends } = await import("../src/slow-sends.js");
  const slow = createSlowSends({
    engine: { address: main, kaspa: async () => kaspa, snapshot: wallet.slowSendSnapshot, look: wallet.slowSendLook, coinsThere: wallet.slowSendCoinsThere, raise: wallet.raiseSlowSend, feeEstimate: wallet.feeEstimate, hold: wallet.holdSlowSendCoins },
    storage: localStorage, wait: async () => { await new Promise((r) => setImmediate(r)); }, now: (() => { let t = Date.now(); return () => (t += 400); })(),
  });
  const had = node.balance(DEST);
  const picks = [pick(0, r0), pick(null, main)];
  const { txids: [id] } = await wallet.sendMulti({ picks, recipient: DEST, amountSompi: 400_000_000n });
  const item = slow.watch({ txid: id, owner: main, recipient: DEST, sources: { [r0]: 0, [main]: null } });
  assert.ok(item, "watched");
  assert.equal(await slow.landing(id), "waiting");
  const quote = await slow.quote(item);
  assert.equal(quote.suggested >= quote.least && quote.suggested <= quote.most, true);
  const raised = await slow.raise(id, quote.suggested);
  assert.equal(node.log.at(-1).kind, "replace");
  assert.equal(node.log.at(-1).fee, quote.suggested);
  assert.equal(node.pool.size, 1);
  node.mine();
  assert.deepEqual(await slow.landing(raised), { landed: raised });
  assert.equal(node.balance(DEST) - had, 400_000_000n, "paid once, the whole amount");
  slow.reset();
});

await check("a waiting payment's change isn't spent, and a plain send from the same coins is refused in plain words' error", async () => {
  node.fund(r1, 5e8);
  await wallet.send({ source: { kind: "spending", index: 1 }, destination: DEST, amountKas: "1", askPassword: false });
  await assert.rejects(wallet.send({ source: { kind: "spending", index: 1 }, destination: DEST, amountKas: "1", askPassword: false }));
  node.mine();
});

// --- the review of 2026-12-22 ----------------------------------------------------------------------
await check("Max with a last coin worth less than it costs to spend: what the Review said goes out (review 3)", async () => {
  node.mine();
  const [a, b] = [await spending(20), await spending(21)];
  node.fund(a, 3e8); node.fund(b, 50_000);
  const picks = [pick(20, a), pick(21, b)];
  const plan = await wallet.planMulti({ picks, recipient: DEST, amountSompi: null });
  assert.equal(plan.leaving.length, 2);
  const expected = { expectedFeeSompi: plan.feeSompi, expectedFrom: new Set(plan.leaving.map((l) => l.address)) };
  await assert.rejects(wallet.sendMulti({ picks, recipient: DEST, amountSompi: plan.amount - 1n, max: true, ...expected }), (e) => e.code === wallet.MULTI_CHANGED);
  const result = await wallet.sendMulti({ picks, recipient: DEST, amountSompi: plan.amount, max: true, ...expected });
  assert.equal(result.amountSompi, plan.amount);
  assert.equal(node.balance(a) > 0n && node.log.at(-1).spends.length, 2);
  node.mine();
});

await check("a dropped payment's coins: free in every window's list, and the resend spends the same ones (review 1)", async () => {
  const a = await spending(22);
  node.fund(a, 2e8); node.fund(a, 9e8);
  const source = { kind: "spending", index: 22 };
  await wallet.send({ source, destination: DEST, amountKas: "1", askPassword: false });
  const first = node.log.at(-1);
  await wallet.holdSlowSendCoins({ coins: first.spends.map((key) => ({ txId: key.split(":")[0], index: Number(key.split(":")[1]), address: a })) });
  node.drop();
  await wallet.releaseSlowSendCoins(first.spends);
  await wallet.rememberUnknownCoins(first.spends);
  await wallet.send({ source, destination: DEST, amountKas: "1", askPassword: false });
  assert.ok(node.log.at(-1).spends.some((key) => first.spends.includes(key)), "they conflict, so both can't land");
  node.mine();
});

await check("Fresh Address isn't given again once it's off the waiting list or was paid (review 5)", async () => {
  const one = await wallet.freshSelfSendAddress();
  await wallet.hideAllSpending();
  const two = await wallet.freshSelfSendAddress();
  assert.notEqual(two.address, one.address, "Hide All: Kaspa on it wouldn't show");
  node.fund(two.address, 1e8);
  assert.notEqual((await wallet.freshSelfSendAddress()).address, two.address, "a send that landed after all");
});

await check("Fresh Address for a send to yourself: quantum-protected, given again until a send uses it", async () => {
  const first = await wallet.freshSelfSendAddress();
  assert.match(first.address, /^kaspa:p/);
  assert.equal((await wallet.freshSelfSendAddress()).address, first.address);
  await wallet.noteSelfSendUsed(DEST);
  assert.equal((await wallet.freshSelfSendAddress()).address, first.address);
  await wallet.noteSelfSendUsed(first.address);
  assert.notEqual((await wallet.freshSelfSendAddress()).address, first.address);
});
assert.ok(total() > 0n);

await check("a faster fee that needs another coin costs more than the speed's own multiple; the fee its plan shows goes out (K-Desktop adfc843)", async () => {
  // the first address covers the amount and the least fee, not the faster one: the Chatting Address's coin comes in too
  const payer = await spending(7);
  node.fund(payer, 3e8); node.fund(main, 3e8);
  const picks = [pick(7, payer), pick(null, main)];
  const ask = { picks, recipient: DEST, amountSompi: 250_000_000n };
  const least = await wallet.planMulti(ask);
  const extraFeeSompi = 50_000_000n;
  const plan = await wallet.planMulti({ ...ask, extraFeeSompi });
  assert.equal(least.leaving.length, 1);
  assert.equal(plan.leaving.length, 2);
  assert.ok(plan.feeSompi > least.feeSompi + extraFeeSompi, "more than the fee picked");
  const had = node.balance(DEST);
  await wallet.sendMulti({ ...ask, extraFeeSompi, expectedFeeSompi: plan.feeSompi, expectedFrom: new Set(plan.leaving.map((l) => l.address)) });
  node.mine();
  assert.equal(node.balance(DEST) - had, 250_000_000n);
});

console.log(`\n${passed} passed`);
if (failures.length) console.error(`${failures.length} failed:\n${failures.join("\n\n")}`);
process.exit(failures.length ? 1 : 0);
