// K iOS 1c54aa68 (K-Desktop 2fa2cec, 6d882f8): the seven audits' wallet fixes. A typed fee past 1 KAS
// asks "Use a High Fee?"; Delete Account shows the account's Total Balance; the usernames list's failed
// read has Try Again; Swap's Other Cryptos never hands ChangeNOW a kaspatest: address, and Buy with
// Crypto is mainnet only; a send the SDK refuses for its storage mass picks its coins as K iPhone does
// (the engine, shared/ from K-Desktop). Chats, gifts, rooms, Posts, Kaspa Hub, Nextcloud and Cold
// Storage aren't in the extension.
// Run: node tools/test-ios-1c54aa68.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules, settle } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, {
  "src/wallet.js": { formatKas: (sompi, decimals = 4) => (Number(sompi) / 1e8).toFixed(decimals).replace(/\.?0+$/, "") },
  "src/vault.js": {},
});
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const steps = await import("../src/send-steps.js");
const { showDeleteAccountSheet } = await import("../src/delete-account.js");
const { changeNowKaspaAddressesAllowed, SWAP_GUARD_TEXT } = await import("../src/swap-sell-from.js");

const panelTitle = () => document.querySelector(".action-panel")?.textContent || "";
const panelRow = (title) => [...document.querySelectorAll(".action-panel .action-row")].find((row) => row.textContent.includes(title));

await check("Fee editor: a typed fee past 1 KAS asks Use a High Fee? first; Use It confirms it", async () => {
  assert.equal(steps.HIGH_FEE_SOMPI, 100_000_000n);
  const confirmed = [];
  steps.showFeeEditor({ feeSompi: 250_000_000n, onConfirm: (sompi) => confirmed.push(sompi), onCancel: () => {} });
  document.querySelector("#ss-continue").click();
  await settle();
  assert.deepEqual(confirmed, [], "nothing is applied before the answer");
  assert.match(panelTitle(), /Use a High Fee\?/);
  assert.match(panelTitle(), /This is much more than the network needs\./);
  panelRow("Use It").click();
  await settle(400);
  assert.deepEqual(confirmed, [250_000_000n]);
});

await check("Fee editor: Cancel stays on the editor with nothing applied; 1 KAS or less never asks", async () => {
  const confirmed = [];
  steps.showFeeEditor({ feeSompi: 300_000_000n, onConfirm: (sompi) => confirmed.push(sompi), onCancel: () => {} });
  document.querySelector("#ss-continue").click();
  await settle();
  panelRow("Cancel").click();
  await settle(400);
  assert.deepEqual(confirmed, []);
  assert.ok(document.querySelector("#ss-continue"), "the editor is still up");
  steps.showFeeEditor({ feeSompi: 100_000_000n, onConfirm: (sompi) => confirmed.push(sompi), onCancel: () => {} });
  document.querySelector("#ss-continue").click();
  await settle();
  assert.deepEqual(confirmed, [100_000_000n], "exactly 1 KAS goes straight through");
  assert.ok(!/Use a High Fee/.test(panelTitle()));
});

await check("Delete Account: the Total Balance card spins, then shows the amount; null is Couldn't check", async () => {
  let answer;
  showDeleteAccountSheet({ confirmSubtitle: "x", total: new Promise((resolve) => { answer = resolve; }), onConfirm: () => {} });
  const card = document.querySelector("[data-delete-total]");
  assert.ok(card, "the card shows");
  assert.match(card.textContent, /Total Balance/);
  assert.ok(card.querySelector(".spinner"), "a spinner while it reads");
  answer(1_234_500_000_00n);
  await settle();
  assert.match(card.querySelector("[data-delete-total-value]").textContent, /^1234\.5 KAS$/);
  assert.ok(!card.classList.contains("empty"));

  showDeleteAccountSheet({ confirmSubtitle: "x", total: Promise.resolve(null), onConfirm: () => {} });
  await settle();
  const unknown = document.querySelector("[data-delete-total]");
  assert.equal(unknown.querySelector("[data-delete-total-value]").textContent, "Couldn't check");
  assert.ok(unknown.classList.contains("unknown"));

  showDeleteAccountSheet({ confirmSubtitle: "x", total: Promise.resolve(0n), onConfirm: () => {} });
  await settle();
  assert.ok(document.querySelector("[data-delete-total]").classList.contains("empty"), "0 KAS is dimmed, not hidden");

  showDeleteAccountSheet({ confirmSubtitle: "x", onConfirm: () => {} });
  assert.equal(document.querySelector("[data-delete-total]"), null, "no read, no card");
});

await check("Delete Account: both warnings read the total; the backup hint points at Settings' banner", () => {
  assert.match(read("src/settings.js"), /total: wallet\.accountTotalSompi\(account\.id, main\)/);
  assert.match(read("src/onboarding.js"), /total: address \? wallet\.accountTotalSompi\(account\.id, address\) : null/);
  assert.match(read("src/delete-account.js"), /sign in to it and use the backup banner at the top of Settings\./);
  const wallet = read("src/wallet.js");
  const body = wallet.slice(wallet.indexOf("export async function accountTotalSompi"), wallet.indexOf("async function activeState()"));
  // the chatting address on this network (D1), every derived spending address, a node then the REST API
  assert.match(body, /toActiveNetworkAddress\(String\(mainAddress\)\)/);
  assert.match(body, /startsWith\(ADDRESS_PREFIX\)/);
  assert.match(body, /Object\.values\(cached\?\.spending \|\| \{\}\)/);
  assert.match(body, /within\(fromNode\(\), 20_000\)/);
  assert.match(body, /35_000 - \(Date\.now\(\) - started\)/);
  assert.match(body, /if \(total === 0n\) throw/, "the REST API alone saying 0 is Couldn't check");
});

await check("Swap: ChangeNOW is mainnet only, and every Kaspa address it gets is a kaspa: one", () => {
  assert.equal(changeNowKaspaAddressesAllowed({ mainnet: false, payout: "bc1q", payoutIsKaspa: false }), false);
  assert.equal(changeNowKaspaAddressesAllowed({ mainnet: true, payout: "kaspa:qpay", payoutIsKaspa: true, refund: "kaspa:qref", refundIsKaspa: true }), true);
  assert.equal(changeNowKaspaAddressesAllowed({ mainnet: true, payout: "kaspatest:qpay", payoutIsKaspa: true }), false);
  assert.equal(changeNowKaspaAddressesAllowed({ mainnet: true, payout: "0xabc", payoutIsKaspa: false, refund: "kaspatest:qref", refundIsKaspa: true }), false);
  assert.equal(changeNowKaspaAddressesAllowed({ mainnet: true, payout: "kaspa:qpay", payoutIsKaspa: true, refund: "0xabc", refundIsKaspa: false }), true);
  assert.equal(SWAP_GUARD_TEXT.mainnetOnly, "Swapping with other cryptos is only available on mainnet.");
  const swaps = read("src/swaps.js");
  const guard = swaps.indexOf("changeNowKaspaAddressesAllowed({ mainnet: !IS_TESTNET");
  assert.ok(guard > 0 && guard < swaps.indexOf(").create(from, to, amountStr, address, null, refundAddress)"), "checked before ChangeNOW is asked");
  assert.match(read("src/buy-kaspa.js"), /if \(IS_TESTNET && !offersKusdt\) \{ openBuySell\("buy"\); return; \}/);
});

await check("Usernames: a failed read with nothing shown says so, with Try Again that reads again", () => {
  const live = read("src/kachat-live.js");
  assert.match(live, /Couldn't load this address's usernames\. Check your connection and try again\./);
  assert.match(live, /data-kachat-names-retry>Try Again</);
  assert.match(live, /retry\.onclick = \(\) => \{ entry\.revision = -1; entry\.loaded = false; entry\.failed = false; repaint\(\); \}/);
});

await check("Engine (K-Desktop 6d882f8, 2fa2cec): storage-mass refusals pick coins as K iPhone does; unknown-outcome coins kept a day", () => {
  const tx = read("shared/engine/transactions.js");
  assert.match(tx, /export function planStorageSafeSend\(/);
  assert.match(tx, /if \(redeemScript \|\| !isStorageMassRefusal\(error\)\) throw error;/);
  assert.match(tx, /const UNKNOWN_OUTCOME_HOLD_MS = 24 \* 60 \* 60 \* 1000;/);
  assert.match(read("shared/engine/kachat-names/builder.js"), /MAX_CHANGE_STORAGE_MASS = 100_000n/);
  // its folded change is part of Send's fee, as a quantum-safe source's is
  assert.match(read("src/wallet.js"), /foldedKas: Number\(detail\.foldedChangeKas\) \|\| 0/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
