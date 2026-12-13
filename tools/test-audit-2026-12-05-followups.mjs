// The audit of 2026-12-05, the two fixes that span areas: Sign Message's key is checked against the
// address on screen at signing (K3), and a Swap deposit's send reads the saved order again at the
// swipe, so a deposit another window paid meanwhile isn't paid twice (S2).
// Run: node tools/test-audit-2026-12-05-followups.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sourceChangedError } from "../src/send-guards.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

check("K3: Sign Message signs only with the key of the address on screen", () => {
  const wallet = read("src/wallet.js");
  assert.match(wallet, /export async function signMessage\(accountId, message, \{ address = null \} = \{\}\) \{/);
  assert.match(wallet, /const from = await sourceWallet\(\{ kind: "main", accountId \}, address \? \{ address, accountId \} : null\);/);
  assert.match(read("src/approve.js"), /wallet\.signMessage\(connection\.accountId, message, \{ address: connection\.address \}\)/);
  // the rule sourceWallet applies: another address is refused
  assert.ok(sourceChangedError({ address: "kaspa:qshown", accountId: "a1" }, { address: "kaspa:qother", accountId: "a1" }));
  assert.equal(sourceChangedError({ address: "kaspa:qshown", accountId: "a1" }, { address: "KASPA:QSHOWN", accountId: "a1" }), null);
});

check("S2: a Swap deposit's send asks the saved order again right before it sends", () => {
  const send = read("src/send.js");
  assert.match(send, /const refused = opts\.beforeSend \? await opts\.beforeSend\(\) : null;\n\s+if \(refused\) throw new Error\(String\(refused\)\);\n\s+let result;/);
  const swaps = read("src/swaps.js");
  assert.match(swaps, /beforeSend: async \(\) => \{\n\s+const saved = readSwapHistory\(main\)\.find\(\(x\) => x\.id === id\);\n\s+return !saved \|\| saved\.kasSendTxId \|\| saved\.kasSendUnconfirmed \?/);
});

check("D5: a quantum-safe send's folded change is paid once, whatever the speed (K-Desktop 8b1b75c)", () => {
  const send = read("src/send.js");
  // audit 2026-12-13 money M1: folded, the least is everything not sent (floor fee + folded change),
  // not the Normal fee plus the folded change, which counted the change twice
  assert.match(send, /return folded > 0 \? Math\.max\(state\.base\.policyKas, \(Number\(state\.base\.sdkBaseKas\) \|\| 0\) \+ folded\) : state\.base\.policyKas;/);
  assert.match(send, /const least = leastFeeKas\(\);/);
  assert.match(send, /return state\.base \? Math\.max\(state\.base\.policyKas \* tierMultiplier\(\), least\) : null;/);
  assert.match(read("src/wallet.js"), /foldedKas: Number\(detail\.foldedChangeKas\) \|\| 0 \};/);
  // the rule, worked through: Normal 0.0002 (floor 0.000002) with 0.0013 folded pays the 0.001302 not
  // sent, at Normal and at Fast (2x); nothing folded, the speed as before
  const total = (policy, floor, folded, mult) => Math.max(policy * mult, folded > 0 ? Math.max(policy, floor + folded) : policy);
  assert.equal(total(0.0002, 0.000002, 0.0013, 1).toFixed(8), "0.00130200");
  assert.equal(total(0.0002, 0.000002, 0.0013, 2).toFixed(8), "0.00130200");
  assert.equal(total(0.0002, 0.000002, 0, 5).toFixed(8), "0.00100000", "nothing folded: the speed as before");
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
