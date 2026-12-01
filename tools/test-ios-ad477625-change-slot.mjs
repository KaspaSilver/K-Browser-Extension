// K iOS ad477625 and 9e6d97bf's change slot, with K-Desktop 56cd281's engine (changeLanded): a send
// whose transaction pays its claimed change slot nothing gives the slot back, so no empty quantum
// address is listed; quantum "not spent" answers are reused for 10 minutes; a history whose first
// 25 can't be read says so at once. The spending-state writer and the release run for real here,
// on an in-memory store.
// Run: node tools/test-ios-ad477625-change-slot.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QUANTUM_INDEX_BASE, isQuantumIndex, chainLocalIndex, spendingStateFromRecord, spendingRecordFromState } from "../shared/engine/quantum.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const wallet = read("src/wallet.js");
const coldState = read("src/cold-quantum-state.js");
const transactions = read("shared/engine/transactions.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const slice = (text, from, to) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `missing ${from}`);
  const end = text.indexOf(to, start);
  assert.ok(end > start, `missing ${to}`);
  return text.slice(start, end);
};

// wallet.js's spending-state code and the release, evaluated against a Map
const stateCode = slice(wallet, "function spendingStateKey(accountId)", "/** The patch that reveals");
const releaseCode = slice(wallet, "async function releaseUnusedChangeSlot(accountId, fresh) {", "/** A quantum-safe address that has spent:");
function sandbox(initial = {}) {
  const store = new Map(Object.entries(initial));
  const getLocal = async (key) => (store.has(key) ? structuredClone(store.get(key)) : undefined);
  const setLocal = async (key, value) => { store.set(key, structuredClone(value)); };
  const netKey = (key) => key;
  const indexList = (list) => (Array.isArray(list) ? [...new Set(list.filter(Number.isInteger))] : []);
  const cachedAddresses = async (id) => (await getLocal(`kachat.addresses.${id}`)) || null;
  // eslint-disable-next-line no-new-func
  const api = new Function(
    "getLocal", "setLocal", "netKey", "indexList", "cachedAddresses", "ACCOUNT_IDS_KEY",
    "QUANTUM_INDEX_BASE", "isQuantumIndex", "chainLocalIndex", "spendingStateFromRecord", "spendingRecordFromState",
    `${stateCode.replace(/export /g, "")}\n${releaseCode}\nreturn { spendingState, saveSpendingState, writeSpendingState, releaseUnusedChangeSlot };`,
  )(getLocal, setLocal, netKey, indexList, cachedAddresses, "ids",
    QUANTUM_INDEX_BASE, isQuantumIndex, chainLocalIndex, spendingStateFromRecord, spendingRecordFromState);
  return { ...api, store };
}
const Q = (n) => QUANTUM_INDEX_BASE + n;

await check("a change slot the send paid nothing goes back to fresh, its cached address with it", async () => {
  const box = sandbox({ ids: ["a"], "kachat.spending.a": { activeIndex: 0, maxIndex: 2, qMaxIndex: 3 }, "kachat.addresses.a": { spending: { [Q(3)]: "kaspa:q3", 0: "kaspa:r0" } } });
  assert.equal(await box.releaseUnusedChangeSlot("a", { index: Q(3), address: "kaspa:q3" }), true);
  assert.equal((await box.spendingState("a")).qMaxIndex, 2);
  assert.deepEqual(box.store.get("kachat.addresses.a").spending, { 0: "kaspa:r0" });
});

await check("the first quantum slot goes back too (no quantum address listed at all)", async () => {
  const box = sandbox({ ids: ["a"], "kachat.spending.a": { activeIndex: 0, maxIndex: 0, qMaxIndex: 0 } });
  assert.equal(await box.releaseUnusedChangeSlot("a", { index: Q(0), address: "kaspa:q0" }), true);
  assert.equal((await box.spendingState("a")).qMaxIndex, -1);
});

await check("a slot that is no longer the end (claimed after it) stays", async () => {
  const box = sandbox({ ids: ["a"], "kachat.spending.a": { activeIndex: 0, maxIndex: 0, qMaxIndex: 5 } });
  assert.equal(await box.releaseUnusedChangeSlot("a", { index: Q(3), address: "kaspa:q3" }), false);
  assert.equal((await box.spendingState("a")).qMaxIndex, 5);
});

await check("the primary's or Receive's slot never goes back", async () => {
  const primary = sandbox({ ids: ["a"], "kachat.spending.a": { activeIndex: 0, qActive: 2, maxIndex: 0, qMaxIndex: 2 } });
  assert.equal((await primary.spendingState("a")).activeIndex, Q(2));
  assert.equal(await primary.releaseUnusedChangeSlot("a", { index: Q(2) }), false);
  assert.equal((await primary.spendingState("a")).qMaxIndex, 2);
  const receive = sandbox({ ids: ["a"], "kachat.spending.a": { activeIndex: 0, maxIndex: 0, qMaxIndex: 2, receiveIndex: Q(2) } });
  assert.equal(await receive.releaseUnusedChangeSlot("a", { index: Q(2) }), false);
  assert.equal((await receive.spendingState("a")).qMaxIndex, 2);
});

await check("a regular slot is never given back, and ordinary writes still never lower the end", async () => {
  const box = sandbox({ ids: ["a"], "kachat.spending.a": { activeIndex: 0, maxIndex: 4, qMaxIndex: 3 } });
  assert.equal(await box.releaseUnusedChangeSlot("a", { index: 4 }), false);
  await box.saveSpendingState("a", { qMaxIndex: 1, maxIndex: 1 });
  const state = await box.spendingState("a");
  assert.equal(state.qMaxIndex, 3);
  assert.equal(state.maxIndex, 4);
  // the way back is one step from the current end, nothing else
  await box.writeSpendingState("a", {}, { quantumEndBack: 0 });
  assert.equal((await box.spendingState("a")).qMaxIndex, 3);
});

await check("send(): the slot is given back only on the engine's outright \"no change\", and the primary stays", () => {
  const send = slice(wallet, "export async function send({", "/** What a spend makes known about its addresses");
  assert.match(send, /\(result\) => \{ changeLanded = result\?\.changeLanded \?\? null; return result; \}/);
  assert.match(send, /\(error\) => \{ changeLanded = error\?\.changeLanded \?\? null; throw error; \}/);
  assert.match(send, /if \(changeAddress && changeLanded === false && await releaseUnusedChangeSlot\(from\.accountId, fresh\)\) changeAddress = null;\n\s+await noteSpend\(source, from, changeAddress\);/);
  assert.match(send, /if \(changeAddress && wasPrimary\) await saveSpendingState\(from\.accountId, \{ activeIndex: fresh\.index \}\);/);
  // the release takes the claim's two locks in the claim's order
  assert.match(wallet, /const release = \(\) => withSpendingLock\(accountId, async \(\) => \{/);
  assert.match(wallet, /return locks\?\.request \? locks\.request\(`kapay-fresh-slot-\$\{accountId\}`, release\) : release\(\);/);
  // the engine says it (K-Desktop 56cd281)
  assert.match(transactions, /return \{ result, txids, changeLanded \};/);
});

await check("quantum \"not spent\" answers are reused for 10 minutes, in both checks", () => {
  assert.match(wallet, /export const QUANTUM_UNSPENT_REUSE_MS = 10 \* 60_000;/);
  assert.match(wallet, /quantumUnspentSeenAt\.get\(lowered\) \|\| 0\) < QUANTUM_UNSPENT_REUSE_MS\) return false;/);
  assert.match(coldState, /unspentSeenAt\.get\(lowered\) \|\| 0\) < wallet\.QUANTUM_UNSPENT_REUSE_MS\) return false;/);
  assert.doesNotMatch(wallet + coldState, /SeenAt\.get\(lowered\) \|\| 0\) < 60_000/);
});

await check("a history whose first 25 can't be read says so at once", async () => {
  const code = slice(wallet, "const HISTORY_MEMORY_LIMIT = 12;", "// iOS KaspaFullTransactionResponse.direction(for:)");
  const calls = [];
  const history = async (address, { limit = 200 } = {}) => { calls.push(limit); return { txs: [], complete: false }; };
  // eslint-disable-next-line no-new-func
  const { readHistory } = new Function("history", `${code.replace(/export /g, "")}; return { readHistory };`)(history);
  assert.equal(await readHistory("kaspa:z"), null);
  assert.deepEqual(calls, [25]);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
