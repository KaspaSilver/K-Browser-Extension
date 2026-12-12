// K iOS 4ae506da, 95e4fc40 (K-Desktop 12ff9d5, 2db383c): Receive asks first - Kaspa (a fresh
// quantum-resistant address, its own pointer, shown at once) or kUSDT (a fresh regular one) - then
// that QR with Back to the choice; the Chatting Address isn't a choice. Kaspa Gift isn't in the
// extension. Account Name already saves only to the account it was opened for, and Send's amount
// already asks for a fresh price as it opens.
// Run: node tools/test-ios-4ae506da.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules, settle } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
const calls = [];
const fake = {
  quantum: { accountId: "acc", index: 1_000_000_004, address: "kaspa:qquantumfour", label: "Address #4" },
  regular: { accountId: "acc", index: 7, address: "kaspa:qregularseven", label: "Address #7", revealed: false },
  handOut: { status: "handedOut", address: "kaspa:qquantumfour", index: 1_000_000_004 },
};
stubModules(root, {
  "src/wallet.js": {
    FRESH_SLOT_PURPOSE: { receive: "receive" },
    freshQuantumReceive: async () => { calls.push("freshQuantumReceive"); return fake.quantum && { ...fake.quantum }; },
    handOutQuantumReceive: async (picked) => { calls.push(`handOutQuantumReceive:${picked.address}`); return fake.handOut; },
    freshReceive: async (opts) => { calls.push(`freshReceive:${JSON.stringify(opts)}`); return { ...fake.regular }; },
    revealReceive: async (picked) => { calls.push(`revealReceive:${picked.address}`); picked.revealed = true; return true; },
    releaseFreshSlot: (purpose) => { calls.push(`release:${purpose}`); },
    balancesFor: async (list) => Object.fromEntries(list.map((a) => [a, 0n])),
  },
  "src/bell.js": { noteFreshAddress: (main, address) => { calls.push(`bell:${address}`); } },
  "shared/engine/qr.js": { drawKaspaQr: async () => {} },
  "src/vault.js": {},
});
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const { showReceive } = await import("../src/receive-screen.js");
const { RECEIVE_CHOICES, RECEIVE_TEXT } = await import("../src/receive-waiting.js");
const app = document.querySelector("#app");
const text = () => app.textContent.replace(/\s+/g, " ");
const choose = (id) => app.querySelector(`[data-start-choice="${id}"]`).click();

await check("Receive asks first: Kaspa (quantum-resistant, Kaspa only) or kUSDT (regular); no Chatting Address", () => {
  calls.length = 0;
  showReceive({ accountId: "acc", main: "kaspa:qmain", onClose: () => calls.push("closed") });
  assert.match(text(), /What do you want to receive\?/);
  assert.deepEqual([...app.querySelectorAll("[data-start-choice]")].map((b) => b.dataset.startChoice), ["kaspa", "kusdt"]);
  assert.match(text(), /A fresh quantum-resistant address, for Kaspa only\./);
  assert.match(text(), /A fresh regular address, for kUSDT and Kaspa\./);
  assert.doesNotMatch(text(), /Chatting Address/);
  assert.equal(app.querySelector("#rcv-back"), null, "no Back on the choice");
  assert.deepEqual(calls, [], "nothing worked out before a choice");
  assert.equal(RECEIVE_CHOICES.length, 2);
});

await check("Kaspa: its address at once, handed out after a second on screen, with the quantum notes", async () => {
  calls.length = 0;
  choose("kaspa");
  await settle();
  assert.match(text(), /kaspa:qquantumfour/);
  assert.match(text(), /quantum-resistant address: its key stays hidden until it spends/);
  assert.match(text(), /Only Kaspa can be sent here\./);
  assert.ok(app.querySelector("#rcv-back"), "Back to the choice");
  assert.deepEqual(calls, ["freshQuantumReceive"]);
  await settle(1100);
  assert.deepEqual(calls, ["freshQuantumReceive", "handOutQuantumReceive:kaspa:qquantumfour", "bell:kaspa:qquantumfour"]);
});

await check("Back before a second hands out nothing; kUSDT is the regular address, held then revealed", async () => {
  calls.length = 0;
  app.querySelector("#rcv-back").click();
  assert.match(text(), /What do you want to receive\?/);
  choose("kaspa");
  await settle(50);
  app.querySelector("#rcv-back").click();
  await settle(1100);
  assert.ok(!calls.some((c) => c.startsWith("handOut")), "left in time: nothing handed out");
  calls.length = 0;
  choose("kusdt");
  await settle();
  assert.match(text(), /kaspa:qregularseven/);
  assert.match(text(), /Kaspa, and kUSDT on Kaspa, can be sent here\./);
  assert.ok(calls.includes('freshReceive:{"reveal":false}'));
  await settle(1100);
  assert.ok(calls.includes("revealReceive:kaspa:qregularseven"));
  assert.ok(calls.includes("bell:kaspa:qregularseven"));
  calls.length = 0;
  app.querySelector("#rcv-back").click();
  assert.ok(calls.includes("release:receive"), "kUSDT's held slot is let go on Back");
});

await check("Kaspa: another address handed out in its place changes the QR; one lost leaves the screen, with Try Again", async () => {
  fake.handOut = { status: "handedOut", address: "kaspa:qquantumfive", index: 1_000_000_005 };
  choose("kaspa");
  await settle(1150);
  assert.match(text(), /kaspa:qquantumfive/);
  assert.doesNotMatch(text(), /kaspa:qquantumfour/);
  app.querySelector("#rcv-back").click();
  fake.handOut = { status: "shownLost" };
  choose("kaspa");
  await settle(1150);
  assert.doesNotMatch(text(), /kaspa:qquantumfour/, "never left to be scanned");
  assert.match(text(), new RegExp(RECEIVE_TEXT.kaspaFailed.replace(/[.?]/g, "\\$&")));
  fake.handOut = { status: "handedOut", address: "kaspa:qquantumfour", index: 1_000_000_004 };
  app.querySelector("#rcv-retry").click();
  await settle();
  assert.match(text(), /kaspa:qquantumfour/);
  calls.length = 0;
  app.querySelector("#rcv-done").click();
  assert.ok(calls.includes("closed"));
});

await check("wallet.js: Receive > Kaspa's own pointer, shown at once from what's known, handed out under the change lock", () => {
  const wallet = read("src/wallet.js");
  assert.match(wallet, /quantumReceiveIndex: Number\.isInteger\(next\.quantumReceiveIndex\) && isQuantumIndex\(next\.quantumReceiveIndex\)/, "kept in the spending record");
  const fresh = wallet.slice(wallet.indexOf("export async function freshQuantumReceive"), wallet.indexOf("export async function warmQuantumReceive"));
  // Rule 1 asks nothing of the network
  const rule1 = fresh.slice(fresh.indexOf("const pointer"), fresh.indexOf("const warm"));
  assert.doesNotMatch(rule1, /addressUsedOrFunded|addressUsed\(/);
  assert.match(rule1, /quantumKnownUsed/);
  assert.match(fresh, /verifiedFreshQuantumSlot\(account\)/, "else a fresh slot checked on chain");
  const handOut = wallet.slice(wallet.indexOf("export async function handOutQuantumReceive"), wallet.indexOf("/** freshReceive's address alone. */"));
  assert.match(handOut, /locks\.request\(`kapay-fresh-slot-\$\{accountId\}`, handOut\)/, "the lock a send's change claims with");
  assert.match(handOut, /quantumReceiveIndex: chosen\.index,\n\s+receiveHandedOut: \[\.\.\.now\.receiveHandedOut, chosen\.index\]/);
  assert.match(handOut, /\.\.\.quantumEndPatch\(now, chosen\.index\)/, "watched, hidden until paid");
  // a change slot given back never takes Receive > Kaspa's
  assert.match(wallet, /state\.quantumReceiveIndex === fresh\.index\) return false;/);
  assert.match(read("src/popup.js"), /wallet\.warmQuantumReceive\(\);/);
});

await check("Account Name saves to the account it opened for; Send's amount asks for a fresh price", () => {
  const settings = read("src/settings.js");
  assert.match(settings, /if \(name && name !== account\.name\) await vault\.renameAccount\(account\.id, name\)/);
  assert.match(read("src/send.js"), /wallet\.price\(currency\)\.then\(\(p\) => \{ state\.price = p; paint\(\); \}\)/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
