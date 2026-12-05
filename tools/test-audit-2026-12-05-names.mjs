// Audit 2026-12-05, .kachat names (U1-U8): the pure checks in src/kachat-resolve.js against fake
// registries, the rest by the source. Run: node tools/test-audit-2026-12-05-names.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveHeldChecked, confirmLiveOnChain, sourceKindOf, labelResolvingTo, mayAutoWithdraw } from "../src/kachat-resolve.js";
import { NameInfo, addressOf } from "../shared/engine/kachat-names/registry-state.js";
import { key as nameKey, hex } from "../shared/engine/kachat-names/codec.js";
import { Stage } from "../shared/engine/kachat-names/actions.js";

let passed = 0;
async function check(name, fn) { await fn(); passed += 1; console.log(`ok - ${name}`); }
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
/** The text of `start` up to the first `end` after it. */
function between(text, start, end) {
  const i = text.indexOf(start);
  assert.ok(i >= 0, `missing: ${start}`);
  const j = text.indexOf(end, i + start.length);
  assert.ok(j >= 0, `missing after ${start}: ${end}`);
  return text.slice(i, j + end.length);
}

const genuine = new Uint8Array(32).fill(0x11);
const attacker = new Uint8Array(32).fill(0x66);
const txA = new Uint8Array(32).fill(0xaa);
const txB = new Uint8Array(32).fill(0xbb);
const now = 1_800_000_000_000n;
const day = 86_400_000n;

function record(name, owner, { txid = txA, index = 0 } = {}) {
  return new NameInfo({ name, key: nameKey(name), owner, expiresAt: now + 365n * day, periodStart: now - day, outpoint: { txid, index } });
}
/** A walked name as RegistryState tracks it: hex fields. */
const tracked = (name, owner, { txid = txA, index = 0 } = {}) => ({ name, owner: hex(owner), txid: hex(txid), index });

/** A registry whose `lookup` answers `answer`, optionally switching source while it does. */
function fakeRegistry({ kind = "indexer", answer, flipTo = null, walked = null } = {}) {
  const calls = [];
  return {
    calls,
    source: { kind },
    graceMs: 30n * day,
    _nowMs: () => now,
    chainState: { name: () => walked },
    async refreshIfStale() { calls.push("refresh"); },
    async lookup(name) {
      calls.push("lookup");
      if (flipTo) this.source = { kind: flipTo };
      return answer ? { kind: "registered", name, info: answer } : { kind: "free", name, gap: null };
    },
    async confirmOnChain(n) {
      calls.push("confirm");
      if (hex(n.owner) !== hex(genuine)) throw new Error("no such record on the chain");
    },
  };
}
const service = (seen) => ({
  loadManifest: async () => ({ name: "template" }),
  liveRegistryUtxo: async (args) => { seen.push(args); return { entry: {} }; },
});
const scriptOf = (m, n) => `${m.name}:${n.name}`;

// --- U1 ------------------------------------------------------------------------------------

await check("U1: an indexer answer checked after the source flipped to the chain fails the lookup", async () => {
  const seen = [];
  // the indexer answers with its own owner; the chain copy tracks the genuine record
  const reg = fakeRegistry({ kind: "indexer", answer: record("alice", attacker), flipTo: "chain", walked: tracked("alice", genuine) });
  await assert.rejects(resolveHeldChecked(reg, "alice", service(seen)), /source changed/);
  assert.deepEqual(seen, []);
  assert.ok(!reg.calls.includes("confirm"));
});
await check("U1: the chain branch refuses an owner that isn't the tracked record's", async () => {
  const seen = [];
  const reg = fakeRegistry({ kind: "chain", walked: tracked("alice", genuine) });
  await assert.rejects(confirmLiveOnChain(reg, record("alice", attacker), service(seen), { scriptOf, sourceKind: "chain" }), /chain copy tracks/);
  // even without a noted source
  await assert.rejects(confirmLiveOnChain(reg, record("alice", attacker), service(seen), { scriptOf }), /chain copy tracks/);
  assert.deepEqual(seen, []);
});
await check("U1: the chain branch refuses an outpoint that isn't the tracked record's", async () => {
  const seen = [];
  const reg = fakeRegistry({ kind: "chain", walked: tracked("alice", genuine) });
  await assert.rejects(confirmLiveOnChain(reg, record("alice", genuine, { txid: txB }), service(seen), { scriptOf }), /chain copy tracks/);
  await assert.rejects(confirmLiveOnChain(reg, record("alice", genuine, { index: 1 }), service(seen), { scriptOf }), /chain copy tracks/);
  assert.deepEqual(seen, []);
});
await check("U1: the chain copy's own record still resolves, checked live at its outpoint", async () => {
  const seen = [];
  const info = record("alice", genuine);
  const reg = fakeRegistry({ kind: "chain", answer: info, walked: tracked("alice", genuine) });
  await confirmLiveOnChain(reg, info, service(seen), { scriptOf, sourceKind: "chain" });
  assert.deepEqual(seen, [{ script: "template:alice", outpoint: info.outpoint }]);
  // a tracked name without an outpoint is held to its owner alone
  const noOutpoint = fakeRegistry({ kind: "chain", walked: { name: "alice", owner: hex(genuine) } });
  await confirmLiveOnChain(noOutpoint, record("alice", genuine, { txid: txB }), service(seen), { scriptOf, sourceKind: "chain" });
});
await check("U1: an indexer answer with the source unchanged goes through the engine's check", async () => {
  const reg = fakeRegistry({ kind: "indexer", answer: record("alice", genuine) });
  assert.equal(await resolveHeldChecked(reg, "alice", service([])), addressOf(genuine));
  assert.deepEqual(reg.calls, ["refresh", "lookup", "confirm"]);
  const flipped = fakeRegistry({ kind: "chain", answer: record("alice", genuine), flipTo: "indexer" });
  await assert.rejects(resolveHeldChecked(flipped, "alice", service([])), /source changed/);
});
await check("U1: sourceKindOf, and the payment request's seal notes the source before its lookup", () => {
  assert.equal(sourceKindOf({ source: { kind: "chain" } }), "chain");
  assert.equal(sourceKindOf({ source: null }), null);
  assert.equal(sourceKindOf(null), null);
  const fn = between(read("src/names.js"), "export async function requesterName", "\n}\n");
  assert.match(fn, /const sourceKind = sourceKindOf\(registry\);\n\s+const found = await registry\.lookup\(label\);/);
  assert.match(fn, /confirmLiveOnChain\(registry, info, kachatService\(\), \{ sourceKind \}\)/);
});

// --- U2 ------------------------------------------------------------------------------------

await check("U2: a label shows only when the name resolves back to that address", async () => {
  const reg = fakeRegistry({ kind: "indexer", answer: record("alice", genuine) });
  assert.equal(await labelResolvingTo(reg, "alice", addressOf(attacker), service([])), null);
  assert.equal(await labelResolvingTo(reg, "alice", addressOf(genuine).toUpperCase(), service([])), "alice");
  assert.equal(await labelResolvingTo(reg, "not a name!", addressOf(genuine), service([])), null);
  assert.equal(await labelResolvingTo(reg, null, addressOf(genuine), service([])), null);
  // the indexer's record isn't on chain: no label
  const lying = fakeRegistry({ kind: "indexer", answer: record("alice", attacker) });
  await assert.rejects(labelResolvingTo(lying, "alice", addressOf(attacker), service([])));
});
await check("U2: the Send Review and the Owner card use the checked label", () => {
  const names = read("src/kachat-names.js");
  const fn = between(names, "export async function kachatLabelOf", "\n}\n");
  assert.match(fn, /labelResolvingTo\(reg, label, key, kachatService\(\)\)/);
  assert.doesNotMatch(fn, /return \(await reg\.identity\(address\)\)\?\.label/);
  assert.match(read("src/review-party.js"), /kachatLabelOf\(key\)\.then/);
  const live = read("src/kachat-live.js");
  assert.match(live, /state\.ownerLabel = await kachatLabelOf\(owner\);/);
  assert.doesNotMatch(live, /state\.ownerLabel = \(await reg\.identity/);
});

// --- U3 ------------------------------------------------------------------------------------

const live = read("src/kachat-live.js");
await check("U3: Remove is offered only for a failed claim whose commit never landed", () => {
  const src = between(live, "export function commitNeverLanded(r) {", "\n}\n").replace(/^export /, "");
  const commitNeverLanded = new Function("Stage", `${src}\nreturn commitNeverLanded;`)(Stage);
  const failed = { stage: Stage.failed, commitDaa: null, registerTxId: null, registerTxIds: null, reclaimTxId: null, cancelTxId: null };
  assert.equal(commitNeverLanded(failed), true);
  assert.equal(commitNeverLanded({ ...failed, commitDaa: 123 }), false);
  assert.equal(commitNeverLanded({ ...failed, stage: Stage.taken }), false);
  assert.equal(commitNeverLanded({ ...failed, stage: Stage.waiting }), false);
  assert.equal(commitNeverLanded({ ...failed, registerTxIds: ["ab"] }), false);
  assert.equal(commitNeverLanded({ ...failed, registerTxId: "ab" }), false);
  assert.equal(commitNeverLanded({ ...failed, reclaimTxId: "ab" }), false);
  assert.equal(commitNeverLanded({ ...failed, cancelTxId: "ab" }), false);
  const card = between(live, "else if (r.stage === Stage.failed) {", "</div>`;");
  assert.match(card, /commitNeverLanded\(r\)\s*\? `<button[^`]*data-reg-remove=/);
});
await check("U3: Remove goes through the engine's removeUnlandedClaim, which asks the network for certain first", () => {
  const bind = between(live, 'container.querySelectorAll("[data-reg-remove]")', "\n  }\n");
  assert.match(bind, /if \(r && commitNeverLanded\(r\) && !\(await rt\.actions\.removeUnlandedClaim\(id\)\)\) \{\s*throw new Error\(/);
  assert.doesNotMatch(bind, /localStorage|actions\.dismiss|_inMempool/);
  // the engine's own rule (K-Desktop 8b1b75c): failed only, the commit gone, every send of it a definite "not in the mempool"
  const engine = read("shared/engine/kachat-names/actions.js");
  assert.match(engine, /async removeUnlandedClaim\(p\) \{[\s\S]*if \(found\.kind !== "gone"\) return false;[\s\S]*if \(\(await this\._inMempoolAnswer\(tx\)\) !== false\) return false;/);
});

// --- U4 ------------------------------------------------------------------------------------

await check("U4: the account confirmed is the one that signs", () => {
  assert.match(read("src/kachat-names.js"), /export function kachatBoundAddress\(\) \{ return boundAddress; \}/);
  const helper = between(live, "async function runtimeFor(payer, open = runtime) {", "\n}\n");
  assert.match(helper, /if \(!payer \|\| rt\?\.engine\?\.address !== payer\) throw new Error\(ACCOUNT_CHANGED\)/);
  const claim = between(live, "  async function start() {", "\n  }\n");
  assert.ok(claim.indexOf("const payer = kachatBoundAddress();") < claim.indexOf("confirmPassword()"));
  assert.match(claim, /await rt\.registry\.refresh\(\);[\s\S]*await runtimeFor\(payer\);\s*commitTxId = await rt\.actions\.startRegistration\(\{[^}]*wallet: payer \}\)/);
  const send = between(live, "  async function confirm() {", "\n  }\n");
  assert.ok(send.indexOf("const payer = kachatBoundAddress();") < send.indexOf("confirmPassword()"));
  assert.match(send, /const actions = \(await runtimeFor\(payer\)\)\.actions;\s*(\/\/[^\n]*\n\s*)*const id = await actions\.perform\([^)]*wallet: payer \}\)/);
  const profile = between(live, "  async function save() {", "\n  }\n");
  assert.match(profile, /await runtimeFor\(payer, kachatProfiles\)\)\.actions\.saveProfile/);
});

// --- U5 / U6 -------------------------------------------------------------------------------

await check("U5: the wallet's names are filed only under the account they were read for", () => {
  const tab = between(live, "export function liveDomainsTab(", "\n}\n");
  assert.match(tab, /const boundHere = \(\) => kachatBoundAddress\(\) === String\(address\)\.toLowerCase\(\);/);
  assert.match(tab, /own = await actions\.ownNamesAndOffers\(\{ heldOnly: true \}\);\s*if \(!boundHere\(\)\) \{ own = null; switched = true; throw/);
  assert.match(tab, /if \(!forAddress && !switched\) \{/);
  const cache = read("src/kachat-owned-cache.js");
  assert.match(cache, /const boundHere = kachatBoundAddress\(\) === String\(address\)\.toLowerCase\(\);\s*if \(now\?\.loaded && boundHere &&/);
});
await check("U6: saved names don't drop as lapsed before the manifest gives the grace period", () => {
  const fn = between(read("src/kachat-owned-cache.js"), "function withoutLapsed(names) {", "\n}\n");
  assert.match(fn, /kachatRegistry\(\)\?\.manifest\?\.params\?\.graceMs;\s*if \(graceMs == null\) return names;/);
});

// --- U7 / U8 -------------------------------------------------------------------------------

await check("U7: a name in grace says it still resolves", () => {
  assert.doesNotMatch(live, /It no longer resolves/);
  assert.match(live, /Expired\. It still resolves to its owner, who can renew it until the grace period ends; then anyone can claim it\./);
});
await check("U8: offers are withdrawn by themselves only on a current chain copy's answer", () => {
  const walked = { source: { kind: "chain" }, lastError: null, refreshedAt: 1_000_000, lastWalk: { rounds: 3, unresolved: [] } };
  assert.equal(mayAutoWithdraw(walked, 1_000_000 + 1000), true);
  assert.equal(mayAutoWithdraw(walked, 1_000_000 + 120_000), false);
  assert.equal(mayAutoWithdraw({ source: { kind: "indexer", base: "x" } }), false);
  assert.equal(mayAutoWithdraw(null), false);
  const calls = live.match(/^.*withdrawDeclinedOffers\(.*$/gm) || [];
  assert.equal(calls.length, 2);
  for (const line of calls) assert.match(line, /if \(mayAutoWithdraw\(reg\)\) await actions\.withdrawDeclinedOffers/);
});

console.log(`${passed} passed`);
