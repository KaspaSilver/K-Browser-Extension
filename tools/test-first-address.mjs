// Manage Addresses starts with just the Chatting Address (K iOS 5.6 47463893 hideFirstAddressOnce): Address #1 off the
// list once per account, back once it holds something, and the first one given out only where nobody can have seen it.
// Through the real src/wallet.js against a pretend node.
// Run: node tools/test-first-address.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";
import { createFakeNode } from "./fake-node.mjs";

const root = new URL("..", import.meta.url);
installPage();
delete globalThis.window; delete globalThis.document;
const kaspa = await import("../shared/kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(new URL("../shared/kaspa/kaspa_bg.wasm", import.meta.url)) });
const node = createFakeNode(kaspa);
const phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
let active = { id: "made", mnemonic: phrase, passphrase: "", family: "kaspaStandard", identityIndex: 0 };
const accounts = { made: active, old: { ...active, id: "old", passphrase: "x" }, named: { ...active, id: "named", passphrase: "y" }, funded: { ...active, id: "funded", passphrase: "z" } };
stubModules(root, {
  "src/vault.js": { activeAccountSecrets: async () => active, accountSecretsById: async (id) => accounts[id], readAccounts: async () => ({ activeAccountId: active.id, accounts: Object.values(accounts) }) },
  "shared/engine/rpc.js": { keepRest: true, createRpc: async () => node, disconnectRpc: async () => {}, knownPublicNodes: () => [] },
  "shared/engine/wasm-loader.js": { loadKaspaModule: async () => kaspa },
});
globalThis.fetch = async (url) => (String(url).includes("transactions-count") ? new Response('{"total":0}') : new Response("[]", { status: 404 }));
const wallet = await import("../src/wallet.js");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const use = async (id) => { active = accounts[id]; await wallet.deriveAddresses(); };
const shown = async () => (await wallet.spendingList()).rows.filter((r) => !r.hidden).map((r) => r.index);

await check("made here: hidden once, then the first regular address it gives out, shown for good", async () => {
  await use("made");
  await wallet.noteMadeHere("made");
  assert.equal(await wallet.hideFirstAddressOnce("made"), true);
  assert.deepEqual(await shown(), []);
  assert.equal(await wallet.hideFirstAddressOnce("made"), false, "once per account");
  assert.equal(await wallet.generateRegularSpendingAddress(), 0);
  assert.deepEqual(await shown(), [0]);
  assert.equal(await wallet.generateRegularSpendingAddress(), 1);
  assert.equal(await wallet.hideFirstAddressOnce("made"), false);
  assert.deepEqual(await shown(), [0, 1]);
});

await check("an older or imported account: hidden, never given out, back once Kaspa lands on it", async () => {
  await use("old");
  assert.equal(await wallet.hideFirstAddressOnce("old"), true);
  assert.equal(await wallet.generateRegularSpendingAddress(), 1, "it may have been shared before");
  const first = (await wallet.cachedAddresses("old")).spending[0];
  node.fund(first, 5e8);
  assert.deepEqual(await shown(), [0, 1]);
});

await check("left alone when it's named, or known to hold Kaspa", async () => {
  await use("named");
  await wallet.setSpendingLabel(0, "Rent");
  assert.equal(await wallet.hideFirstAddressOnce("named"), false);
  assert.deepEqual(await shown(), [0]);
  await use("funded");
  await wallet.noteBalances("funded", { main: 0n, spending: { 0: 7n } });
  assert.equal(await wallet.hideFirstAddressOnce("funded"), false);
});

await check("one the person hid stays hidden", async () => {
  await use("named");
  await wallet.setSpendingHidden(0, true);
  node.fund((await wallet.cachedAddresses("named")).spending[0], 5e8);
  assert.deepEqual(await shown(), []);
});

console.log(`\n${passed} passed`);
if (failures.length) console.error(`${failures.length} failed:\n${failures.join("\n\n")}`);
process.exit(failures.length ? 1 : 0);
