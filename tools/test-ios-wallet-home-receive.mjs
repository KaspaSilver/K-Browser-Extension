// The Wallet tab, Receive and fresh addresses (K iOS 09c9e601, e0ecf6ec; K-Desktop 6dfa609, caf31b5,
// 53c3faa): the balance list in place of the swiped cards, no Chatting Address row, Tap To Fund Your
// Chatting Address at 0 KAS (kept while its sheet is up), Receive asking Chatting or Fresh Address,
// a fresh receive address hidden until it's paid, and no fresh address ever handed out twice
// (waiting, handed out, Receive's pointer and other screens' holds skipped; every candidate checked
// on chain, a failed lookup never fresh). Receive kUSDT holds its slot. Unknown balances are "--".
// The pure pieces run here; the rest are source checks. Nothing reaches a network.
// Run: node tools/test-ios-wallet-home-receive.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  indexList, reservedReceiveIndices, FRESH_SLOT_PURPOSE, createFreshSlotHolds, revealReceivePatch, releaseFundedWaiting,
  showsFundButton, FUND_BUTTON_TEXT, RECEIVE_CHOICES, RECEIVE_REVEAL_MS, FUND_RECEIVE_OPTION, knownWalletTotal,
} from "../src/receive-waiting.js";
import { firstVerifiedFreshIndex, freshRegularIndex } from "../shared/ui/kusdt-wallet.js";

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
const kusdtJs = read("src/kusdt.js");
const screens = read("src/kusdt-screens.js");
const kusdtCss = read("src/kusdt.css");
const styles = read("src/styles.css");

await check("reserved slots: waiting, handed out, the pointer and holds; junk dropped", () => {
  assert.deepEqual([...reservedReceiveIndices([3, "4", -1, 2.5], 7, [9, 3])].sort((a, b) => a - b), [3, 4, 7, 9]);
  assert.deepEqual([...reservedReceiveIndices([], null)], []);
  assert.deepEqual([...reservedReceiveIndices([], "")], []);
  assert.deepEqual(indexList(new Set([5, 1, 5, "x"])), [1, 5]);
});

await check("holds: one per purpose and account; a screen's own hold isn't in its way", () => {
  const h = createFreshSlotHolds();
  h.hold("a", FRESH_SLOT_PURPOSE.cardBuy, 4);
  h.hold("a", FRESH_SLOT_PURPOSE.kusdtReceive, 5);
  h.hold("b", FRESH_SLOT_PURPOSE.cardBuy, 9);
  h.hold("a", FRESH_SLOT_PURPOSE.cardBuy, 6); // replaces 4
  assert.deepEqual([...h.indices("a")].sort(), [5, 6]);
  assert.deepEqual([...h.indices("a", { except: FRESH_SLOT_PURPOSE.kusdtReceive })], [6]);
  assert.equal(h.held("a", FRESH_SLOT_PURPOSE.kusdtReceive), 5);
  h.release("a", FRESH_SLOT_PURPOSE.kusdtReceive);
  assert.equal(h.held("a", FRESH_SLOT_PURPOSE.kusdtReceive), null);
  h.releaseEverywhere(FRESH_SLOT_PURPOSE.cardBuy);
  assert.equal(h.indices("a").size + h.indices("b").size, 0);
});

await check("a receive address handed out: hidden while it waits only when newly revealed or hidden already", () => {
  const state = { maxIndex: 2, qMaxIndex: -1, hidden: [1] };
  const newly = revealReceivePatch(state, 5, { shown: false });
  assert.equal(newly.waiting, true);
  assert.equal(newly.patch.maxIndex, 5);
  assert.deepEqual(newly.patch.hidden.sort(), [1, 3, 4, 5], "the slots between and the slot itself");
  const wasHidden = revealReceivePatch(state, 1, { shown: false });
  assert.equal(wasHidden.waiting, true);
  assert.deepEqual(wasHidden.patch, {}, "already hidden: nothing to write");
  const shownByHand = revealReceivePatch(state, 2, { shown: false });
  assert.equal(shownByHand.waiting, false, "one you showed stays shown");
  assert.deepEqual(shownByHand.patch, {});
  const shown = revealReceivePatch(state, 1, { shown: true });
  assert.deepEqual(shown.patch.hidden, []);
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

await check("Receive asks Kaspa or kUSDT first; a second on screen hands its address out (K 4ae506da, 95e4fc40)", () => {
  // Kaspa asks where it lands first (K iOS 1b1327c7)
  assert.deepEqual(RECEIVE_CHOICES.map((p) => [p.id, p.title]), [["kaspa-where", "Kaspa"], ["kusdt", "kUSDT"]]);
  assert.equal(RECEIVE_REVEAL_MS, 1000);
  assert.match(receive, /page: null/, "the choice first");
  assert.match(receive, /fresh = await wallet\.freshReceive\(\{ reveal: false \}\)/, "kUSDT's found without being handed out");
  assert.match(receive, /fresh = await wallet\.freshQuantumReceive\(\)/, "Kaspa's quantum-resistant one");
  assert.match(receive, /const handed = await handOut\(\);\n\s+if \(!handed\) return;\n\s+if \(handed !== address\) \{ toast\(RECEIVE_TEXT\.changed\); return; \}\n\s+copyText\(handed\);/, "copied: handed out first, and only the one shown");
  assert.match(wallet, /if \(!reveal\) \{ holdFreshSlot\(purpose, index, account\.id\); return answer\(index, address\); \}/);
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

await check("Wallet tab: one Assets row opening a row per asset, two squares (no Cold Storage: it's in the K app; Buy/Sell History is the clock, K iOS 63daa3ed), Transact (K a512e744)", () => {
  assert.match(popup, /\$\{assetsRowHtml\(assetsWorth\(s\)\)\}/);
  const assets = popup.slice(popup.indexOf("function showAssets()"), popup.indexOf("// --- Expired .kachat names"));
  assert.match(assets, /id="total-balance" aria-label="Kaspa balance, open Manage Addresses"/);
  assert.match(assets, /\$\{kusdtCardHtml\(\)\}/);
  assert.match(assets, /const fiat = total != null && !IS_TESTNET \? wallet\.formatFiat\(total, s\.price\) : "";/);
  assert.match(assets, /\$\{total != null \? `\$\{esc\(wallet\.formatKas\(total, 8\)\)\} KAS` : "--"\}/);
  // Contacts in Portfolio's square since Portfolio left (owner, 2026-12-13)
  for (const title of ["Contacts", "Your Usernames"]) assert.ok(popup.includes(`title: "${title}", icon: `), title);
  assert.ok(!popup.includes('title: "Portfolio"'));
  assert.ok(!popup.includes('title: "Buy/Sell History", icon: '));
  assert.ok(!popup.includes('title: "Cold Storage"'));
  const transact = popup.slice(popup.indexOf('bindActionPanel($("#transact")'), popup.indexOf("bindWalletPriceCard("));
  assert.deepEqual([...transact.matchAll(/title: "([^"]+)"/g)].map((m) => m[1]), ["Send", "Receive", "Request Payment", "Swap", "Buy with Debit Card"]);
  assert.match(screens, /<button class="wallet-balance-row" id="kusdt-card" aria-label="kUSDT balance, open Manage kUSDT">/);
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
  assert.match(popup, /IS_TESTNET \? null : \{ label: "Buy Kaspa with Debit Card"/);
});

await check("a window leaving its account lets go of its holds", () => {
  assert.match(popup, /wallet\.releaseAllFreshSlots\(\);/);
});

await check("wallet.js: a fresh receive address waits off the list and is never handed out twice", () => {
  assert.match(wallet, /await revealWaitingSlot\(account\.id, index, \{ extra: \{ receiveIndex: index \}, picked: \{ except: purpose \} \}\);/);
  assert.doesNotMatch(wallet, /setSpendingHidden\(index, false, account\.id\);\n\s+return derived;/, "Receive no longer shows its address");
  assert.match(wallet, /receiveHandedOut: indexList\(\[\.\.\.current\.receiveHandedOut, \.\.\.indexList\(next\.receiveHandedOut\)\]\),/, "handed out stays handed out");
  assert.match(wallet, /return reservedReceiveIndices\(state\.receiveWaiting, state\.receiveIndex, \[\.\.\.state\.receiveHandedOut, \.\.\.freshSlotHolds\.indices\(accountId, \{ except \}\)\]\);/);
  assert.match(wallet, /if \(now\.hidden\.includes\(index\) && !reservedIn\(now, account\.id, \{ except: purpose \}\)\.has\(index\)\) return index;/, "a slot handed out or shown while the probe was out is passed over");
  assert.match(wallet, /if \(purpose\) freshSlotHolds\.hold\(account\.id, purpose, index\);\n\s+\/\/ history, or a balance/, "held while its check runs");
  assert.match(wallet, /export async function nextSwapPayoutAddress\(\{ skip = \[\] \} = \{\}\)/);
  assert.match(wallet, /export async function reserveSwapPayoutAddress\(shown = null, \{ skip = \[\] \} = \{\}\)/);
  // the debit card buy opens Trestly's site and asks for no address here (owner 2026-11-30)
  assert.doesNotMatch(wallet, /CardBuyAddress/);
  assert.match(wallet, /return saveSpendingState\(account\.id, \{ hidden: revealedSpendingIndices\(state\)\.filter\(\(i\) => !keep\.has\(Number\(i\)\)\), receiveWaiting: \[\], autoHidden: \[\] \}\);/, "Hide All forgets the waiting ones");
  assert.match(wallet, /const released = await releaseFundedWaitingSlots\(account\.id,/);
});

await check("kUSDT: Receive holds its fresh slot and lets go on Done; Generate skips it; the reserved slots wired", () => {
  assert.match(screens, /fresh: fixedHolding \? null : w\.freshReceive\(\{ hold: true \}\)/);
  assert.match(screens, /try \{ w\.releaseFreshReceive\(\); \} catch/);
  assert.match(screens, /\$\("#back"\)\.onclick = done;/);
  assert.match(screens, /await revealKusdtSlot\(R\.fresh\.index, owner, \{ waiting: true \}\);/);
  assert.match(kusdtJs, /reservedSpendingIndices: \(\{ exceptReceiveHold = false \} = \{\}\) => \[\.\.\.wallet\.reservedFreshIndices\(ctx\.accountId, \{ except: exceptReceiveHold \? wallet\.FRESH_SLOT_PURPOSE\.kusdtReceive : null \}\)\],/);
  assert.match(kusdtJs, /heldFreshReceiveIndex: \(\) => wallet\.heldFreshSlot\(wallet\.FRESH_SLOT_PURPOSE\.kusdtReceive, ctx\.accountId\),/);
  assert.match(kusdtJs, /holdFreshReceiveIndex: \(index\) => wallet\.holdFreshSlot\(/);
  assert.match(kusdtJs, /releaseFreshReceiveIndex: \(\) => wallet\.releaseFreshSlot\(/);
  assert.match(kusdtJs, /if \(waiting\) await wallet\.revealFreshReceiveSlot\(index, \{ accountId, holdsKusdt: kusdtListedIndices\(\)\.has\(index\) \}\);/);
});

console.log(`\n${passed} passed`);
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
