// Audit 2026-12-05, the bell and Cold Storage:
// - C1 an address just handed out or made starts from 0 in the bell (noteFreshAddress), so a payment
//   before the bell's first look rings; coins from before it was handed out never do;
// - C3 only someone else's payment explains a rise: own change among the newest transactions no
//   longer hides a receipt, and what isn't explained is looked for in the coins;
// - C5 a transaction whose inputs can't be placed yet waits for the next look (not filed, the
//   starting point kept); a Cold Storage send tells the bell it is its own;
// - C2 a quantum send's change never goes to a hidden quantum address; C4 Manage Addresses' snapshot
//   is its account's; C6 Discover Addresses says when the balances couldn't be read; C8 a contacts
//   import keeps save's case rule; C10 Cold Storage's list is its wallet account's; a Moved row has
//   no minus.
// src/bell.js runs for real with its screen and wallet modules stood in for (as in
// tools/test-ios-46bde0ad-kusdt-bell.mjs); the rest are pure helpers and source checks.
// Run: node tools/test-audit-2026-12-05-cold-bell.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { ownVerdict, OWN_UNKNOWN_WAIT_MS, unattributedCoinReceipts } from "../src/bell-receipts.js";
import { CATCH_UP_TX_COUNT } from "../src/bell-removed.js";
import { addressShapeOk, lowercasedKaspaAddress } from "../src/address-rules.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// --- src/bell.js with its screens, node and REST API stood in for ----------------------------------

const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => { memory.set(k, String(v)); },
  removeItem: (k) => { memory.delete(k); },
};
const net = { balances: {}, history: {}, coins: {}, txs: {}, coinReads: 0, onHistory: null };
globalThis.__bellAudit = net;
globalThis.fetch = async (url) => {
  const id = String(url).match(/\/transactions\/([^?]+)/)?.[1];
  const tx = net.txs[id];
  return tx ? { ok: true, json: async () => tx } : { ok: false, json: async () => null };
};
const stubs = {
  "./ui.js": "export const esc = String; export const showSheet = () => {};",
  "./kachat-ui.js": "export const SYMBOLS = {}; export const openPanel = () => {};",
  "./action-panel.js": "export const askInPanel = () => {};",
  "./net.js": 'export const NETWORK = "mainnet"; export const KAS_UNIT = "KAS"; export const reencodeAddress = (a) => a;',
  "./log.js": "export const logWarn = () => {};",
  "./swipe-hide.js": "export const bindSwipeToHide = () => ({});",
  "./wallet.js": `
    const t = globalThis.__bellAudit;
    export const restApiUrl = () => "https://api.test";
    export const balancesFor = async (list) => Object.fromEntries(list.map((a) => [a, t.balances[a] ?? 0n]));
    export const recentTransactions = async (a) => (t.onHistory?.(a), t.history[a] ?? []);
    export const namesNodeMethods = () => ({
      currentDagPoint: async () => ({ pastMedianTime: BigInt(Date.now() - 130_000) }),
      getUtxosWithCovenants: async ([a]) => {
        t.coinReads += 1;
        return (t.coins[a] ?? []).map((id, i) => ({ outpoint: { transactionId: id, index: 0 }, isCoinbase: false, blockDaaScore: BigInt(9000 - i) }));
      },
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
const S2 = "kaspa:qspending2";
const THEIRS = "kaspa:qsomeoneelse";
const id = (n) => String(n).repeat(64).slice(0, 64);
const tx = (txid, { from = THEIRS, to = S1, amount = 100_000_000, at = Date.now(), unresolved = false } = {}) => ({
  transaction_id: txid, block_time: at,
  inputs: [unresolved ? { previous_outpoint_hash: id("e"), previous_outpoint_index: 0 } : { previous_outpoint_address: from }],
  outputs: [{ index: 0, script_public_key_address: to, amount }],
});
const entries = () => JSON.parse(memory.get(`kachat_bell_entries:mainnet:${MAIN}`) || "[]");
const titles = () => entries().map((e) => e.title).sort();
const baseline = () => JSON.parse(memory.get(`kachat_bell_balances:mainnet:${MAIN}`) || "{}");
const addresses = [
  { address: MAIN, label: "Chatting address", chatting: true },
  { address: S1, label: "Spending address" },
];
const withS2 = [...addresses, { address: S2, label: "Spending address" }];
const look = (list = addresses) => bell.checkReceipts(list, { force: true, account: MAIN });
async function begin(balances = {}, list = addresses) {
  memory.clear();
  bell.useAccount(null);
  bell.useAccount(MAIN);
  Object.assign(net, { balances, history: {}, coins: {}, txs: {}, coinReads: 0, onHistory: null });
  await look(list);
  assert.deepEqual(entries(), [], "a first look only records where things stand");
}

// --- C1 ---------------------------------------------------------------------------------------------

await check("C1: an address handed out before the bell's first look rings when it's paid; one not handed out doesn't", async () => {
  await begin({ [S1]: 0n });
  bell.noteFreshAddress(MAIN, S2.toUpperCase());
  assert.equal(baseline()[S2].sompi, "0");
  assert.equal(baseline()[S2].fresh, true);
  net.balances[S2] = 100_000_000n;
  net.history[S2] = [tx(id(1), { to: S2 })];
  await look(withS2);
  assert.deepEqual(titles(), ["Received 1 KAS"]);
  assert.equal(entries()[0].targetId, S2);
  // the same, never noted: its first look only records where it stands
  await begin({ [S1]: 0n });
  net.balances[S2] = 100_000_000n;
  net.history[S2] = [tx(id(1), { to: S2 })];
  await look(withS2);
  assert.deepEqual(titles(), []);
});

await check("C1: a starting point the bell has is kept; with no account shown nothing is written", async () => {
  await begin({ [S1]: 7n });
  const before = baseline()[S1];
  bell.noteFreshAddress(MAIN, S1);
  assert.deepEqual(baseline()[S1], before);
  bell.noteFreshAddress(null, "kaspa:qnoted");
  assert.equal(baseline()["kaspa:qnoted"].sompi, "0", "null: the account the bell shows");
  bell.useAccount(null);
  bell.noteFreshAddress(null, "kaspa:qnobody");
  bell.useAccount(MAIN);
  assert.equal(baseline()["kaspa:qnobody"], undefined);
});

await check("C1: coins from before it was handed out aren't news, and an unread one leaves no neutral row", async () => {
  await begin({ [S1]: 0n });
  bell.noteFreshAddress(MAIN, S2);
  net.balances[S2] = 500_000_000n;
  const old = Date.now() - 2 * 86_400_000;
  net.history[S2] = [tx(id(2), { to: S2, amount: 200_000_000, at: old })];
  net.txs[id(2)] = tx(id(2), { to: S2, amount: 200_000_000, at: old });
  net.coins[S2] = [id(3), id(2)]; // id(3): a transaction the API can't give
  await look(withS2);
  assert.deepEqual(titles(), []);
});

await check("C1: a starting point written while a look runs survives the look's own save", async () => {
  await begin({ [S1]: 0n });
  net.balances[S1] = 100_000_000n;
  net.history[S1] = [tx(id(1))];
  net.onHistory = (a) => { if (a === S1) bell.noteFreshAddress(MAIN, S2); };
  await look();
  assert.equal(baseline()[S2]?.sompi, "0");
  assert.equal(baseline()[S1].sompi, "100000000");
});

// --- C3 ---------------------------------------------------------------------------------------------

await check("C3: own change among the newest transactions no longer hides a payment: the coins find it", async () => {
  await begin({ [S1]: 0n });
  // a kUSDT combine's KAS change, noted as yours, is the newest transaction
  bell.noteOwnTransaction(MAIN, id(6));
  net.balances[S1] = 300_000_000n;
  net.history[S1] = [tx(id(6), { from: "kaspa:pcontract" })];
  net.coins[S1] = [id(6), id(7)];
  net.txs[id(7)] = tx(id(7), { amount: 200_000_000 });
  await look();
  assert.deepEqual(titles(), ["Received 2 KAS"]);
  // own by its inputs: the same
  await begin({ [S1]: 0n });
  net.balances[S1] = 150_000_000n;
  net.history[S1] = [tx(id(4), { from: MAIN, amount: 50_000_000 })];
  net.coins[S1] = [id(4), id(5)];
  net.txs[id(4)] = net.history[S1][0];
  net.txs[id(5)] = tx(id(5));
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
});

await check("C3: a rise only partly explained: the rest is looked for, and what can't be read is the neutral row", async () => {
  await begin({ [S1]: 0n });
  net.balances[S1] = 300_000_000n;
  net.history[S1] = [tx(id(8))];
  net.coins[S1] = [id(8), id(9)]; // id(9) can't be read
  await look();
  assert.deepEqual(titles(), ["Balance increased by 2 KAS", "Received 1 KAS"]);
});

await check("C3: a payment filed before still explains a balance that read low once and is back (no coin read)", async () => {
  await begin({ [S1]: 5n });
  net.balances[S1] = 100_000_005n;
  net.history[S1] = [tx(id(1))];
  await look();
  net.balances[S1] = 5n;
  await look();
  net.balances[S1] = 100_000_005n;
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
  assert.equal(net.coinReads, 0);
  assert.equal(CATCH_UP_TX_COUNT, 3, "kept");
});

// --- C5 ---------------------------------------------------------------------------------------------

await check("C5: ownVerdict - true / false as they are, not known yet waits ten minutes", () => {
  assert.equal(ownVerdict(true, 0), true);
  assert.equal(ownVerdict(false, 0), false);
  assert.equal(ownVerdict(null, 0), null);
  assert.equal(ownVerdict(null, OWN_UNKNOWN_WAIT_MS), null);
  assert.equal(ownVerdict(null, OWN_UNKNOWN_WAIT_MS + 1), false, "never held back for good");
  assert.equal(OWN_UNKNOWN_WAIT_MS, 10 * 60_000);
});

await check("C5: the coin look leaves a not-known-yet transaction for later: not handled, not filed", async () => {
  const found = await unattributedCoinReceipts({
    coinTxIds: [id(1), id(2)], readTo: () => 10n,
    fetchTx: async (t) => tx(t), isOwn: async (_tx, t) => (t === id(1) ? null : false),
  });
  assert.deepEqual(found.undecided, [id(1)]);
  assert.deepEqual(found.receipts.map((r) => r.txid), [id(2)]);
  assert.ok(!found.handledNow.includes(id(1)));
  assert.equal(found.filed, 10n);
});

await check("C5: inputs not placed yet: nothing filed and the starting point stays; the next look decides", async () => {
  await begin({ [S1]: 0n });
  const start = baseline()[S1];
  net.balances[S1] = 100_000_000n;
  net.history[S1] = [tx(id(5), { unresolved: true })]; // its input's transaction can't be read yet
  await look();
  assert.deepEqual(titles(), []);
  assert.deepEqual(baseline()[S1], start, "where it stood before");
  // now it can: the coin it spent was the chatting address's - own change, never Received
  net.txs[id("e")] = tx(id("e"), { to: MAIN });
  await look();
  assert.deepEqual(titles(), []);
  assert.equal(baseline()[S1].sompi, "100000000");
  // someone else's, decided on the next look
  await begin({ [S1]: 0n });
  net.balances[S1] = 100_000_000n;
  net.history[S1] = [tx(id(5), { unresolved: true })];
  await look();
  assert.deepEqual(titles(), []);
  net.txs[id("e")] = tx(id("e"), { to: THEIRS });
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
});

await check("C5: still not known after ten minutes: filed as before", async () => {
  await begin({ [S1]: 0n });
  // the last look was long ago, and the transaction is old
  const stored = baseline();
  stored[S1].at = Date.now() - 60 * 60_000;
  memory.set(`kachat_bell_balances:mainnet:${MAIN}`, JSON.stringify(stored));
  net.balances[S1] = 100_000_000n;
  net.history[S1] = [tx(id(5), { unresolved: true, at: Date.now() - 30 * 60_000 })];
  await look();
  assert.deepEqual(titles(), ["Received 1 KAS"]);
});

const send = read("src/cold-send.js");
const cold = read("src/cold.js");
const manage = read("src/manage.js");
const popup = read("src/popup.js");
const book = read("src/address-book.js");
const receive = read("src/receive-screen.js");
const request = read("src/request-payment.js");
const bellSource = read("src/bell.js");
const slice = (text, from, to) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `missing ${from}`);
  const end = text.indexOf(to, start + from.length);
  assert.ok(end > start, `missing ${to} after ${from}`);
  return text.slice(start, end);
};

await check("C5: a Cold Storage send tells its account's bell the transaction is its own", () => {
  assert.match(send, /import \* as bell from "\.\/bell\.js";/);
  assert.match(send, /const ownerMain = vault\.readAccounts\(\)/);
  const broadcast = slice(send, "const broadcast = async () => {", "\n  };\n");
  assert.match(broadcast, /const txid = String\(await broadcastSigned\([^\n]*\n[\s\S]*?if \(txid\) ownerMain\.then\(\(main\) => \{ if \(main\) bell\.noteOwnTransaction\(main, txid\); \}\);/);
  assert.ok(broadcast.indexOf("noteOwnTransaction") < broadcast.indexOf("holdSubmittedCoins"), "before anything else can fail");
});

// --- C1 call sites -----------------------------------------------------------------------------------

await check("C1: Receive, a payment request, Generate and a quantum address added note the address", () => {
  assert.match(receive, /if \(ok\) \{ noteFreshAddress\(main, picked\.address\); return true; \}/);
  assert.match(request, /state\.fresh = reserved;\n[\s\S]{0,200}noteFreshAddress\(signer\?\.address \|\| null, reserved\.address\);/);
  const generate = slice(manage, "async function generate({ quantum })", "\n  }\n");
  assert.match(generate, /await load\(\);[\s\S]*noteFreshAddress\(state\.chatting\?\.address \|\| null, made\.address\)/);
  const coldGenerate = slice(cold, "async function generate()", "\n  }\n");
  assert.match(coldGenerate, /if \(made && epoch === walletEpoch\) noteFreshAddress\(null, made\.address\);/);
  assert.match(cold, /if \(error\) return error;\n[^\n]*\n\s+if \(epoch === walletEpoch\) noteFreshAddress\(null, quantumAddressInput\(address\)\);/);
  assert.match(bellSource, /export function noteFreshAddress\(main, address\)/);
});

// --- C2 ---------------------------------------------------------------------------------------------

await check("C2: a quantum send's change is picked among the account's quantum addresses not hidden", () => {
  assert.match(cold, /const changeRecords = latest\.quantumAddresses\.filter\(\(q, position\) => !hidden\.has\(COLD_QUANTUM_INDEX_BASE \+ position\)\);/);
  assert.match(cold, /quantumInfo = \{ record, records: latest\.quantumAddresses, changeRecords,/);
  assert.match(send, /const changeRecords = quantum \? \(quantum\.changeRecords \|\| quantum\.records\) : null;/);
  assert.equal((send.match(/freshQuantumChange\(changeRecords, from\)/g) || []).length, 2, "the send's change and the compound's destination");
  assert.doesNotMatch(send, /freshQuantumChange\(quantum\.records/);
});

// --- C4 ---------------------------------------------------------------------------------------------

await check("C4: Manage Addresses paints its snapshot only for the account it was read for", () => {
  assert.match(manage, /const snapshotFor = \(accountId\) => \(listSnapshot && accountId && listSnapshot\.accountId === accountId \? listSnapshot : null\);/);
  const show = slice(manage, "export function showManageAddresses(", "const visibleRows");
  assert.match(show, /const snapshot = snapshotFor\(shownAccount\(\)\.id\);\n\s+if \(!snapshot\) listSnapshot = null;\n\s+const state = \{ list: snapshot, loading: !snapshot,/);
  assert.doesNotMatch(show, /list: listSnapshot/);
  assert.match(manage, /import \{ shownAccount, shownActiveAccount, SWITCHED_ELSEWHERE \} from "\.\/account-scope\.js";/);
});

// --- C6 ---------------------------------------------------------------------------------------------

await check("C6: Discover Addresses says the balances couldn't be read, and leaves the account as it was", () => {
  const discover = slice(cold, "async function discoverAddresses(accountId, onProgress)", "\n}\n");
  assert.equal((discover.match(/catch \{ throw new Error\(DISCOVER_UNREAD\); \}/g) || []).length, 2, "both the active-address read and the sweep");
  assert.doesNotMatch(discover, /catch \{ break; \}/);
  assert.doesNotMatch(discover, /a balance we cannot read is not an empty one; the name check still decides below/);
  assert.ok(discover.lastIndexOf("DISCOVER_UNREAD") < discover.indexOf("await updateAccount(accountId"), "thrown before the account is written");
  assert.match(cold, /const DISCOVER_UNREAD = "K couldn't read the balances just now\. Nothing was changed\. Try again\.";/);
  const screen = slice(cold, "async function discover()", "\n  }\n");
  assert.match(screen, /catch \(error\) \{\n\s+message = error\.message;/, "the toast says so");
});

// --- C8 ---------------------------------------------------------------------------------------------

await check("C8: a contacts import keeps save's rule - all capitals lowercased, mixed case refused", () => {
  const mixed = "kaspa:QypQ8xxwxpwpnyc0n0gks3s4sz3jhz0umgqepydkfscnlwxlnmhsrcq7fy3nmd";
  assert.equal(lowercasedKaspaAddress(mixed), mixed, "left as it is");
  assert.equal(addressShapeOk(lowercasedKaspaAddress(mixed)), false);
  const importText = slice(book, "async function importText(text)", "\n}\n");
  assert.match(importText, /const asSaved = \(e\) => lowercasedKaspaAddress\(e\.address\);/);
  assert.match(importText, /file\.entries\.filter\(\(e\) => e && addressShapeOk\(asSaved\(e\)\)\)/);
  assert.match(importText, /addressed\.filter\(\(e\) => !invalidReason\(asSaved\(e\)\)\)/);
  assert.match(importText, /const address = asSaved\(incoming\);/);
  assert.doesNotMatch(importText, /normalize\(e\.address\)|normalize\(incoming\.address\)/);
  const save = slice(book, "async function save({", "\n}\n");
  assert.match(save, /const a = lowercasedKaspaAddress\(address\);/);
});

// --- C10 --------------------------------------------------------------------------------------------

await check("C10: Cold Storage paints only its own wallet account's list", () => {
  assert.match(cold, /export function leaveColdWalletAccount\(\) \{\n\s+walletEpoch \+= 1;\n\s+store = \{ key: null, accounts: \[\], epoch: walletEpoch \};/);
  assert.match(cold, /if \(epoch === walletEpoch\) store = \{ key, accounts, epoch \};/);
  assert.match(cold, /let accounts = store\.epoch === walletEpoch && store\.accounts\.length \? store\.accounts : null;/);
  assert.match(cold, /account: \(store\.epoch === walletEpoch && store\.accounts\.find\(\(a\) => a\.id === accountId\)\) \|\| null,/);
  const save = slice(cold, "async function saveAccounts(accounts, key)", "\n}\n");
  assert.doesNotMatch(save, /store =/, "a write ending after a switch paints nothing");
  const leave = slice(popup, "async function leaveAccount()", "\n}\n");
  assert.match(leave, /leaveColdWalletAccount\(\);/);
});

// --- cosmetic ---------------------------------------------------------------------------------------

await check("a Moved row has no minus: it went to your own addresses", () => {
  assert.match(manage, /\$\{direction === "out" \? \(moved \? "" : "-"\) : "\+"\}\$\{esc\(groupedKas8\(amountSompi\)\)\} KAS/);
});

console.log(`\n${passed} passed`);
if (failures.length) {
  console.log(`\n${failures.length} failed:`);
  for (const f of failures) console.log(f);
  process.exit(1);
}
