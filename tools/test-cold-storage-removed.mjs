// Cold Storage left the extension on 2026-12-07 (owner): it is in the K app. No dock tab, no Wallet
// square, no screens; the bell and .kachat names no longer read KasSigner addresses; Settings > Help
// & About has one row, "Cold Storage is in the K app", opening kdigitalfreedom.app/install. What it
// saved here - every wallet account's watch-only lists on both networks, their last balances, their
// quantum marks and the coin labels of the addresses they watched - is deleted once
// (wallet.removeColdStorageData, run as the popup starts); the Kaspa stays on the KasSigner.
// Run: node tools/test-cold-storage-removed.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const walletSource = read("src/wallet.js");
const slice = (text, from, to) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `missing ${from}`);
  const end = text.indexOf(to, start);
  assert.ok(end > start, `missing ${to}`);
  return text.slice(start, end);
};

/** removeColdStorageData over an in-memory chrome.storage.local, kpubs deriving `${kpub}-${i}`. */
function cleanup(store, { derive = (kpub, start, end) => Array.from({ length: end - start }, (_, i) => `kaspa:${kpub}${start + i}`) } = {}) {
  const code = slice(walletSource, "const COLD_STORAGE_KEY =", "export async function setUtxoLabel(");
  const labelKeys = slice(walletSource, "export function utxoLabelKeysFor(addresses)", "export async function utxoLabels(");
  const io = {
    getLocal: async (key) => store[key],
    setLocal: async (key, value) => { store[key] = value; },
    removeLocal: async (keys) => { for (const key of [].concat(keys)) delete store[key]; },
    localArea: { get: async () => ({ ...store }) },
    kpubAddresses: async (kpub, start, end) => derive(kpub, start, end),
    utxoLabelsKey: (address) => `kachat.utxoLabels.${address}`,
    reencodeAddress: (address, hrp) => address.replace(/^[a-z]+:/, `${hrp}:`),
  };
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(io), `${labelKeys.replace(/export /g, "")}\n${code.replace(/export /g, "")}; return removeColdStorageData;`)(...Object.values(io));
}

await check("the saved Cold Storage accounts, balances, marks and coin labels go, every account and both networks, once", async () => {
  const store = {
    "kachat.cold.acc1": [{ kpub: "ka", maxAddressIndex: 1, quantumAddresses: [{ address: "kaspa:qq" }] }],
    "kachat.cold.acc2.testnet": [{ kpub: "kb", maxAddressIndex: 0 }],
    "kachat.coldBalances.acc1": { "kaspa:ka0": "5" },
    "kachat.coldQuantumMarks.acc1.testnet": { used: [], spent: [] },
    "kachat.utxoLabels.kaspa:ka0": { "t:0": "savings" },
    "kachat.utxoLabels.kaspatest:ka0": { "t:1": "x" },
    "kachat.utxoLabels.kaspa:qq": { "t:2": "q" },
    "kachat.utxoLabels.kaspa:kb0": { "t:3": "y" },
    // what stays: the wallet's own records, and a label on an address the account itself uses
    "kachat.addresses.acc1": { main: "kaspa:main", spending: { 0: "kaspa:ka1" } },
    "kachat.utxoLabels.kaspa:ka1": { "t:4": "own" },
    "kachat.utxoLabels.kaspatest:ka1": { "t:5": "own, testnet" },
    "kachat.spending.acc1": { maxIndex: 0 },
    "kachat.portfolios.acc1": [],
  };
  const removeColdStorageData = cleanup(store);
  assert.equal(await removeColdStorageData(), false, "there was something to delete");
  assert.deepEqual(Object.keys(store).sort(), [
    "kachat.addresses.acc1", "kachat.coldStorageRemoved", "kachat.portfolios.acc1", "kachat.spending.acc1", "kachat.utxoLabels.kaspa:ka1", "kachat.utxoLabels.kaspatest:ka1",
  ]);
  assert.equal(store["kachat.coldStorageRemoved"], true);
  // once: a list written after (an old window) isn't looked at again
  store["kachat.cold.acc3"] = [];
  assert.equal(await removeColdStorageData(), true);
  assert.ok("kachat.cold.acc3" in store);
});

await check("an address that can't be worked out now deletes nothing, and the next open tries again", async () => {
  const store = { "kachat.cold.acc1": [{ kpub: "ka", maxAddressIndex: 0 }], "kachat.utxoLabels.kaspa:ka0": {} };
  const failing = cleanup(store, { derive: () => { throw new Error("no wasm"); } });
  assert.equal(await failing(), false);
  assert.ok("kachat.cold.acc1" in store && "kachat.utxoLabels.kaspa:ka0" in store);
  assert.ok(!("kachat.coldStorageRemoved" in store));
  assert.equal(await cleanup(store)(), false);
  assert.deepEqual(Object.keys(store), ["kachat.coldStorageRemoved"]);
});

await check("nothing saved: only the flag is written", async () => {
  const store = { "kachat.spending.acc1": {} };
  assert.equal(await cleanup(store)(), true);
  assert.deepEqual(Object.keys(store).sort(), ["kachat.coldStorageRemoved", "kachat.spending.acc1"]);
});

await check("the popup runs it as it starts; account deletion no longer reads Cold Storage", () => {
  const popup = read("src/popup.js");
  assert.match(popup, /wallet\.removeColdStorageData\(\)\.catch\(\(\) => \{\}\);/);
  assert.doesNotMatch(read("src/onboarding.js"), /kachat\.cold\.|coldUtxoLabelKeys/);
  assert.doesNotMatch(read("src/account-scope.js"), /"cold"|"coldBalances"/);
  assert.doesNotMatch(walletSource, /export async function (validateKpub|ksptEngine|coldUtxoLabelKeys)/);
});

await check("no Cold Storage tab, square, screens or KasSigner addresses", () => {
  for (const file of ["cold.js", "cold-send.js", "cold-common.js", "cold-quantum-state.js", "cold-reload.js", "cold.css"]) {
    assert.ok(!existsSync(new URL(`src/${file}`, root)), file);
  }
  const dock = read("src/dock.js");
  assert.match(dock, /const TABS = \[\["notifications", "Notifications"\], \["profile", "Wallet"\], \["kachat", "Usernames"\], \["settings", "Settings"\]\];/);
  assert.doesNotMatch(dock, /cold/);
  const popup = read("src/popup.js");
  assert.doesNotMatch(popup, /\.\/cold\.js|registerTab\("cold"|selectTab\("cold"\)|id: "cold"|coldWatchAddresses/);
  const names = read("src/kachat-names.js");
  assert.match(names, /kasSignerAddresses: \(\) => \[\],/);
  assert.doesNotMatch(names, /cold\.js/);
  assert.doesNotMatch(read("src/kachat-live.js"), /"kasSigner"/);
  assert.doesNotMatch(read("src/camera.js"), /onBinaryFrame/);
  assert.doesNotMatch(read("src/send-guards.js"), /coldRecipientMassError/);
  for (const file of ["src/popup.js", "src/kachat-names.js", "src/settings.js", "src/send.js", "src/manage.js"]) {
    assert.doesNotMatch(read(file), /from "\.\/cold|import\("\.\/cold/, file);
  }
});

await check("Help & About: one row, \"Cold Storage is in the K app\", opening the install page", () => {
  const settings = read("src/settings.js");
  assert.match(settings, /export const COLD_STORAGE_APP_URL = "https:\/\/www\.kdigitalfreedom\.app\/install\/";/);
  const help = slice(settings, "async function showHelpAndAbout(", "\n}\n");
  assert.match(help, /<a class="list-row" id="cold-storage-app" href="\$\{COLD_STORAGE_APP_URL\}" target="_blank" rel="noopener noreferrer"><span>Cold Storage is in the K app<\/span>\$\{ICONS\.chevron\}<\/a>/);
  assert.equal((settings.match(/Cold Storage is in the K app/g) || []).length, 2, "the row, and the file's outline");
});

console.log(`\ncold storage removed: ${passed} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.error(`FAIL ${f}\n`); process.exit(1); }
