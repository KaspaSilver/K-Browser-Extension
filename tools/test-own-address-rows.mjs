// Send's pieces from K's release audits (K iOS 01f71184, e0ecf6ec; K-Desktop 14489c5, 6dfa609,
// caf31b5, 53c3faa): Choose an Address lists regular then quantum with its tag, saved funded
// addresses at once, quantum ones locked where excluded; the Send To name is shown once; a locked
// send source is checked by address; KAS is pinned across the unit switch; the Contacts export is
// "K Contacts"; payment amounts are exact integers. (Its Cold Storage checks went with Cold
// Storage, which is in the K app since 2026-12-07.) Pure pieces evaluated, the screens checked in
// their source.
// Run: node tools/test-own-address-rows.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ownAddressSpendingRows, ownAddressQuantumTagHtml, ownAddressSpendingOrder, QUANTUM_NOT_USABLE_HERE } from "../src/own-address-rows.js";
import { lockedSourceMismatch, LOCKED_SOURCE_NOT_IN_ACCOUNT } from "../src/send-guards.js";
import { amountState } from "../src/amount-state.js";
import { paymentRecordJson } from "../shared/engine/kasia-protocol.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const send = read("src/send.js");
const steps = read("src/send-steps.js");
const pieces = read("src/send-pieces.js");
const book = read("src/address-book.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

await check("KAS is pinned across the unit switch", () => {
  const field = amountState();
  field.setKas("123.45678901", 0.1);
  field.toggle(0.1);
  assert.equal(field.fiat, true);
  assert.equal(field.kasText, "123.45678901", "the KAS sent stays as it was");
  field.toggle(0.1);
  assert.equal(field.display, "123.45678901", "and comes back exactly");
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
console.log(`own address rows and send: ${passed} passed`);
