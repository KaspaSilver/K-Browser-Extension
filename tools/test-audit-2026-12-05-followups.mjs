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

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
