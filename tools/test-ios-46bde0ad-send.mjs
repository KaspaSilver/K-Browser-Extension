// K iOS 5d9bb760 and 46bde0ad's sends (K-Desktop d0adeed, 76e344e): Manage Addresses only grows when you
// add an address; a quantum-safe source spends every coin and compounds to a fresh address; a send whose
// outcome is unknown is led by its own coin next time; the Review shows both addresses in full.
// wallet.js's own send() and compound() run here, with the real engine and SDK against a pretend node.
// Run: node tools/test-ios-46bde0ad-send.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as engine from "../shared/engine/transactions.js";
import * as quantum from "../shared/engine/quantum.js";
import { checkedUtxoAnswer } from "../shared/engine/amounts.js";
import * as coins from "../src/send-coins.js";
import * as replace from "../src/spending-replace.js";
import * as waiting from "../src/receive-waiting.js";
import { sourceChangedError } from "../src/send-guards.js";
import { hex } from "../shared/engine/kachat-names/codec.js";

const { QUANTUM_INDEX_BASE, isQuantumIndex } = quantum;
const Q = (n) => QUANTUM_INDEX_BASE + n;
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const wallet = read("src/wallet.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  engine.clearJustSpentOutpoints();
  engine.clearUnknownOutcomeCoins();
  engine.setReservedOutpoints([]);
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args);
globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });

const kaspa = await import("../shared/kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(new URL("../shared/kaspa/kaspa_bg.wasm", import.meta.url)) });
kaspa.PendingTransaction.prototype.submit = function submit(rpc) { return rpc.submitTransaction({ transaction: this.transaction, allowOrphan: false }); };

// --- an account: a key per spending index, regular and quantum -----------------------------------------
const txid = (n) => n.toString(16).padStart(64, "0");
const keyAt = (index) => (1_000n + BigInt(index)).toString(16).padStart(64, "0");
function derive(index) {
  const key = new kaspa.PrivateKey(keyAt(index));
  if (!isQuantumIndex(index)) return { address: key.toAddress("mainnet").toString(), privateKeyHex: keyAt(index), redeemScript: null, quantum: false };
  const redeem = quantum.quantumRedeemScript(String(key.toPublicKey().toXOnlyPublicKey().toString()));
  return { address: quantum.quantumAddressForRedeem(redeem), privateKeyHex: keyAt(index), redeemScript: redeem, quantum: true };
}
const DEST = new kaspa.PrivateKey("c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9").toAddress("mainnet").toString();
let nextCoin = 1;
function coinAt(index, sompi) {
  const { address, redeemScript } = derive(index);
  const scriptPublicKey = redeemScript ? { version: 0, script: hex(quantum.quantumScriptPublicKey(redeemScript)) } : kaspa.payToAddressScript(address);
  return { address, outpoint: { transactionId: txid(nextCoin++), index: 0 }, amount: BigInt(sompi), scriptPublicKey, blockDaaScore: 10n, isCoinbase: false };
}
const keyOf = (c) => `${c.outpoint.transactionId}:${c.outpoint.index}`;

const between = (from, to) => {
  const a = wallet.indexOf(from);
  const b = wallet.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `${from} ... ${to}`);
  return wallet.slice(a, b);
};
const CODE = [
  between("function spendingStateKey(accountId)", "/** Addresses already derived for an account"),
  between("const SPENT_COINS_KEY = ", "/** Holds a send's inputs."),
  between("async function maxPickAt(", "/** Spendable coins at an address, sorted largest first"),
  between("async function changeModeFor(", "/** Fee for spending `inputCount` coins"),
  between("async function spendFrom(", "/** The source's private key as hex"),
  between("export async function tidyEmptyUsedOnce(", "export async function setSpendingHidden("),
].join("\n").replace(/export (async )?function/g, "$1function").replace(/export (const|let)/g, "$1").replace(/^export \{.*$/gm, "");

/** The wallet on an in-memory store and a pretend node holding `list`. */
function box({ state = {}, list = [], answer = null, keeps = async () => false, used = new Set() } = {}) {
  const store = new Map([["ids", ["a"]], ["kachat.spending.a", { activeIndex: 0, maxIndex: 3, qMaxIndex: -1, ...state }]]);
  const node = {
    coins: [...list], submitted: [], accepted: new Set(),
    getUtxosByAddresses: async ([address]) => ({ entries: node.coins.filter((c) => c.address === address) }),
    submitTransaction: async ({ transaction }) => {
      node.submitted.push(transaction);
      const answered = answer ? answer(transaction) : { transactionId: String(transaction.id) };
      node.accepted.add(String(transaction.id));
      return answered;
    },
    getMempoolEntry: async ({ transactionId }) => (node.accepted.has(transactionId) ? { mempoolEntry: {} } : null),
  };
  const deps = {
    ...engine, ...quantum, ...coins, ...replace, ...waiting, checkedUtxoAnswer, sourceChangedError,
    getLocal: async (key) => (store.has(key) ? structuredClone(store.get(key)) : undefined),
    setLocal: async (key, value) => { store.set(key, structuredClone(value)); },
    getSession: async (key) => structuredClone(store.get(`s:${key}`)), setSession: async (key, value) => { store.set(`s:${key}`, structuredClone(value)); },
    netKey: (key) => key, ACCOUNT_IDS_KEY: "ids", KAS_UNIT: "KAS", IS_TESTNET: false, logInfo() {}, logWarn() {},
    cachedAddresses: async () => store.get("kachat.addresses.a") || null,
    cacheSpendingAddress: async (id, index, address) => { store.set("kachat.addresses.a", { spending: { ...store.get("kachat.addresses.a")?.spending, [index]: address } }); },
    spendingAddressRange: async (index) => ({ [index]: derive(index).address }),
    addressUsed: async (address) => used.has(address), balancesFor: async (addresses) => Object.fromEntries(addresses.map((a) => [a, 0n])),
    activeAccountSecrets: async () => ({ id: "a" }), accountSecretsById: async () => ({ id: "a" }),
    sourceWallet: async (source) => ({ accountId: "a", ...derive(source.index) }),
    kaspa: async () => kaspa, connection: async () => node, withRpc: async (fn) => fn(node),
    liveHolds: coins.liveHolds, markAddressUsed: async () => {}, formatKas: String, kasToSompi: (t) => BigInt(Math.round(Number(t) * 1e8)),
    confirmSpend: async () => {}, sompiText: String, SEND_ABORTED: "x", spendableEntries: async (address) => node.coins.filter((c) => c.address === address),
    holdCoins: async () => {}, heldCoinCount: () => 0,
  };
  // what CODE itself defines isn't handed in
  const own = new Set([...CODE.matchAll(/(?:function|const|let) ([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  const names = Object.keys(deps).filter((name) => !own.has(name) && name !== "default");
  // eslint-disable-next-line no-new-func
  const api = new Function(...names, `${CODE}\nreturn { send, compound, spendingState, setKeepsReplacedShown, tidyEmptyUsedOnce, claimFreshQuantumSlot, maxPickAt };`)(...names.map((n) => deps[n]));
  api.setKeepsReplacedShown(keeps);
  return { ...api, node, store };
}
const from = (index) => ({ source: { kind: "spending", index }, destination: DEST, askPassword: false });
const paidTo = (tx, address) => [...tx.outputs].some((o) => kaspa.addressFromScriptPublicKey(o.scriptPublicKey, "mainnet").toString() === address);

// --- where the change goes -------------------------------------------------------------------------------

await check("the primary keeps its change while it holds other coins: no new address", async () => {
  const b = box({ list: [coinAt(0, 2e8), coinAt(0, 80e8), coinAt(0, 90e8)], state: { labels: { 0: "Savings" } } });
  await b.send({ ...from(0), amountKas: "1" });
  assert.ok(paidTo(b.node.submitted[0], derive(0).address));
  const state = await b.spendingState("a");
  assert.equal(state.qMaxIndex, -1);
  assert.equal(state.activeIndex, 0);
});

await check("emptied, it's replaced: the change slot takes its name and the primary; it hides, waiting", async () => {
  const b = box({ list: [coinAt(0, 5e8)], state: { labels: { 0: "Savings" } } });
  await b.send({ ...from(0), amountKas: "1" });
  assert.ok(paidTo(b.node.submitted[0], derive(Q(0)).address));
  const state = await b.spendingState("a");
  assert.equal(state.activeIndex, Q(0));
  assert.equal(state.labels[Q(0)], "Savings");
  assert.deepEqual(state.hidden, [0]);
  assert.deepEqual(state.receiveWaiting, [0]);
});

await check("an emptied address holding a .kachat name or kUSDT stays on the list, name and all", async () => {
  const b = box({ list: [coinAt(0, 5e8)], state: { labels: { 0: "Savings" } }, keeps: async ({ index }) => index === 0 });
  await b.send({ ...from(0), amountKas: "1" });
  const state = await b.spendingState("a");
  assert.equal(state.activeIndex, Q(0));
  assert.deepEqual(state.hidden, []);
  assert.equal(state.labels[0], "Savings");
  // with no check registered, or one that fails, it stays too
  const c = box({ list: [coinAt(0, 5e8)], keeps: async () => { throw new Error("offline"); } });
  await c.send({ ...from(0), amountKas: "1" });
  assert.deepEqual((await c.spendingState("a")).hidden, []);
});

await check("Kaspa that landed there meanwhile keeps the emptied address shown", async () => {
  const b = box({ list: [coinAt(0, 5e8)], answer: (tx) => { b.node.coins.push(coinAt(0, 1e8)); return { transactionId: String(tx.id) }; } });
  await b.send({ ...from(0), amountKas: "1" });
  assert.deepEqual((await b.spendingState("a")).hidden, []);
});

await check("a regular address that isn't the primary always keeps its change", async () => {
  const b = box({ list: [coinAt(2, 5e8)] });
  await b.send({ ...from(2), amountKas: "1" });
  assert.ok(paidTo(b.node.submitted[0], derive(2).address));
  assert.equal((await b.spendingState("a")).qMaxIndex, -1);
});

await check("a quantum-safe source spends every coin, picked or not, and is replaced by its change's address", async () => {
  const list = [coinAt(Q(0), 3e8), coinAt(Q(0), 4e8), coinAt(Q(0), 5e8)];
  const b = box({ list, state: { qMaxIndex: 0, activeIndex: Q(0) } });
  await b.send({ ...from(Q(0)), amountKas: "1", selectedOutpoints: [keyOf(list[0])] });
  assert.equal([...b.node.submitted[0].inputs].length, 3);
  assert.ok(paidTo(b.node.submitted[0], derive(Q(1)).address));
  assert.ok(!paidTo(b.node.submitted[0], derive(Q(0)).address), "nothing back onto the key it put on chain");
  const state = await b.spendingState("a");
  assert.equal(state.activeIndex, Q(1));
  assert.ok(state.hidden.includes(Q(0)) && !state.hidden.includes(Q(1)));
  assert.ok(state.qSpent.includes(derive(Q(0)).address.toLowerCase()));
});

await check("the fee the Review shows is the fee paid: kept, emptied and quantum-safe", async () => {
  for (const [index, list, quantumChange] of [[0, [coinAt(0, 2e8), coinAt(0, 80e8), coinAt(0, 90e8)], "ifEmptied"], [0, [coinAt(0, 5e8)], "ifEmptied"], [Q(0), [coinAt(Q(0), 3e8), coinAt(Q(0), 4e8)], false]]) {
    engine.clearJustSpentOutpoints();
    const b = box({ list, state: { qMaxIndex: 0, activeIndex: index } });
    const detail = await engine.estimateOnchainFeeDetail({ kaspa, rpc: b.node, sourceAddress: derive(index).address, destinationAddress: DEST, amountKas: "1", quantumChange });
    await b.send({ ...from(index), amountKas: "1", expectedFeeSompi: detail.feeSompi });
    const spent = list.filter((c) => [...b.node.submitted[0].inputs].some((i) => i.previousOutpoint.transactionId === c.outpoint.transactionId)).reduce((sum, c) => sum + c.amount, 0n);
    const out = [...b.node.submitted[0].outputs].reduce((sum, o) => sum + BigInt(o.value), 0n);
    assert.equal(spent - out, BigInt(detail.feeSompi));
  }
});

await check("a quantum-safe send refused over its fee sends nothing and gives its slot back", async () => {
  const b = box({ list: [coinAt(Q(0), 3e8)], state: { qMaxIndex: 0, activeIndex: Q(0) } });
  const error = await b.send({ ...from(Q(0)), amountKas: "1", expectedFeeSompi: 1n }).catch((e) => e);
  assert.equal(error.code, coins.SEND_FEE_CHANGED);
  assert.ok(error.feeSompi > 1n);
  assert.equal(b.node.submitted.length, 0);
  const state = await b.spendingState("a");
  assert.equal(state.qMaxIndex, 0);
  assert.deepEqual([state.hidden, state.receiveWaiting], [[], []]);
});

// a node's verdict means nothing went out: the slot goes back to fresh (audit 2026-12-05 D6)
await check("after a node refused it, the slot it claimed goes back to fresh; nothing is replaced", async () => {
  const b = box({ list: [coinAt(0, 5e8)], answer: () => { throw new Error("transaction rejected: fee is below the minimum"); } });
  await assert.rejects(b.send({ ...from(0), amountKas: "1" }), /below the minimum/);
  const state = await b.spendingState("a");
  assert.equal(state.activeIndex, 0);
  assert.deepEqual([state.qMaxIndex, state.hidden, state.receiveWaiting], [-1, [], []]);
});

await check("\"Not confirmed\": the slot waits hidden, the primary stays, and the next pick leads with that coin", async () => {
  const first = coinAt(0, 5e8);
  const b = box({ list: [first], answer: () => { throw new Error("RPC request timed out"); } });
  const error = await b.send({ ...from(0), amountKas: "1" }).catch((e) => e);
  assert.equal(error.code, engine.SEND_OUTCOME_UNKNOWN);
  const state = await b.spendingState("a");
  assert.equal(state.activeIndex, 0);
  assert.deepEqual([state.hidden, state.receiveWaiting], [[Q(0)], [Q(0)]]);
  // the popup closed and reopened: the engine's memory is gone, the session's isn't
  const kept = b.store.get("s:kachat.unknownCoins");
  assert.deepEqual(Object.keys(kept), [keyOf(first)]);
  engine.clearUnknownOutcomeCoins();
  const again = box({ list: [first, coinAt(0, 1e8), coinAt(0, 2e8)] });
  again.store.set("s:kachat.unknownCoins", kept);
  await again.send({ ...from(0), amountKas: "0.5" });
  assert.ok([...again.node.submitted[0].inputs].some((i) => i.previousOutpoint.transactionId === first.outpoint.transactionId), "it conflicts with the first: at most one lands");
});

await check("a Max past 80 coins keeps an unknown send's coin among them", () => {
  const list = Array.from({ length: 90 }, (_, i) => ({ key: `${txid(5000 + i)}:0`, amount: BigInt(1000 + i) }));
  assert.ok(!coins.maxCoinKeys(list).includes(list[0].key));
  const led = coins.maxCoinKeys(list, null, list[0].key.toUpperCase());
  assert.ok(led.includes(list[0].key));
  assert.equal(led.length, 80);
});

// --- Compound ------------------------------------------------------------------------------------------------

await check("Compound works with the coins the screen pinned, and with none (it threw \"chunked is not defined\")", async () => {
  const list = [coinAt(0, 1e8), coinAt(0, 2e8), coinAt(0, 3e8)];
  const b = box({ list });
  await b.compound({ kind: "spending", index: 0 }, "0.01", {});
  assert.equal([...b.node.submitted[0].inputs].length, 3);
  assert.ok(paidTo(b.node.submitted[0], derive(0).address));
  engine.clearJustSpentOutpoints();
  const c = box({ list });
  await c.compound({ kind: "spending", index: 0 }, "0.01", { outpoints: [keyOf(list[0]), keyOf(list[2])] });
  assert.equal([...c.node.submitted[0].inputs].length, 2);
  assert.deepEqual((await c.spendingState("a")).hidden, []);
});

await check("a quantum-safe address's Compound moves every coin to a fresh one, which takes its place", async () => {
  const list = [coinAt(Q(0), 1e8), coinAt(Q(0), 2e8)];
  const b = box({ list, state: { qMaxIndex: 0, activeIndex: Q(0), labels: { [Q(0)]: "Vault" } } });
  await b.compound({ kind: "spending", index: Q(0) }, "0.01", { outpoints: [keyOf(list[0])] });
  assert.equal([...b.node.submitted[0].inputs].length, 2);
  assert.ok(paidTo(b.node.submitted[0], derive(Q(1)).address));
  const state = await b.spendingState("a");
  assert.equal(state.activeIndex, Q(1));
  assert.equal(state.labels[Q(1)], "Vault");
  assert.ok(state.hidden.includes(Q(0)));
});

// --- slots K takes by itself ----------------------------------------------------------------------------------

await check("a claimed slot, and ones skipped as used elsewhere, wait hidden; Generate's is shown", async () => {
  const b = box({ used: new Set([derive(Q(0)).address, derive(Q(1)).address]) });
  assert.equal((await b.claimFreshQuantumSlot({ id: "a" })).index, Q(2));
  let state = await b.spendingState("a");
  assert.deepEqual([state.hidden, state.receiveWaiting], [[Q(0), Q(1), Q(2)], [Q(0), Q(1), Q(2)]]);
  assert.equal((await b.claimFreshQuantumSlot({ id: "a" }, { shown: true })).index, Q(3));
  state = await b.spendingState("a");
  assert.ok(!state.hidden.includes(Q(3)) && !state.receiveWaiting.includes(Q(3)));
});

await check("the one-time tidy hides only empty used addresses, once, and waits for anything unknown", async () => {
  const b = box();
  const rows = [
    { index: 0, used: true, balanceSompi: 0n }, // the primary
    { index: 1, used: true, balanceSompi: 0n },
    { index: 2, used: false, balanceSompi: 0n },
    { index: 3, used: true, balanceSompi: 0n }, // holds a name
  ];
  assert.equal(await b.tidyEmptyUsedOnce("a", [...rows.slice(0, 3), { ...rows[3], used: null }], new Set([3])), false);
  assert.equal((await b.spendingState("a")).tidied, false);
  assert.equal(await b.tidyEmptyUsedOnce("a", [{ ...rows[1], balanceSompi: null }], new Set()), false);
  assert.equal(await b.tidyEmptyUsedOnce("a", rows, new Set([3])), true);
  assert.deepEqual((await b.spendingState("a")).hidden, [1]);
  assert.equal(await b.tidyEmptyUsedOnce("a", rows.map((r) => ({ ...r, used: true })), new Set()), false, "once");
});

await check("the tidy runs only on live balances, with every name lookup answered and kUSDT read", () => {
  const manage = read("src/manage.js");
  assert.match(manage, /if \(!list\?\.live \|\| state\.error \|\| list\.state\?\.tidied\) return;/);
  assert.match(manage, /if \(kusdtAccount\(\) !== state\.chatting\?\.address \|\| !kusdt\(\)\.lastRefreshed\) return;/);
  assert.match(manage, /if \(!names\.complete\) return;/);
});

// --- the Review -------------------------------------------------------------------------------------------------

await check("every Review shows To and From with the whole address, and Send says what a quantum address does", () => {
  const party = read("src/review-party.js");
  assert.match(party, /<span class="ss-review-party-address mono">\$\{esc\(address\)\}<\/span>/);
  assert.match(read("src/send-steps.css"), /\.ss-review-party-address \{[^}]*word-break: break-all/);
  const send = read("src/send.js");
  assert.match(send, /reviewPartyHtml\(\{ label: "To", name: recipientName\(\), address: state\.recipient\?\.address \|\| "" \}\)/);
  assert.match(send, /reviewPartyHtml\(\{ label: "From", fallbackName: sourceTitle\(\), address: opts\.fromAddress \}\)/);
  assert.match(send, /showsCoinControl: !isQuantumSource\(\)/);
  assert.match(read("src/cold-send.js"), /if \(compound\) unsigned\.movesMoneyOut = false;/);
  for (const file of ["src/send.js", "src/cold-send.js"]) assert.doesNotMatch(read(file), /reviewAddressHtml/);
});

globalThis.setTimeout = realSetTimeout;
console.log(`\n${passed} passed`);
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n\n")}`); process.exit(1); }
process.exit(0);
