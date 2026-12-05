// The send audit of 2026-12-05: a normal send whose socket drops under the Kaspa module's own submit
// ends "Not confirmed", never Failed with Try Again (D1); a key press stops a Max still being worked
// out (D2); Max and Compound are priced for the one output they have (D4); a claimed change slot goes
// back to fresh after a node's refusal or a failure before anything was sent (D6); one send's builds
// add up, so a discarded rebuild never leaves the coins really spent unheld (D7); the wallet's coin
// list leaves out covenant-bound coins, as the engine's listings do (D8).
// The engine parts run the real engine (shared/engine/transactions.js) and the real Kaspa SDK offline,
// against a pretend node. wallet.js's send() runs here as tools/test-ios-46bde0ad-send.mjs runs it.
// Run: node tools/test-audit-2026-12-05-send.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as engine from "../shared/engine/transactions.js";
import { isRpcConnectionError } from "../shared/engine/rpc.js";
import * as quantum from "../shared/engine/quantum.js";
import { checkedUtxoAnswer } from "../shared/engine/amounts.js";
import { calculateMass, calculateFee, MIN_RELAY_FEE_PER_GRAM } from "../shared/ui/kspt.js";
import * as coins from "../src/send-coins.js";
import * as replace from "../src/spending-replace.js";
import * as waiting from "../src/receive-waiting.js";
import { sourceChangedError } from "../src/send-guards.js";

const { SEND_OUTCOME_UNKNOWN, SEND_OUTCOME_UNKNOWN_MESSAGE } = engine;
const {
  isSocketFailure, asConnectionLoss, unknownAfterLostSocket, rejectionAwareRpc, watchedSend, recordBuiltInputs,
  sendSpentNothing, isNodeRejection,
} = coins;
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const walletText = read("src/wallet.js");
const sendText = read("src/send.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  engine.clearJustSpentOutpoints();
  engine.clearUnknownOutcomeCoins();
  engine.setReservedOutpoints([]);
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
// The engine's waits at no delay; the REST lookup finds nothing.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, _ms, ...args) => realSetTimeout(fn, 0, ...args);
globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });

const socketDropped = () => new Error("WebSocket disconnected");
const channelError = () => new Error("RPC: channel receive error");
const rejected = () => new Error("transaction rejected: fee is below the minimum");
const timedOut = () => new Error("RPC request timed out");
// a socket wording the engine's own patterns still miss (since K-Desktop abafd48 it reads
// "disconnect" and "channel … error" as a lost answer itself): the extension's fallback still matters
const peerClosed = () => new Error("RPC client is closed by the peer");

// --- D1: which errors are a dropped socket ----------------------------------------------------------------

await check("D1: a dropped socket the engine's patterns miss is a socket failure; a node's answer or a known connection error isn't", () => {
  // the engine reads these as a lost answer itself now (K-Desktop abafd48): nothing for the fallback to do
  for (const error of [socketDropped(), channelError()]) {
    assert.equal(isRpcConnectionError(error), true, error.message);
    assert.equal(isSocketFailure(error), false, error.message);
  }
  for (const error of [peerClosed(), "RPC client is closed by the peer"]) {
    assert.equal(isSocketFailure(error), true, String(error?.message || error));
  }
  for (const error of [rejected(), timedOut(), new Error("WebSocket is not connected"), new Error("Connection lost: RPC client is closed by the peer"),
    new Error("RPC Server (remote error) -> Rejected transaction ab: websocket peer said no"), new Error("Insufficient funds")]) {
    assert.equal(isSocketFailure(error), false, error.message);
  }
  // the proxied submit's rewording is unchanged
  assert.match(asConnectionLoss(peerClosed()).message, /^Connection lost: RPC client is closed by the peer$/);
  assert.equal(asConnectionLoss(rejected()).message, rejected().message);
});

await check("D1: the unknown outcome keeps what the engine said about the send", () => {
  const original = Object.assign(socketDropped(), { submittedTxids: ["e".repeat(64)], changeLanded: true, sourceEmptied: false, changeAddress: "kaspa:x" });
  const unknown = unknownAfterLostSocket(original, "f".repeat(64));
  assert.equal(unknown.code, SEND_OUTCOME_UNKNOWN);
  assert.equal(unknown.message, SEND_OUTCOME_UNKNOWN_MESSAGE);
  assert.equal(unknown.txid, "f".repeat(64));
  assert.deepEqual(unknown.submittedTxids, ["e".repeat(64)]);
  assert.deepEqual([unknown.changeLanded, unknown.sourceEmptied, unknown.changeAddress], [true, false, "kaspa:x"]);
  assert.equal(unknown.cause, original);
  assert.equal(unknownAfterLostSocket("WebSocket disconnected").txid, "");
});

await check("D1: the broadcast wrapper tells a socket lost under the engine's submit from a verdict", async () => {
  const label = { label: "Transaction broadcast" };
  // the dropped socket, then nothing else: the outcome is lost
  let guard = rejectionAwareRpc(async (fn) => fn({}));
  await guard.withRpc(async () => { throw peerClosed(); }, label).catch(() => {});
  assert.equal(guard.lostSocketUnder(peerClosed()), true);
  // an orphan answer after it (the engine's resubmit) still says nothing about the first submit
  await guard.withRpc(async () => { throw new Error("transaction is an orphan where orphan is disallowed"); }, label).catch(() => {});
  assert.equal(guard.lostSocketUnder(new Error("transaction is an orphan where orphan is disallowed")), true);
  // a node's verdict after it decides the transaction: a plain failure
  await guard.withRpc(async () => { throw rejected(); }, label).catch(() => {});
  assert.equal(guard.lostSocketUnder(rejected()), false);
  // an unknown outcome is one already
  guard = rejectionAwareRpc(async (fn) => fn({}));
  await guard.withRpc(async () => { throw peerClosed(); }, label).catch(() => {});
  assert.equal(guard.lostSocketUnder(Object.assign(new Error("x"), { code: SEND_OUTCOME_UNKNOWN })), false);
  // a broadcast a node took starts the next afresh (a chain's next transaction)
  await guard.withRpc(async () => "ok", label);
  assert.equal(guard.lostSocketUnder(peerClosed()), false);
  // a socket that dropped on a lookup or a UTXO fetch (no broadcast) is nothing of the kind
  guard = rejectionAwareRpc(async (fn) => fn({}));
  await guard.withRpc(async () => { throw peerClosed(); }, { label: "Send UTXO fetch" }).catch(() => {});
  assert.equal(guard.lostSocketUnder(peerClosed()), false);
  assert.equal(guard.broadcastTried(), false);
});

// --- D1 with the real engine and SDK -------------------------------------------------------------------

const kaspa = await import("../shared/kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(new URL("../shared/kaspa/kaspa_bg.wasm", import.meta.url)) });
// The SDK's own submit takes the node's client straight from what it's handed (WASM reads the
// RpcClient's pointer), never its submitTransaction: here the pretend node's `raw`, which the send's
// proxy hands out as the node itself.
kaspa.PendingTransaction.prototype.submit = function submit(rpc) { return rpc.raw.submitTransaction({ transaction: this.transaction, allowOrphan: false }); };

const txid = (n) => n.toString(16).padStart(64, "0");
const KEY = "b7e151628aed2a6abf7158809cf4f3c762e7160f38b4da56a784d9045190cfef";
const SOURCE = new kaspa.PrivateKey(KEY).toAddress("mainnet").toString();
const DEST = new kaspa.PrivateKey("c90fdaa22168c234c4c6628b80dc1cd129024e088a67cc74020bbea63b14e5c9").toAddress("mainnet").toString();
const coin = (n, sompi, address = SOURCE) => ({
  address, outpoint: { transactionId: txid(n), index: 0 }, amount: BigInt(sompi), scriptPublicKey: kaspa.payToAddressScript(address), blockDaaScore: 10n, isCoinbase: false,
});
const keyOf = (c) => `${c.outpoint.transactionId}:${c.outpoint.index}`;
/** A node holding `list`; every submit is answered by `answer(tx)` (default: taken). */
function pretendNode(list, answer = null) {
  const node = {
    coins: [...list], submitted: [], accepted: new Set(),
    getUtxosByAddresses: async () => ({ entries: node.coins }),
    submitTransaction: async ({ transaction }) => {
      node.submitted.push(transaction);
      const answered = answer ? answer(transaction) : { transactionId: String(transaction.id) };
      node.accepted.add(String(transaction.id));
      return answered;
    },
    getMempoolEntry: async ({ transactionId }) => (node.accepted.has(transactionId) ? { mempoolEntry: {} } : null),
  };
  node.raw = node;
  return node;
}
/** src/wallet.js withRpc: a dropped socket isn't one it reconnects for. */
const walletWithRpc = (node) => async (fn) => {
  try { return await fn(node); } catch (error) {
    if (!/not connected|closed|timed out|timeout|network/i.test(String(error?.message || error))) throw error;
    return fn(node);
  }
};

await check("D1: a normal send whose socket drops under the module's own submit is 'Not confirmed', its coins not held", async () => {
  const list = [coin(1, 1e8), coin(2, 2e8), coin(3, 3e8)];
  const node = pretendNode(list, () => { throw socketDropped(); });
  let spent = null;
  let unknown = null;
  const error = await watchedSend({
    kaspa, withRpc: walletWithRpc(node), onSpent: (keys) => { spent = keys; }, onUnknown: (keys) => { unknown = keys; },
    start: (e) => engine.sendKaspa({ ...e, rpc: node, privateKey: KEY, sourceAddress: SOURCE, destinationAddress: DEST, amountKas: "1.5", escalateOrphan: false }),
  }).catch((e) => e);
  assert.equal(node.submitted.length, 1, "it did reach the node");
  assert.equal(error.code, SEND_OUTCOME_UNKNOWN);
  assert.equal(error.message, SEND_OUTCOME_UNKNOWN_MESSAGE);
  assert.equal(error.txid, String(node.submitted[0].id));
  assert.equal(error.broadcastTried, true);
  // the engine's own lost answer now (K-Desktop abafd48), or the extension's fallback: either way "Not confirmed"
  // nothing held (a resend builds on the same coins), and they lead the next pick
  assert.deepEqual(spent, []);
  const inputs = [...node.submitted[0].inputs].map((i) => `${i.previousOutpoint.transactionId}:${i.previousOutpoint.index}`);
  assert.deepEqual([...unknown].sort(), inputs.sort());
  // a socket that never let it out (a UTXO fetch) stays a plain failure, broadcastTried false
  const down = pretendNode(list);
  down.getUtxosByAddresses = async () => { throw channelError(); };
  const before = await watchedSend({
    kaspa, withRpc: walletWithRpc(down),
    start: (e) => engine.sendKaspa({ ...e, rpc: down, privateKey: KEY, sourceAddress: SOURCE, destinationAddress: DEST, amountKas: "1.5" }),
  }).catch((e) => e);
  assert.notEqual(before.code, SEND_OUTCOME_UNKNOWN);
  assert.equal(before.broadcastTried, false);
});

await check("D1: a socket wording the engine still misses, under the module's own submit, is 'Not confirmed' too (the fallback)", async () => {
  const list = [coin(11, 1e8), coin(12, 2e8), coin(13, 3e8)];
  const node = pretendNode(list, () => { throw peerClosed(); });
  let unknown = null;
  const error = await watchedSend({
    kaspa, withRpc: walletWithRpc(node), onUnknown: (keys) => { unknown = keys; },
    start: (e) => engine.sendKaspa({ ...e, rpc: node, privateKey: KEY, sourceAddress: SOURCE, destinationAddress: DEST, amountKas: "1.5", escalateOrphan: false }),
  }).catch((e) => e);
  // wallet.js's withRpc reconnects once on a closed socket, so the same transaction may go twice
  assert.ok(node.submitted.length >= 1, "it did reach the node");
  assert.equal(new Set(node.submitted.map((t) => String(t.id))).size, 1, "only ever the one transaction");
  assert.equal(error.code, SEND_OUTCOME_UNKNOWN);
  assert.match(String(error.cause?.message), /RPC client is closed by the peer/, "the extension's fallback made it");
  assert.ok(unknown?.length, "its coins lead the next pick");
});

await check("D1: a node's verdict stays a plain failure, and a send the node took is sent", async () => {
  const refusing = pretendNode([coin(4, 3e8)], () => { throw rejected(); });
  const error = await watchedSend({
    kaspa, withRpc: walletWithRpc(refusing),
    start: (e) => engine.sendKaspa({ ...e, rpc: refusing, privateKey: KEY, sourceAddress: SOURCE, destinationAddress: DEST, amountKas: "1" }),
  }).catch((e) => e);
  assert.notEqual(error.code, SEND_OUTCOME_UNKNOWN);
  assert.match(error.message, /fee is below the minimum/);
  assert.equal(sendSpentNothing(error), true);
  const taking = pretendNode([coin(5, 3e8)]);
  const result = await watchedSend({
    kaspa, withRpc: walletWithRpc(taking),
    start: (e) => engine.sendKaspa({ ...e, rpc: taking, privateKey: KEY, sourceAddress: SOURCE, destinationAddress: DEST, amountKas: "1" }),
  });
  assert.equal(result.txids.length, 1);
});

await check("D1: Max and Compound (the engine's own submitTransaction, through the proxy) still end 'Not confirmed'", async () => {
  const node = pretendNode([coin(6, 1e8), coin(7, 2e8)], () => { throw socketDropped(); });
  for (const destinationAddress of [DEST, SOURCE]) {
    const error = await watchedSend({
      kaspa, withRpc: walletWithRpc(node), orphanPool: false,
      start: (e) => engine.sendMaxKaspa({ ...e, rpc: node, privateKey: KEY, sourceAddress: SOURCE, destinationAddress }),
    }).catch((e) => e);
    assert.equal(error.code, SEND_OUTCOME_UNKNOWN, destinationAddress);
    assert.equal(sendSpentNothing(error), false);
  }
});

// --- D1 and D6 through wallet.js send() and compound() -------------------------------------------------

const { QUANTUM_INDEX_BASE, isQuantumIndex } = quantum;
const Q = (n) => QUANTUM_INDEX_BASE + n;
const keyAt = (index) => (1_000n + BigInt(index)).toString(16).padStart(64, "0");
function derive(index) {
  const key = new kaspa.PrivateKey(keyAt(index));
  if (!isQuantumIndex(index)) return { address: key.toAddress("mainnet").toString(), privateKeyHex: keyAt(index), redeemScript: null, quantum: false };
  const redeem = quantum.quantumRedeemScript(String(key.toPublicKey().toXOnlyPublicKey().toString()));
  return { address: quantum.quantumAddressForRedeem(redeem), privateKeyHex: keyAt(index), redeemScript: redeem, quantum: true };
}
let nextCoin = 1000;
const coinAt = (index, sompi) => coin(nextCoin++, sompi, derive(index).address);
const between = (from, to) => {
  const a = walletText.indexOf(from);
  const b = walletText.indexOf(to, a);
  assert.ok(a >= 0 && b > a, `${from} ... ${to}`);
  return walletText.slice(a, b);
};
const CODE = [
  between("function spendingStateKey(accountId)", "/** Addresses already derived for an account"),
  between("const SPENT_COINS_KEY = ", "/** Holds a send's inputs."),
  between("async function maxPickAt(", "/** Spendable coins at an address, sorted largest first"),
  between("async function changeModeFor(", "/** Fee for spending `inputCount` coins"),
  between("async function spendFrom(", "/** The source's private key as hex"),
].join("\n").replace(/export (async )?function/g, "$1function").replace(/export (const|let)/g, "$1").replace(/^export \{.*$/gm, "");
/** The wallet on an in-memory store and a pretend node holding `list` (tools/test-ios-46bde0ad-send.mjs). */
function box({ state = {}, list = [], answer = null } = {}) {
  const store = new Map([["ids", ["a"]], ["kachat.spending.a", { activeIndex: 0, maxIndex: 3, qMaxIndex: -1, ...state }]]);
  const node = pretendNode(list, answer);
  node.getUtxosByAddresses = async ([address]) => ({ entries: node.coins.filter((c) => c.address === address) });
  const deps = {
    ...engine, ...quantum, ...coins, ...replace, ...waiting, checkedUtxoAnswer, sourceChangedError,
    getLocal: async (key) => (store.has(key) ? structuredClone(store.get(key)) : undefined),
    setLocal: async (key, value) => { store.set(key, structuredClone(value)); },
    getSession: async (key) => structuredClone(store.get(`s:${key}`)), setSession: async (key, value) => { store.set(`s:${key}`, structuredClone(value)); },
    netKey: (key) => key, ACCOUNT_IDS_KEY: "ids", KAS_UNIT: "KAS", IS_TESTNET: false, logInfo() {}, logWarn() {},
    cachedAddresses: async () => store.get("kachat.addresses.a") || null,
    cacheSpendingAddress: async (id, index, address) => { store.set("kachat.addresses.a", { spending: { ...store.get("kachat.addresses.a")?.spending, [index]: address } }); },
    spendingAddressRange: async (index) => ({ [index]: derive(index).address }),
    addressUsed: async () => false, balancesFor: async (addresses) => Object.fromEntries(addresses.map((a) => [a, 0n])),
    activeAccountSecrets: async () => ({ id: "a" }), accountSecretsById: async () => ({ id: "a" }),
    sourceWallet: async (source) => ({ accountId: "a", ...derive(source.index) }),
    kaspa: async () => kaspa, connection: async () => node, withRpc: walletWithRpc(node),
    liveHolds: coins.liveHolds, markAddressUsed: async () => {}, formatKas: String, kasToSompi: (t) => BigInt(Math.round(Number(t) * 1e8)),
    confirmSpend: async () => {}, sompiText: String, SEND_ABORTED: "x", spendableEntries: async (address) => node.coins.filter((c) => c.address === address),
    holdCoins: async () => {}, heldCoinCount: () => 0,
  };
  const own = new Set([...CODE.matchAll(/(?:function|const|let) ([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  const names = Object.keys(deps).filter((name) => !own.has(name) && name !== "default");
  // eslint-disable-next-line no-new-func
  const api = new Function(...names, `${CODE}\nreturn { send, compound, spendingState, setKeepsReplacedShown };`)(...names.map((n) => deps[n]));
  api.setKeepsReplacedShown(async () => false);
  return { ...api, node, store };
}
const from = (index) => ({ source: { kind: "spending", index }, destination: DEST, askPassword: false });

await check("D1: the primary emptied by a send whose socket drops: 'Not confirmed', its change slot stays claimed and watched", async () => {
  const first = coinAt(0, 5e8);
  const b = box({ list: [first], answer: () => { throw socketDropped(); } });
  const error = await b.send({ ...from(0), amountKas: "1" }).catch((e) => e);
  assert.equal(b.node.submitted.length, 1);
  assert.equal(error.code, SEND_OUTCOME_UNKNOWN);
  const state = await b.spendingState("a");
  assert.equal(state.activeIndex, 0);
  assert.deepEqual([state.qMaxIndex, state.hidden, state.receiveWaiting], [0, [Q(0)], [Q(0)]]);
  assert.deepEqual(Object.keys(b.store.get("s:kachat.unknownCoins")), [keyOf(first)]);
});

await check("D6: a node's refusal gives a quantum-safe send's change slot back; 'Not confirmed' doesn't", async () => {
  const refused = box({ list: [coinAt(Q(0), 3e8)], state: { qMaxIndex: 0, activeIndex: Q(0) }, answer: () => { throw rejected(); } });
  await assert.rejects(refused.send({ ...from(Q(0)), amountKas: "1" }), /below the minimum/);
  let state = await refused.spendingState("a");
  assert.equal(state.qMaxIndex, 0, "the claimed slot went back");
  assert.deepEqual([state.hidden, state.receiveWaiting], [[], []]);

  const lost = box({ list: [coinAt(Q(0), 3e8)], state: { qMaxIndex: 0, activeIndex: Q(0) }, answer: () => { throw timedOut(); } });
  const error = await lost.send({ ...from(Q(0)), amountKas: "1" }).catch((e) => e);
  assert.equal(error.code, SEND_OUTCOME_UNKNOWN);
  state = await lost.spendingState("a");
  assert.equal(state.qMaxIndex, 1, "the slot stays claimed: the send may land on it");
});

await check("D6: a quantum Compound the node refused gives its destination slot back", async () => {
  const b = box({ list: [coinAt(Q(0), 3e8), coinAt(Q(0), 4e8)], state: { qMaxIndex: 0, activeIndex: Q(0) }, answer: () => { throw rejected(); } });
  await assert.rejects(b.compound({ kind: "spending", index: Q(0) }), /below the minimum/);
  const state = await b.spendingState("a");
  assert.equal(state.qMaxIndex, 0);
  assert.equal(state.activeIndex, Q(0));
});

await check("D6: which failures spent nothing", () => {
  assert.equal(sendSpentNothing(Object.assign(new Error("x"), { broadcastTried: false })), true);
  // thrown before watchedSend ran: no flag at all
  assert.equal(sendSpentNothing(new Error("storage failed")), true);
  assert.equal(sendSpentNothing(Object.assign(rejected(), { broadcastTried: true })), true);
  // a non-verdict after a broadcast, an unknown outcome, a chain part way, a thrown string: kept
  assert.equal(sendSpentNothing(Object.assign(new Error("Rejected transaction ab: already in the mempool"), { broadcastTried: true })), false);
  assert.equal(sendSpentNothing(Object.assign(new Error("x"), { code: SEND_OUTCOME_UNKNOWN, broadcastTried: true })), false);
  assert.equal(sendSpentNothing(Object.assign(rejected(), { broadcastTried: true, submittedTxids: ["a".repeat(64)] })), false);
  assert.equal(sendSpentNothing("WebSocket disconnected"), false);
  assert.equal(sendSpentNothing(null), false);
  assert.match(walletText, /if \(!fresh \|\| !sendSpentNothing\(error\)\) return;/);
  assert.equal(isNodeRejection(rejected()), true);
});

// --- D7: one send's builds add up ---------------------------------------------------------------------

const pending = (id, ...inputs) => ({ id, transaction: { inputs: inputs.map(([t, i]) => ({ previousOutpoint: { transactionId: t, index: i } })) } });
function fakeKaspa(results) {
  let call = 0;
  return {
    createTransactions: async () => results[call++],
    createTransaction: (entries) => ({ entries }),
  };
}

await check("D7: a send's rebuild adds to the first build's coins; the default (a names binding) still replaces", async () => {
  const first = { transactions: [pending("1".repeat(64), ["aa", 0], ["bb", 1])], summary: {} };
  const rebuild = { transactions: [pending("2".repeat(64), ["aa", 0], ["cc", 2])], summary: {} };
  const send = recordBuiltInputs(fakeKaspa([first, rebuild]), { everyBuild: true });
  await send.kaspa.createTransactions({});
  await send.kaspa.createTransactions({});
  assert.deepEqual(send.keys().sort(), ["aa:0", "bb:1", "cc:2"]);
  assert.deepEqual(send.keysOf(["1".repeat(64)]), ["aa:0", "bb:1"]);
  assert.deepEqual(send.keysOf(["2".repeat(64)]), ["aa:0", "cc:2"]);
  // which of the two went out isn't known here
  assert.equal(send.failedTxid([]), "");
  const names = recordBuiltInputs(fakeKaspa([first, rebuild]));
  await names.kaspa.createTransactions({});
  await names.kaspa.createTransactions({});
  assert.deepEqual(names.keys(), ["aa:0", "cc:2"]);
});

await check("D7: a rebuild over the Review's fee is still recorded before it throws; a plain build starts over", async () => {
  const first = { transactions: [pending("1".repeat(64), ["aa", 0])], summary: { fees: 1_000n } };
  const rebuild = { transactions: [pending("2".repeat(64), ["dd", 3])], summary: { fees: 900_000n } };
  const send = recordBuiltInputs(fakeKaspa([first, rebuild]), { everyBuild: true, expectedFeeSompi: 1_000n });
  await send.kaspa.createTransactions({});
  await assert.rejects(send.kaspa.createTransactions({}), (error) => error.code === coins.SEND_FEE_CHANGED);
  assert.deepEqual(send.keys().sort(), ["aa:0", "dd:3"]);
  // a draft before the generator (sendKaspa's protocol path) never adds every coin to the hold
  const drafted = recordBuiltInputs(fakeKaspa([first]), { everyBuild: true });
  drafted.kaspa.createTransaction([{ outpoint: { transactionId: "ee", index: 0 } }, { outpoint: { transactionId: "ff", index: 1 } }]);
  await drafted.kaspa.createTransactions({});
  assert.deepEqual(drafted.keys(), ["aa:0"]);
  assert.equal(drafted.failedTxid([]), "1".repeat(64));
});

await check("D7: the transaction a chained send stopped at", async () => {
  const chain = { transactions: [pending("1".repeat(64), ["aa", 0]), pending("2".repeat(64), ["bb", 0]), pending("3".repeat(64), ["cc", 0])], summary: {} };
  const send = recordBuiltInputs(fakeKaspa([chain]), { everyBuild: true });
  await send.kaspa.createTransactions({});
  assert.equal(send.failedTxid(["1".repeat(64)]), "2".repeat(64));
  assert.equal(send.failedTxid(undefined), "1".repeat(64));
  assert.equal(recordBuiltInputs(fakeKaspa([])).failedTxid([]), "");
});

// --- D2: a key press stops a pending Max ------------------------------------------------------------------

await check("D2: a key press invalidates a Max still being worked out, as a payment request does", () => {
  const at = sendText.indexOf("bindKeypad(step.body, (key) => {");
  assert.ok(at > 0);
  const handler = sendText.slice(at, sendText.indexOf("return true;", at));
  assert.match(handler, /maxSeq \+= 1;/);
  assert.match(handler, /state\.fillingMax = false;/);
  assert.match(handler, /state\.maxPin = null;/);
  assert.match(handler, /state\.maxMode = false;/);
  // a Max lands only while it is still the newest
  assert.ok((sendText.match(/if \(mine !== maxSeq\) return;/g) || []).length >= 4);
});

// --- D4: Max and Compound priced for one output ------------------------------------------------------

await check("D4: maxFee prices the one output Max and Compound have, still above the network floor", () => {
  assert.match(walletText, /calculateMass\(Math\.max\(1, inputCount\), \[35\], 0, 1, sigScriptLen\)/);
  // its only caller is send.js fillMax (Max and Compound)
  const callers = ["src/send.js", "src/cold-send.js", "src/approve.js", "src/swaps.js", "src/manage.js", "src/cold.js"].filter((f) => /\bmaxFee\(/.test(read(f)));
  assert.deepEqual(callers, ["src/send.js"]);
  assert.ok(calculateMass(1, [35]) < calculateMass(1, [35, 35]));
  for (const n of [1, 2, 10, 80]) {
    const entries = Array.from({ length: n }, (_, i) => coin(5000 + i, 1e9));
    const plan = engine.planMaxSend({ kaspa, entries, destinationAddress: DEST });
    const policy = calculateFee(calculateMass(n, [35], 0, 1, 66), MIN_RELAY_FEE_PER_GRAM);
    assert.ok(policy >= plan.floorFeeSompi, `${n} coins: ${policy} < floor ${plan.floorFeeSompi}`);
  }
});

// --- D8: the wallet's coin list leaves out covenant-bound coins ------------------------------------

await check("D8: wallet.utxos() leaves out covenant-bound coins and unusable entries, as the engine's listings do", async () => {
  const code = between("export async function utxos(", "/** A KAS amount (typed or computed)").replace("export async function", "async function");
  const plain = coin(1, 3e8);
  const covenant = { ...coin(2, 9e8), covenantId: "ab".repeat(32) };
  const broken = { ...coin(3, 1), amount: 1.5 };
  const heldCoin = coin(4, 2e8);
  const node = { getUtxosByAddresses: async () => ({ entries: [plain, covenant, broken, heldCoin] }) };
  const holds = coins.holdSpentCoins({}, [keyOf(heldCoin)], SOURCE);
  // eslint-disable-next-line no-new-func
  const utxos = new Function("withRpc", "checkedUtxoAnswer", "currentHolds", "withoutSpentEntries", "excludeCovenantUtxos", "sanitizeUtxoEntries", `${code}\nreturn utxos;`)(
    async (fn) => fn(node), (answer) => answer, async () => holds,
    (entries, h) => engine.excludeJustSpentUtxos(coins.withoutHeldCoins(entries, h)), engine.excludeCovenantUtxos, engine.sanitizeUtxoEntries,
  );
  assert.deepEqual((await utxos(SOURCE)).map((row) => row.key), [keyOf(plain)]);
  const all = await utxos(SOURCE, { withHeld: true });
  assert.deepEqual(all.map((row) => [row.key, row.held]), [[keyOf(plain), false], [keyOf(heldCoin), true]]);
  assert.match(between("async function maxPickAt(", "/** Spendable coins at an address"), /excludeCovenantUtxos\(await spendableEntries\(address\)\)/);
});

globalThis.setTimeout = realSetTimeout;
console.log(`\n${passed} passed`);
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n\n")}`); process.exit(1); }
process.exit(0);
