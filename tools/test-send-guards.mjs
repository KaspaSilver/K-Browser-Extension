// What a send checks before it's built (src/send-guards.js): the reviewed source against the key the
// vault gives now, the Max pin against what the review shows, Cold Storage's no-change recipient
// output against the storage-mass budget. Run: node tools/test-send-guards.mjs
import assert from "node:assert/strict";
import {
  SOURCE_CHANGED, SOURCE_CHANGED_MESSAGE, sourceChangedError, selectionKey, maxPinCurrent,
} from "../src/send-guards.js";

let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }

const A = "kaspa:qpaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "kaspa:qpbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

check("the reviewed address and the derived key's address agree: no error", () => {
  assert.equal(sourceChangedError({ address: A }, { address: A, accountId: "1" }), null);
  assert.equal(sourceChangedError({ address: A.toUpperCase() }, { address: A, accountId: "1" }), null);
  assert.equal(sourceChangedError({ address: ` ${A} `, accountId: "1" }, { address: A, accountId: "1" }), null);
});
check("nothing reviewed (an older caller): no check", () => {
  assert.equal(sourceChangedError(null, { address: A }), null);
  assert.equal(sourceChangedError({ address: null, accountId: null }, { address: A, accountId: "1" }), null);
});
check("another account's key (switched in another window) is refused", () => {
  const error = sourceChangedError({ address: A }, { address: B, accountId: "2" });
  assert.equal(error.code, SOURCE_CHANGED);
  assert.equal(error.message, SOURCE_CHANGED_MESSAGE);
  assert.equal(sourceChangedError({ address: A, accountId: "1" }, { address: A, accountId: "2" }).code, SOURCE_CHANGED);
  assert.equal(sourceChangedError({ accountId: "1" }, { address: A, accountId: "2" }).code, SOURCE_CHANGED);
});

check("coin picks compare in any order; Automatic is the empty key", () => {
  assert.equal(selectionKey(null), "");
  assert.equal(selectionKey(new Set(["b:1", "a:0"])), selectionKey(["a:0", "b:1"]));
});
check("a Max pin holds only for the address, fee and coin pick it was worked out for", () => {
  const pin = { outpoints: ["a:0", "b:1"], amountSompi: 99_000n, sourceAddress: A, totalFeeSompi: 1_000n, selectionKey: "" };
  assert.equal(maxPinCurrent(pin, { sourceAddress: A, totalFeeSompi: 1_000n, selection: null }), true);
  assert.equal(maxPinCurrent(pin, { sourceAddress: B, totalFeeSompi: 1_000n, selection: null }), false);
  assert.equal(maxPinCurrent(pin, { sourceAddress: A, totalFeeSompi: 2_000n, selection: null }), false);
  assert.equal(maxPinCurrent(pin, { sourceAddress: A, totalFeeSompi: 1_000n, selection: ["a:0"] }), false);
  assert.equal(maxPinCurrent(null, { sourceAddress: A, totalFeeSompi: 1_000n, selection: null }), false);
  assert.equal(maxPinCurrent({ ...pin, outpoints: null }, { sourceAddress: A, totalFeeSompi: 1_000n, selection: null }), false);
});
console.log(`\n${passed} passed`);
