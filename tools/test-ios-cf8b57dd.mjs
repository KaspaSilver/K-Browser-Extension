// K iOS cf8b57dd, ea45b47c and 52d9b709 (K-Desktop b9fb0de, fabd0f4, ca7b26f): Trestly is closing down,
// so kUSDT, Trestly and the debit card buy leave K. The Wallet's row is Kaspa alone, its balance on a
// line of its own, opening Manage Addresses; the squares are two across in K's green; Send is Kaspa;
// Transact's Buy is Buy Kaspa with Crypto; Receive hands out a quantum-protected address and never a
// regular one it showed before; receive notes say Kaspa only. Websites no longer find window.kusdt or
// K's Ethereum address, and Trestly's API is no longer a host permission. Old data still reads: past
// Trestly swaps in Buy/Sell History, old kUSDT bell rows (open the Wallet), and Delete Account still
// removes old kUSDT records.
// Run: node tools/test-ios-cf8b57dd.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { accountDataKeys } from "../src/account-scope.js";
import { FRESH_SLOT_PURPOSE, freshRegularIndex, firstVerifiedFreshIndex } from "../src/receive-waiting.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const slice = (text, from, to) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `missing ${from}`);
  const end = text.indexOf(to, start + from.length);
  assert.ok(end > start, `missing ${to}`);
  return text.slice(start, end);
};

await check("kUSDT, Trestly and the card buy are gone: their modules, the engine's kUSDT files, the host permission", () => {
  for (const file of [
    "src/kusdt.js", "src/kusdt-screens.js", "src/kusdt.css", "src/kusdt-icons.js", "src/swap-kusdt.js", "src/buy-kaspa.js",
    "src/trestly-approve.js", "src/trestly-site.js", "src/ethereum.js",
    "shared/kusdt", "shared/engine/kusdt.js", "shared/engine/kusdt-trade.js", "shared/engine/kusdt-transfer.js", "shared/ui/kusdt-wallet.js", "shared/ui/swap-approval.js",
  ]) assert.ok(!existsSync(new URL(file, root)), file);
  const manifest = JSON.parse(read("public/manifest.json"));
  assert.ok(!manifest.host_permissions.some((h) => /trestly/.test(h)));
  assert.doesNotMatch(read("tools/sync-shared.mjs"), /"kusdt"/, "sync-shared no longer brings them back");
});

await check("websites: window.kachat only; no window.kusdt, no Ethereum provider, no Trestly requests or approvals", () => {
  const inpage = read("public/inpage.js");
  assert.match(inpage, /Object\.defineProperty\(window, "kachat"/);
  assert.doesNotMatch(inpage, /kusdt|eip6963|trestly/i);
  assert.doesNotMatch(read("public/content.js"), /trestly|data\.eth|data\.kusdt/);
  assert.doesNotMatch(read("src/background.js"), /trestly-request|trestly-eth-request|CARD_SESSIONS_KEY|offscreen-trestly/);
  assert.doesNotMatch(read("src/approve.js"), /ethConnect|ethPermit|trestlyTrade|Which address should Trestly use/);
  assert.doesNotMatch(read("src/offscreen.js"), /trestly|kusdt|loadKaspaModule/);
  assert.doesNotMatch(read("src/site-rules.js"), /siteErrorAnswer|ethConnect/);
});

await check("the Wallet: a Kaspa row with its balance on its own line, opening Manage Addresses; Send is Kaspa; Buy is Buy Kaspa with Crypto", () => {
  const home = read("src/wallet-home.js");
  const row = slice(home, "export function kaspaRowHtml(", "\n}\n");
  assert.ok(row.indexOf('class="wallet-balance-row-name">Kaspa') < row.indexOf('class="kaspa-row-amount"'), "the name and worth over the amount");
  assert.ok(row.indexOf('class="kaspa-row-amount"') < row.indexOf("Tap to Manage Addresses"), "the caption under it");
  assert.match(read("src/wallet-home.css"), /\.kaspa-row-amount \{[^}]*white-space: nowrap;/);
  const popup = read("src/popup.js");
  assert.match(popup, /\$\("#kaspa-row"\)\.onclick = \(\) => showManageAddresses\(\{/);
  assert.match(popup, /title: "Send", icon: HOME_ICONS\.send, disabled: !main, action: sendKaspa/);
  assert.match(popup, /title: "Buy", icon: HOME_ICONS\.cart, action: \(\) => import\("\.\/swaps\.js"\)\.then\(\(m\) => m\.showSwap\(\{ start: "buy", onClose: back \}\)\)/);
  assert.doesNotMatch(popup, /Buy Kaspa with Debit Card|kusdtCardHtml|showAssets/);
  assert.match(popup, /subtitle: "Pay with another coin, like Bitcoin or USDC\."/);
  // an old "Received kUSDT" row opens the Wallet
  assert.match(popup, /if \(address === "kusdt"\) \{ showHome\(\); return; \}/);
});

await check("the squares: two across in K's green, the figure over the name, the icon again faint in the corner", () => {
  const home = read("src/wallet-home.js");
  const square = slice(home, "export function squareHtml(", "\n}\n");
  assert.ok(square.indexOf("wallet-square-detail") < square.indexOf("wallet-square-title"), "the figure over the name");
  assert.match(square, /<span class="wallet-square-ghost" aria-hidden="true">\$\{glyph\}<\/span>/);
  assert.match(square, /badge \|\| `<span class="wallet-square-arrow" aria-hidden="true">\$\{SQUARE_ARROW\}<\/span>`/);
  const css = read("src/wallet-home.css");
  assert.match(css, /\.wallet-squares \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/);
  assert.match(css, /\.wallet-square \{[^}]*border: 1px solid color-mix\(in srgb, var\(--kaspa\) 42%, transparent\);/);
  assert.match(css, /\.wallet-square:active \{ transform: scale\(\.96\);/);
});

await check("Receive: a quantum-protected address, Kaspa only; a regular one shown before is never given out again", () => {
  const wallet = read("src/wallet.js");
  const receive = slice(wallet, "export async function freshReceive()", "/** freshReceive's address alone. */");
  // Rule 1 only on the quantum chain, and never one whose key a spend revealed
  assert.match(receive, /if \(state\.receiveIndex != null && isQuantumIndex\(state\.receiveIndex\)\) \{/);
  assert.match(receive, /const spent = state\.qSpent\.includes\(String\(address\)\.toLowerCase\(\)\);/);
  // Rule 2: claimed past the quantum chain's end at once, then the pointer moves to it
  assert.match(receive, /await claimFreshQuantumSlot\(account, \{ shown: false \}\);/);
  assert.match(receive, /await markReceiveHandedOut\(account\.id, index, \{ pointer: true \}\);/);
  assert.doesNotMatch(receive, /lowestUnusedRegularIndex|revealWaitingSlot/);
  const mark = slice(wallet, "async function markReceiveHandedOut(", "\n}\n");
  assert.match(mark, /if \(state\.receiveIndex != null && !isQuantumIndex\(state\.receiveIndex\)\) handedOut\.add\(state\.receiveIndex\);/);
  // the receive screen
  const screen = read("src/receive-screen.js");
  assert.match(screen, /notes: \[RECEIVE_NOTES\.kaspaOnly, RECEIVE_NOTES\.quantum, RECEIVE_NOTES\.receiveUse\]/);
  assert.match(screen, /notes: \[RECEIVE_NOTES\.kaspaOnly, RECEIVE_NOTES\.chattingUse\]/);
  const ui = read("src/ui.js");
  assert.doesNotMatch(ui, /kaspaAndKusdt|noKusdtQuantum/);
  // New Address: no kUSDT words
  const manage = read("src/manage.js");
  assert.match(manage, /label: "Regular Address", subtitle: "A standard Kaspa address\."/);
});

await check("fresh slots: a swap's payout alone holds one; the search moved out of the kUSDT file", async () => {
  assert.deepEqual(Object.keys(FRESH_SLOT_PURPOSE), ["swapPayout"]);
  assert.equal(freshRegularIndex(3, [4, 5, 7]), 6);
  const found = await firstVerifiedFreshIndex({ start: 0, usedState: async (i) => i < 2 });
  assert.deepEqual(found, { index: 2 });
});

await check("Delete Account still removes old kUSDT records; Settings has no Trestly API or kUSDT Guide", () => {
  const { page } = accountDataKeys({ accountId: "a1", chatting: "kaspa:qchat" });
  for (const key of ["token_activity_kusdt_kaspa:qchat", "token_hidden_kusdt_kaspa:qchat", "token_shown_kusdt_kaspa:qchat", "token_indices_kaspa:qchat"]) {
    assert.ok(page.includes(key), key);
  }
  const settings = read("src/settings.js");
  assert.doesNotMatch(settings, /id="trestly"|kusdt-guide|Trestly API URL/);
  assert.doesNotMatch(read("src/onboarding.js"), /kusdt-store/);
});

console.log(`\nK iOS cf8b57dd: ${passed} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.error(`FAIL ${f}\n`); process.exit(1); }
