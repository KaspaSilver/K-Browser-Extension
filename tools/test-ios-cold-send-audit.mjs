// Cold Storage and Send from K's release audits (K iOS 01f71184, e0ecf6ec; K-Desktop 14489c5,
// 6dfa609, caf31b5, 53c3faa): Cold Storage asks Used again for changed rows, batches activity
// reloads, shows unknown balances as "--", asks before Stop Watching an unknown balance, keeps its
// KAS exact across the unit switch and Max, and shows no fiat on testnet; Alerts-Off accounts are
// watched quietly for the bell. Choose an Address lists regular then quantum with its tag, saved
// funded addresses at once, quantum ones locked where excluded; the Send To name is shown once; a
// locked send source is checked by address; the Contacts export is "K Contacts"; payment amounts
// are exact integers. Pure pieces evaluated, the screens checked in their source.
// Run: node tools/test-ios-cold-send-audit.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coldUsedRecheck, coldActivityReloader } from "../src/cold-reload.js";
import { ownAddressSpendingRows, ownAddressQuantumTagHtml, ownAddressSpendingOrder, QUANTUM_NOT_USABLE_HERE } from "../src/own-address-rows.js";
import { lockedSourceMismatch, LOCKED_SOURCE_NOT_IN_ACCOUNT } from "../src/send-guards.js";
import { amountState } from "../src/amount-state.js";
import { paymentRecordJson } from "../shared/engine/kasia-protocol.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const cold = read("src/cold.js");
const coldSend = read("src/cold-send.js");
const send = read("src/send.js");
const steps = read("src/send-steps.js");
const pieces = read("src/send-pieces.js");
const book = read("src/address-book.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// --- Cold Storage --------------------------------------------------------------------------------

await check("Used is asked again for a row whose balance moved or whose check failed; one that held Kaspa was used", () => {
  const entries = [
    { address: "a", balanceSompi: 0n }, // was 5: held before
    { address: "b", balanceSompi: 0n }, // Unused, unchanged: kept
    { address: "c", balanceSompi: 0n }, // Unused, was unknown: asked
    { address: "d", balanceSompi: 0n }, // check failed: asked
    { address: "e", balanceSompi: 0n }, // never asked
    { address: "f", balanceSompi: 0n }, // Used: kept
    { address: "g", balanceSompi: 3n }, // funded: nothing to ask
    { address: "h", balanceSompi: null }, // unknown: nothing to ask
    { address: "i", balanceSompi: 0n }, // Unused, not shown before: kept
  ];
  const used = new Map([["b", false], ["c", false], ["d", "unknown"], ["f", true], ["i", false]]);
  const before = new Map([["a", 5n], ["b", 0n], ["c", null], ["d", 0n], ["f", 0n]]);
  const { heldBefore, toProbe } = coldUsedRecheck(entries, used, before);
  assert.deepEqual(heldBefore.map((e) => e.address), ["a"]);
  assert.deepEqual(toProbe.map((e) => e.address), ["c", "d", "e"]);
  assert.match(cold, /const balanceBefore = new Map\(\(state\.entries \|\| \[\]\)\.map\(\(e\) => \[e\.address, e\.balanceSompi\]\)\);\n\s+state\.entries = entries;/);
  assert.match(cold, /const \{ heldBefore, toProbe \} = coldUsedRecheck\(state\.entries\.filter\(\(e\) => !e\.hidden\), usedState, balanceBefore\);/);
});

await check("activity reloads the open account once, a second after the last notice, never cutting a load short", async () => {
  const queue = [];
  const timers = { setTimeout: (fn) => { queue.push(fn); return queue.length; }, clearTimeout: (id) => { queue[id - 1] = null; } };
  let loads = 0;
  let release;
  const request = coldActivityReloader(() => { loads += 1; return new Promise((r) => { release = r; }); }, { timers });
  request(); request(); request();
  assert.equal(queue.filter(Boolean).length, 1, "a burst is one reload");
  const run = queue.filter(Boolean).pop(); queue.length = 0;
  const running = run();
  assert.equal(loads, 1);
  request(); request();
  assert.equal(queue.length, 0, "queued behind the load, not started");
  release(); await running;
  assert.equal(queue.filter(Boolean).length, 1, "one more after it");
  assert.match(cold, /export function refreshColdStorageOnActivity\(address = null\) \{/);
  assert.match(cold, /reload: coldActivityReloader\(async \(\) => \{ if \(here\(\)\) await load\(\); \}\),/);
});

await check("unknown balances read \"--\"; empty cards \"0 KAS\"; the Total Balance has no partial sum", () => {
  assert.match(cold, /const UNKNOWN_KAS = "-- KAS";/);
  assert.match(cold, /return BigInt\(sompi\) === 0n \? "0 KAS" : `\$\{groupedKas8\(sompi\)\} KAS`;/);
  assert.match(cold, /amountHtml: esc\(cardKasText\(entry\.balanceSompi\)\),/);
  assert.match(cold, /\$\{state\.entries && unread \? unknownBalanceCardHtml\("Total Balance"\) : balanceCardHtml/);
  assert.doesNotMatch(cold, /total === null \? '<span class="muted">—<\/span>'/);
});

await check("Stop Watching asks first when the balance is unknown", () => {
  assert.match(cold, /const balanceUnknown = entry\.balanceSompi == null;\n\s+if \(!balanceUnknown && !\(entry\.balanceSompi > 0n\)\) \{ go\(\); return; \}/);
  assert.match(cold, /K couldn't read this address's balance just now\. Any Kaspa on it stays on chain at this address, on your KasSigner; K only stops showing it\./);
});

await check("KAS is pinned across the unit switch, and Max is exact sompi", () => {
  const field = amountState();
  field.setKas("123.45678901", 0.1);
  field.toggle(0.1);
  assert.equal(field.fiat, true);
  assert.equal(field.kasText, "123.45678901", "the KAS sent stays as it was");
  field.toggle(0.1);
  assert.equal(field.display, "123.45678901", "and comes back exactly");
  assert.match(coldSend, /s\.amountText = trimmedKas\(max\);\n\s+amountField\.setKas\(s\.amountText, price\(\)\);/, "Max from the sompi, never a float");
  assert.match(coldSend, /if \(unitSwitch\) unitSwitch\.onclick = \(\) => \{ amountField\.toggle\(price\(\)\); paintAmount\(\); \};/, "the switch leaves s.amountText alone");
});

await check("no fiat on testnet in a Cold Storage send", () => {
  assert.match(coldSend, /import \{ KAS_UNIT, IS_TESTNET \} from "\.\/net\.js";/);
  assert.match(coldSend, /if \(!IS_TESTNET\) settings\(\)\.then\(\(st\) => \{/);
  assert.match(read("src/manage.js"), /if \(IS_TESTNET \|\| sompi == null\) return "";/, "the cards' worth");
});

await check("Alerts-Off accounts are watched quietly, existing callers unchanged", () => {
  assert.match(cold, /export async function coldWatchAddresses\(\) \{[\s\S]*?if \(account\.notifyOnReceive === false\) continue;/);
  assert.match(cold, /export async function coldQuietWatchAddresses\(\) \{\n\s+const out = \[\];\n\s+for \(const account of await loadAccounts\(\)\) \{\n\s+if \(account\.notifyOnReceive !== false\) continue;\n\s+for \(const entry of await accountWatchAddresses\(account\)\) out\.push\(\{ \.\.\.entry, quiet: true \}\);/);
});

// --- Send ----------------------------------------------------------------------------------------

const rows = [
  { index: 1_000_000_001, address: "kaspa:q1", label: "Quantum #1", balanceSompi: 0n, quantum: true },
  { index: 2, address: "kaspa:r2", label: "Address #2", balanceSompi: 0n },
  { index: 1_000_000_000, address: "kaspa:q0", label: "Quantum #0", balanceSompi: 5n, quantum: true, spent: true },
  { index: 0, address: "kaspa:r0", label: "Address #0", balanceSompi: 1n },
  { index: 3, address: "kaspa:r3", label: "Hidden", balanceSompi: 0n, hidden: true },
];

await check("Choose an Address: regular by number, then quantum, each quantum with its tag", () => {
  const list = ownAddressSpendingRows(rows);
  assert.deepEqual(list.map((r) => r.address), ["kaspa:r0", "kaspa:r2", "kaspa:q0", "kaspa:q1"]);
  assert.equal(list[0].quantumTag, "", "a regular address has none");
  assert.match(list[2].quantumTag, /quantum-tag warn">Not Quantum Protected/, "spent, holding Kaspa");
  assert.match(list[3].quantumTag, /quantum-tag safe">Quantum Protected/);
  assert.equal(ownAddressQuantumTagHtml({ quantum: true, spent: true, funded: false }), '<span class="quantum-tag plain">Not Quantum Protected</span>');
  assert.deepEqual(ownAddressSpendingOrder([{ index: 5 }, { index: 1, quantum: true }, { index: 2 }]).map((r) => r.index), [2, 5, 1]);
  assert.match(steps, /\$\{r\.quantumTag \|\| ""\}/);
});

await check("where quantum ones are excluded, a funded one shows locked with why; an empty one doesn't show", () => {
  const list = ownAddressSpendingRows(rows, { excludeQuantum: true });
  assert.deepEqual(list.map((r) => [r.address, r.blocked]), [["kaspa:r0", false], ["kaspa:r2", false], ["kaspa:q0", true]]);
  assert.equal(QUANTUM_NOT_USABLE_HERE, "A quantum-protected address can't be used here.");
  assert.match(steps, /if \(picked && !picked\.blocked\) onPick\?\.\(picked\.source\);/);
  assert.match(steps, /\$\{current \? ICON\.check : r\.blocked \? ICON\.lock : ""\}/);
});

await check("Choose an Address shows the saved list at once, the live one replaces it", () => {
  assert.match(steps, /async function savedOwnAddresses\(\) \{/);
  assert.match(steps, /wallet\.cachedAddresses\(accountId\), wallet\.cachedBalances\(accountId\), wallet\.spendingState\(accountId\),/);
  assert.match(steps, /savedOwnAddresses\(\)\.then\(\(saved\) => \{\n\s+if \(!alive\(\) \|\| rows\.length/);
  assert.match(steps, /if \(alive\(\) && !rows\.length\) list\.innerHTML = `<p class="error-text small">/, "the saved list stays when the node can't be asked");
});

await check("the Send To name is shown once (the card has it)", () => {
  assert.doesNotMatch(pieces, /Resolved: \$\{/);
  assert.match(pieces, /else if \(status\.resolvedAddress\) line = "";/);
});

await check("a locked send source is checked by address", () => {
  assert.equal(lockedSourceMismatch({ expectedAddress: "kaspa:A", derivedAddress: "kaspa:a" }), false);
  assert.equal(lockedSourceMismatch({ expectedAddress: "kaspa:a", derivedAddress: "kaspa:b" }), true);
  assert.equal(lockedSourceMismatch({ expectedAddress: null, derivedAddress: "kaspa:b" }), false);
  assert.equal(lockedSourceMismatch({ expectedAddress: "kaspa:a", derivedAddress: null }), false, "unknown: the send's own check decides");
  assert.equal(LOCKED_SOURCE_NOT_IN_ACCOUNT, "This address isn't part of the account you're signed in to.");
  assert.match(send, /if \(!lockedSourceMismatch\(\{ expectedAddress: opts\.fromAddress, derivedAddress: derived \}\)\) return;\n\s+toast\(LOCKED_SOURCE_NOT_IN_ACCOUNT\);/);
  assert.match(send, /try \{ opts\.onSent\?\.\(\{ txid \}\); \}/, "onSent kept");
  assert.match(send, /opts\.onOutcomeUnknown/, "onOutcomeUnknown kept");
});

await check("the Contacts export is \"K Contacts\"", () => {
  assert.match(book, /link\.download = `K Contacts \$\{stamp\}\.json`;/);
  assert.doesNotMatch(book, /KaChat Contacts \$\{/);
});

await check("payment amounts are exact integers (the engine's record)", () => {
  const big = 9_007_199_254_740_993n; // past 2^53
  assert.match(paymentRecordJson({ note: "hi", amountSompi: big, createdAt: 1 }), /"amount":9007199254740993,/);
  assert.match(paymentRecordJson({ amountSompi: "42", createdAt: 1 }), /"amount":42,/);
  assert.throws(() => paymentRecordJson({ amountSompi: 1.5 }));
  // The extension builds no chat payment record of its own: nothing outside the engine writes one.
  for (const path of ["src/send.js", "src/request-payment.js", "src/wallet.js"]) {
    assert.doesNotMatch(read(path), /type: "payment"/, path);
  }
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`cold storage and send audit: ${passed} passed`);
