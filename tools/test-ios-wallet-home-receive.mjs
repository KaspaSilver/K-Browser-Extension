// The Wallet tab, Receive and fresh addresses (K iOS 09c9e601, e0ecf6ec; K-Desktop 6dfa609, caf31b5,
// 53c3faa): the balance list in place of the swiped cards, no Chatting Address row, Tap To Fund Your
// Chatting Address at 0 KAS (kept while its sheet is up), Receive asking Chatting or Fresh Address,
// a fresh receive address hidden until it's paid, and no fresh address ever handed out twice
// (waiting, handed out, Receive's pointer and other screens' holds skipped; every candidate checked
// on chain, a failed lookup never fresh). Since K iOS cf8b57dd (Trestly closed) the Wallet's row is
// Kaspa alone and Receive hands out a quantum-protected address. Unknown balances are "--".
// The pure pieces run here; the rest are source checks. Nothing reaches a network.
// Run: node tools/test-ios-wallet-home-receive.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  indexList, reservedReceiveIndices, FRESH_SLOT_PURPOSE, createFreshSlotHolds, releaseFundedWaiting,
  showsFundButton, FUND_BUTTON_TEXT, RECEIVE_PAGES, FUND_RECEIVE_OPTION, knownWalletTotal,
  firstVerifiedFreshIndex, freshRegularIndex,
} from "../src/receive-waiting.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const popup = read("src/popup.js");
const receive = read("src/receive-screen.js");
const wallet = read("src/wallet.js");
const styles = read("src/styles.css");

await check("reserved slots: waiting, handed out, the pointer and holds; junk dropped", () => {
  assert.deepEqual([...reservedReceiveIndices([3, "4", -1, 2.5], 7, [9, 3])].sort((a, b) => a - b), [3, 4, 7, 9]);
  assert.deepEqual([...reservedReceiveIndices([], null)], []);
  assert.deepEqual([...reservedReceiveIndices([], "")], []);
  assert.deepEqual(indexList(new Set([5, 1, 5, "x"])), [1, 5]);
});

await check("holds: one per purpose and account; a screen's own hold isn't in its way", () => {
  // a swap's payout alone holds one now (the card buy and Receive kUSDT left with Trestly)
  assert.deepEqual(Object.keys(FRESH_SLOT_PURPOSE), ["swapPayout"]);
  const OTHER = "other";
  const h = createFreshSlotHolds();
  h.hold("a", FRESH_SLOT_PURPOSE.swapPayout, 4);
  h.hold("a", OTHER, 5);
  h.hold("b", FRESH_SLOT_PURPOSE.swapPayout, 9);
  h.hold("a", FRESH_SLOT_PURPOSE.swapPayout, 6); // replaces 4
  assert.deepEqual([...h.indices("a")].sort(), [5, 6]);
  assert.deepEqual([...h.indices("a", { except: OTHER })], [6]);
  assert.equal(h.held("a", OTHER), 5);
  h.release("a", OTHER);
  assert.equal(h.held("a", OTHER), null);
  h.releaseEverywhere(FRESH_SLOT_PURPOSE.swapPayout);
  assert.equal(h.indices("a").size + h.indices("b").size, 0);
});

await check("a waiting address comes back once it holds Kaspa; unknown never counts", () => {
  const out = releaseFundedWaiting([3, 4, 5], [1, 3, 4, 5], (i) => ({ 3: 100n, 4: 0n, 5: null })[i]);
  assert.deepEqual(out.released, [3]);
  assert.deepEqual(out.waiting, [4, 5]);
  assert.deepEqual(out.hidden, [1, 4, 5]);
  assert.deepEqual(releaseFundedWaiting([4], [4], () => null).released, []);
});

await check("the fund button: a chatting balance known to be 0, or its sheet still up", () => {
  assert.equal(showsFundButton(0n), true);
  assert.equal(showsFundButton("0"), true);
  assert.equal(showsFundButton(null), false, "never while it loads");
  assert.equal(showsFundButton(1n), false);
  assert.equal(showsFundButton(5n, true), true, "the Kaspa arriving doesn't swap it out from under its sheet");
  assert.equal(FUND_BUTTON_TEXT, "Tap To Fund Your Chatting Address");
  assert.equal(FUND_RECEIVE_OPTION.title, "Receive Kaspa");
});

await check("Receive has two buttons, Fresh Address first; its quantum address is handed out as it's picked (K iOS cf8b57dd)", () => {
  assert.deepEqual(RECEIVE_PAGES.map((p) => [p.id, p.title]), [["fresh", "Fresh Address"], ["chatting", "Chatting Address"]]);
  assert.match(receive, /page: "fresh"/);
  assert.match(receive, /fresh = await wallet\.freshReceive\(\)/);
  assert.match(receive, /if \(fresh\.revealed\) noteFreshAddress\(main, fresh\.address\);/);
  assert.match(receive, /notes: \[RECEIVE_NOTES\.kaspaOnly, RECEIVE_NOTES\.quantum, RECEIVE_NOTES\.receiveUse\]/);
  assert.match(receive, /wallet\.identityFor\(accountId\)/, "the chatting address from the recovery phrase");
});

await check("a total from the kept figures only when every revealed address has one", () => {
  assert.equal(knownWalletTotal({ main: 5n, spending: { 0: 1n, 1: 2n } }, [0, 1]), 8n);
  assert.equal(knownWalletTotal({ main: 5n, spending: { 0: 1n } }, [0, 1]), null, "one never read: --");
  assert.equal(knownWalletTotal({ main: null, spending: {} }, []), null);
  assert.equal(knownWalletTotal(null, []), null);
});

await check("a fresh slot: every candidate checked, a failed lookup asked twice and never fresh", async () => {
  const taken = [1, 2];
  const answers = { 0: true, 3: null };
  const asked = [];
  const found = await firstVerifiedFreshIndex({
    start: freshRegularIndex(-1, taken), next: (i) => freshRegularIndex(i, taken),
    usedState: async (i) => { asked.push(i); return i in answers ? answers[i] : false; },
  });
  assert.equal(found.index, null);
  assert.equal(found.reason, "unchecked");
  assert.deepEqual(asked, [0, 3, 3], "1 and 2 skipped, 3 asked again");
  const all = await firstVerifiedFreshIndex({ start: 0, usedState: async () => true, tries: 20 });
  assert.equal(all.reason, "allUsed", "no unchecked 21st");
});

await check("Wallet tab: the Kaspa row opening Manage Addresses, three squares (no Cold Storage: it's in the K app), Transact (K a512e744, cf8b57dd)", () => {
  assert.match(popup, /\$\{kaspaRowHtml\(\{ amount: totalSompi != null \? `\$\{wallet\.formatKas\(totalSompi, 8\)\} KAS` : "--", worth: totalSompi != null && !IS_TESTNET \? wallet\.formatFiat\(totalSompi, s\.price\) : "" \}\)\}/);
  assert.match(popup, /\$\("#kaspa-row"\)\.onclick = \(\) => showManageAddresses\(\{/);
  assert.match(read("src/wallet-home.js"), /id="kaspa-row" aria-label="Kaspa balance, open Manage Addresses"/);
  assert.doesNotMatch(popup, /showAssets|kusdtCardHtml|openManageKusdt|startKusdt|kusdt-screens/);
  for (const title of ["Portfolio", "Your Usernames", "Buy/Sell History"]) assert.ok(popup.includes(`title: "${title}", icon: `), title);
  assert.ok(!popup.includes('title: "Cold Storage"'));
  const transact = popup.slice(popup.indexOf('bindActionPanel($("#transact")'), popup.indexOf("bindWalletPriceCard("));
  assert.deepEqual([...transact.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]), ["Send", "Receive", "Request Payment", "Swap", "Buy"]);
  assert.match(transact, /title: "Buy", icon: HOME_ICONS\.cart, action: \(\) => import\("\.\/swaps\.js"\)\.then\(\(m\) => m\.showSwap\(\{ start: "buy", onClose: back \}\)\)/);
  assert.match(transact, /title: "Send", icon: HOME_ICONS\.send, disabled: !main, action: sendKaspa/, "Send is Kaspa: no chooser");
  assert.match(styles, /\.wallet-balance-row-amount \{/);
  assert.match(styles, /\.toolbar-balance\.toolbar-fund \{/);
});

await check("Wallet tab: unknown balances are --", () => {
  assert.match(popup, /const knownTotal = knownWalletTotal\(knownBalances, revealedSpendingIndices\(spending\)\);/);
  assert.match(wallet, /balancesByAddress = Object\.fromEntries\(indexes\.map\(\(i\) => \[addresses\[i\], known\.spending\[i\] \?\? null\]\)\);/, "a failed read is never kept as 0");
  assert.match(wallet, /balanceSompi: balancesByAddress\[addresses\[index\]\] \?\? null,/);
});

await check("the fund button opens Buy Kaspa with Receive Kaspa; kept while its sheet is up", () => {
  assert.match(popup, /const fund = showsFundButton\(s\.balances\?\.main \?\? null, fundFlowOpen\(\)\);/);
  assert.match(popup, /if \(fundButton\) fundButton\.onclick = \(\) => openFundChattingAddress\(s\);/);
  assert.match(popup, /label: FUND_RECEIVE_OPTION\.title, subtitle: FUND_RECEIVE_OPTION\.subtitle, icon: ICONS\.qr, onClick: \(\) => \{ openChattingQr\(s, back\); \}/);
  assert.doesNotMatch(popup, /Buy Kaspa with Debit Card/);
});

await check("a window leaving its account lets go of its holds", () => {
  assert.match(popup, /wallet\.releaseAllFreshSlots\(\);/);
});

await check("wallet.js: a fresh receive address waits off the list and is never handed out twice", () => {
  // Receive: a quantum slot claimed past the chain's end, hidden and waiting, then handed out for good
  // with the pointer moved to it; a regular pointer it replaces is kept as handed out (K iOS cf8b57dd)
  assert.match(wallet, /const \{ index, address \} = await claimFreshQuantumSlot\(account, \{ shown: false \}\);\n\s+if \(!address\) return null;\n\s+await markReceiveHandedOut\(account\.id, index, \{ pointer: true \}\);/);
  assert.match(wallet, /if \(state\.receiveIndex != null && !isQuantumIndex\(state\.receiveIndex\)\) handedOut\.add\(state\.receiveIndex\);/);
  assert.match(wallet, /if \(state\.receiveIndex != null && isQuantumIndex\(state\.receiveIndex\)\) \{\n\s+const address = await addressAt\(state\.receiveIndex\);\n\s+if \(!address\) return null;/, "decides nothing while the pointer's address can't be worked out");
  assert.match(wallet, /locks\.request\(`kapay-receive-\$\{account\.id\}`, pick\)/, "picks run one at a time");
  assert.match(wallet, /&& i !== state\.receiveIndex && !state\.receiveHandedOut\.includes\(i\)\);/, "Generate never recycles Receive's slot");
  assert.match(wallet, /receiveHandedOut: indexList\(\[\.\.\.current\.receiveHandedOut, \.\.\.indexList\(next\.receiveHandedOut\)\]\),/, "handed out stays handed out");
  assert.match(wallet, /return reservedReceiveIndices\(state\.receiveWaiting, state\.receiveIndex, \[\.\.\.state\.receiveHandedOut, \.\.\.freshSlotHolds\.indices\(accountId, \{ except \}\)\]\);/);
  assert.match(wallet, /if \(used === false && !reservedIn\(await spendingState\(account\.id\), account\.id\)\.has\(index\)\) return index;/, "a slot handed out while the probe was out is passed over");
  assert.match(wallet, /if \(purpose\) freshSlotHolds\.hold\(account\.id, purpose, index\);\n\s+\/\/ history, or a balance/, "held while its check runs");
  assert.match(wallet, /export async function nextSwapPayoutAddress\(\{ skip = \[\] \} = \{\}\)/);
  assert.match(wallet, /export async function reserveSwapPayoutAddress\(shown = null, \{ skip = \[\] \} = \{\}\)/);
  // the debit card buy opens Trestly's site and asks for no address here (owner 2026-11-30)
  assert.doesNotMatch(wallet, /CardBuyAddress/);
  assert.match(wallet, /return saveSpendingState\(account\.id, \{ hidden: revealedSpendingIndices\(state\)\.filter\(\(i\) => !keep\.has\(Number\(i\)\)\), receiveWaiting: \[\] \}\);/, "Hide All forgets the waiting ones");
  assert.match(wallet, /const released = await releaseFundedWaitingSlots\(account\.id,/);
});

console.log(`\n${passed} passed`);
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
