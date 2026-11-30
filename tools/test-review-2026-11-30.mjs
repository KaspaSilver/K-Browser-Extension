// The review of this round's port (2026-11-30): a picked fresh slot is checked again right before
// its write (another window may have handed it out meanwhile), a history answer without a count is
// no answer, rows another window deleted stay out of the bell, and an unknown balance stays unknown
// in Manage Addresses' total and on Sell / Buy kUSDT's address step.
// Run: node tools/test-review-2026-11-30.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sellFromChoices, defaultSellPick } from "../src/swap-sell-from.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const wallet = read("src/wallet.js");
const bell = read("src/bell.js");
const manage = read("src/manage.js");
const swaps = read("src/swaps.js");

check("a picked slot is checked again under the lock: Receive picks again, a payout or card buy says it changed", () => {
  assert.match(wallet, /if \(picked && \(\(picked\.pastEnd && index <= state\.maxIndex\) \|\| reservedIn\(state, accountId, \{ except: picked\.except \?\? null \}\)\.has\(index\)\)\) return null;/);
  assert.match(wallet, /revealWaitingSlot\(account\.id, index, \{ picked: \{ pastEnd: true, except: purpose \} \}\)\) === null\) throw await changed\(\);/);
  assert.match(wallet, /if \(index <= now\.maxIndex \|\| reserved\.has\(index\)\) \{ taken = true; return; \}/);
  assert.match(wallet, /if \(taken\) throw await changed\(\);/);
  assert.match(wallet, /for \(let attempt = 0; attempt < 3; attempt \+= 1\) \{\n\s+const index = await lowestUnusedRegularIndex\(account\);/);
});

check("a history answer without a count is unknown, never unused", () => {
  assert.match(wallet, /if \(json\?\.total == null \|\| !Number\.isFinite\(total\)\) return null;/);
  assert.doesNotMatch(wallet, /Number\(json\?\.total \?\? 0\) > 0/);
});

check("the bell drops rows another window deleted before it writes, and on load", () => {
  assert.match(bell, /function syncRemoved\(\) \{/);
  assert.match(bell, /if \(account && scopeFor\(account\) !== scope\) return;\n\s+syncRemoved\(\);/);
  assert.match(bell, /function rememberRemoved\(ids\) \{\n\s+syncRemoved\(\);/);
  assert.match(bell, /entries = entries\.filter\(\(e\) => !removedIds\.has\(String\(e\.id\)\)\);\n\s+changed\(\);/);
});

check("Manage Addresses' total: an unknown chatting balance is unknown, not 0", () => {
  assert.match(manage, /addressListTotals\(state\.chatting\?\.balance \?\? null, /);
});

check("Sell / Buy kUSDT: an unknown chatting balance shows -- and isn't 'too little'", () => {
  const rows = sellFromChoices({ chatting: { address: "kaspa:chat", balanceSompi: null }, entries: [] });
  assert.equal(rows[0].kasSompi, null);
  assert.equal(sellFromChoices({ chatting: { address: "kaspa:chat", balanceSompi: 5n } })[0].kasSompi, 5n);
  // Buy kUSDT's default: a known-funded address before an unknown Chatting Address
  const choices = sellFromChoices({
    chatting: { address: "kaspa:chat", balanceSompi: null },
    entries: [{ index: 1, address: "kaspa:one", label: "Address #1", balanceSompi: 500_000_000n }],
  });
  assert.equal(defaultSellPick({ choices }).address, "kaspa:one");
  assert.match(swaps, /balanceSompi: balances\?\.main \?\? null \} : null, entries, spent \};/);
  assert.match(swaps, /const tooLittle = !anyCoin && !c\.blocked && c\.kasSompi != null && c\.kasSompi <= KAS_KEPT_FOR_BUY;/);
  assert.match(swaps, /c\.kasSompi == null \? "-- KAS" : kasAmountLabel\(c\.kasSompi\)/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
