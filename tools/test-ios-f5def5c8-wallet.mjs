// K iOS f5def5c8 (the 2026-12-05 audit and the sister apps' findings), the wallet's part the extension
// didn't have yet: Receive keeps last time's address unless it's known used (1756bbed's "known unused
// only" undone, M2); the bell looks at a spending address whose balance fell (a receive followed by
// sends that took more), never the Chatting Address's; and when the 3 newest transactions are all new,
// it reads up to 10 (own change among them no longer hides an older receive). Both from K Android's
// audit. The rest of f5def5c8 came from this extension's own audit and is already here.
// src/bell.js runs for real with its screen and wallet modules stood in for (as in
// tools/test-audit-2026-12-05-cold-bell.mjs).
// Run: node tools/test-ios-f5def5c8-wallet.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { CATCH_UP_TX_COUNT, CATCH_UP_DEEPER_COUNT } from "../src/bell-removed.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => { memory.set(k, String(v)); },
  removeItem: (k) => { memory.delete(k); },
};
const net = { balances: {}, history: {}, coins: {}, txs: {}, reads: [] };
globalThis.__bellF5 = net;
globalThis.fetch = async (url) => {
  const id = String(url).match(/\/transactions\/([^?]+)/)?.[1];
  const tx = net.txs[id];
  return tx ? { ok: true, json: async () => tx } : { ok: false, json: async () => null };
};
const stubs = {
  "./ui.js": "export const esc = String; export const showSheet = () => {}; export const render = () => {}; export const app = null;",
  "./kachat-ui.js": "export const SYMBOLS = {}; export const openPanel = () => {};",
  "./action-panel.js": "export const askInPanel = () => {};",
  "./net.js": 'export const NETWORK = "mainnet"; export const KAS_UNIT = "KAS"; export const reencodeAddress = (a) => a;',
  "./log.js": "export const logWarn = () => {};",
  "./swipe-hide.js": "export const bindSwipeToHide = () => ({});",
  "./wallet.js": `
    const t = globalThis.__bellF5;
    export const restApiUrl = () => "https://api.test";
    export const balancesFor = async (list) => Object.fromEntries(list.map((a) => [a, t.balances[a] ?? 0n]));
    export const recentTransactions = async (a, limit) => { t.reads.push([a, limit]); return (t.history[a] ?? []).slice(0, limit); };
    export const namesNodeMethods = () => ({
      currentDagPoint: async () => ({ pastMedianTime: BigInt(Date.now() - 130_000) }),
      getUtxosWithCovenants: async ([a]) => (t.coins[a] ?? []).map((id, i) => ({ outpoint: { transactionId: id, index: 0 }, isCoinbase: false, blockDaaScore: BigInt(9000 - i) })),
    });`,
};
registerHooks({
  resolve(specifier, context, next) {
    if (stubs[specifier] && context.parentURL?.endsWith("/src/bell.js")) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs[specifier])}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const bell = await import("../src/bell.js");

const MAIN = "kaspa:qmain";
const S1 = "kaspa:qspending1";
const THEIRS = "kaspa:qsomeoneelse";
const KAS = 100_000_000;
const id = (n) => String(n).repeat(64).slice(0, 64);
const tx = (txid, { from = THEIRS, outputs = [[S1, KAS]], at = Date.now() } = {}) => ({
  transaction_id: txid, block_time: at,
  inputs: [{ previous_outpoint_address: from }],
  outputs: outputs.map(([to, amount], index) => ({ index, script_public_key_address: to, amount })),
});
const entries = () => JSON.parse(memory.get(`kachat_bell_entries:mainnet:${MAIN}`) || "[]");
// the address a notice names (K iOS 63daa3ed) is checked in test-ios-63daa3ed.mjs
const titles = () => entries().map((e) => e.title.replace(/ on kaspa(test)?:\S+$/, "")).sort();
const addresses = [
  { address: MAIN, label: "Chatting address", chatting: true },
  { address: S1, label: "Spending address" },
];
const look = () => bell.checkReceipts(addresses, { force: true, account: MAIN });
async function begin(balances) {
  memory.clear();
  bell.useAccount(null);
  bell.useAccount(MAIN);
  Object.assign(net, { balances, history: {}, coins: {}, txs: {}, reads: [] });
  await look();
  assert.deepEqual(entries(), [], "a first look only records where things stand");
  net.reads = [];
}

await check("M2: Receive keeps last time's address unless it's known used; an unanswered check keeps it", () => {
  const wallet = read("src/wallet.js");
  assert.match(wallet, /if \(address && \(await addressUsedOrFunded\(address\)\) !== true\) \{/);
  assert.doesNotMatch(wallet, /addressUsedOrFunded\(address\)\) === false\) \{\n\s+if \(!\(await stillActive/);
});

await check("a spending address whose balance fell still files someone else's payment since the last look", async () => {
  await begin({ [MAIN]: 0n, [S1]: 5n * BigInt(KAS) });
  // 1 KAS came in, then S1 sent 3 KAS away: 5 + 1 - 3 = 3
  net.balances[S1] = 3n * BigInt(KAS);
  net.history[S1] = [
    tx(id(2), { from: S1, outputs: [[THEIRS, 3 * KAS], [S1, 0]] }),
    tx(id(1), { outputs: [[S1, KAS]] }),
  ];
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
  assert.equal(entries()[0].targetId, S1);
  // a fall with nothing from anyone else files nothing
  await begin({ [MAIN]: 0n, [S1]: 5n * BigInt(KAS) });
  net.balances[S1] = 2n * BigInt(KAS);
  net.history[S1] = [tx(id(3), { from: S1, outputs: [[THEIRS, 3 * KAS]] })];
  await look();
  assert.deepEqual(titles(), []);
});

await check("the Chatting Address's fall isn't looked at: every message moves it", async () => {
  await begin({ [MAIN]: 5n * BigInt(KAS), [S1]: 0n });
  net.balances[MAIN] = 3n * BigInt(KAS);
  net.history[MAIN] = [tx(id(4), { outputs: [[MAIN, KAS]] })];
  await look();
  assert.deepEqual(titles(), []);
  assert.equal(net.reads.some(([a]) => a === MAIN), false, "its history isn't even read");
});

await check("three new transactions may not be all that's new: up to 10 are read, and the older receive is filed", async () => {
  assert.equal(CATCH_UP_TX_COUNT, 3);
  assert.equal(CATCH_UP_DEEPER_COUNT, 10);
  await begin({ [MAIN]: 0n, [S1]: 5n * BigInt(KAS) });
  // 2 KAS from someone else, then three sends of S1 whose change came back here
  net.balances[S1] = 6n * BigInt(KAS);
  net.history[S1] = [
    tx(id(7), { from: S1, outputs: [[THEIRS, 0.25 * KAS], [S1, KAS]] }),
    tx(id(6), { from: S1, outputs: [[THEIRS, 0.25 * KAS], [S1, KAS]] }),
    tx(id(5), { from: S1, outputs: [[THEIRS, 0.5 * KAS], [S1, KAS]] }),
    tx(id(1), { outputs: [[S1, 2 * KAS]] }),
  ];
  await look();
  assert.deepEqual(titles(), ["Received 2 KAS"]);
  assert.deepEqual(net.reads.filter(([a]) => a === S1).map(([, n]) => n), [3, 10]);
});

await check("not deeper when one of the three is older than the last look, nor for the Chatting Address", async () => {
  await begin({ [MAIN]: 0n, [S1]: 0n });
  net.balances[S1] = BigInt(KAS);
  const old = Date.now() - 86_400_000;
  net.history[S1] = [tx(id(1)), tx(id(8), { at: old }), tx(id(9), { at: old })];
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
  assert.deepEqual(net.reads.filter(([a]) => a === S1).map(([, n]) => n), [3]);
  const source = read("src/bell.js");
  assert.match(source, /if \(!chatting && txs\?\.length >= CATCH_UP_TX_COUNT && txs\.every\(\(tx\) => \(Number\(tx\.block_time\) \|\| Infinity\) >= since\)\) \{/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
