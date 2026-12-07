// Buy and Sell, step by step (K iOS 824a30bb; K-Desktop 32c457c): Buy is Buy Kaspa with Crypto
// through ChangeNOW (the debit card buy and Buy kUSDT went with Trestly, K iOS cf8b57dd); the steps go
// coin, where the Kaspa lands, the order, then the deposit and Purchase / Sale Complete. The Wallet's
// own Swap since K iOS 5d9bb760 is tools/test-ios-5d9bb760-swap.mjs's. Source checks only; nothing
// here reaches a network.
// Run: node tools/test-buy-sell.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const swaps = read("src/swaps.js");
const popup = read("src/popup.js");

check("Buy is Buy Kaspa with Crypto: ChangeNOW's steps, no card and no kUSDT (K iOS cf8b57dd)", () => {
  assert.match(popup, /m\.showSwap\(\{ start: "buy", onClose: back \}\)/);
  assert.doesNotMatch(popup + swaps, /Debit Card|openDebitCardBuy|buy-kaspa\.js|buyKusdt/);
});

check("the steps: the coin, where (buying), the order; Back one step, Cancel on the first", () => {
  assert.match(swaps, /case "buy": return coinChoiceHtml\("What do you want to pay with\?"\);/);
  // Sell: where from first, then what for (K 09c9e601)
  assert.match(swaps, /case "sell": return sellFromHtml\(\);/);
  assert.match(swaps, /case "sellCoin": return coinChoiceHtml\(SELL_FROM_TEXT\.sellCoinQuestion\);/);
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: kasSends \? "form" : "destination" \}\);/, "buying asks where; selling goes to the order");
  assert.match(swaps, /stepQuestionHtml\("Where should your Kaspa land\?"\)/);
  assert.match(swaps, /\{ id: "swap-dest-fresh", title: "Fresh Address", on: !choosing \}/);
  assert.match(swaps, /\{ id: "swap-dest-choose", title: "Choose an Address", on: choosing \}/);
  // Choose an Address: your addresses, the Chatting Address too; that pick is the payout
  assert.match(swaps, /state\.payoutOverride = source\.kind === "chatting" \? \{ index: null, address: source\.address \}/);
  assert.match(swaps, /address = state\.payoutOverride\.address;/);
  assert.doesNotMatch(swaps, /kUSDT is paid from one address/);
  assert.match(swaps, /const canBack = state\.agreed && !finishedStep\(step\) && state\.flowPath\.length > 0;/);
});

check("the order: You Pay / You Get, no flip and no coin picker, Buy Kaspa / Sell Kaspa", () => {
  assert.match(swaps, /label: "You Pay"/);
  assert.match(swaps, /label: "You Get"/);
  // a flip and a coin picker only on the Wallet's Swap (K iOS 5d9bb760)
  assert.match(swaps, /\$\{state\.mode \? `<div class="swap-flip-row/);
  assert.match(swaps, /side: other \? "pay" : null/);
  assert.match(swaps, /state\.kasIsSendSide \? "Sell Kaspa" : "Buy Kaspa"/);
  // no Swap From row: the address is picked first (K 09c9e601)
  assert.doesNotMatch(swaps, /Swap From \(kUSDT Lands Here\)|data-swap-kusdt-from|openKusdtFromPicker/);
  // both amounts group thousands as you type
  assert.match(read("src/grouped-amount.js"), /#pf-atp-amount, \.swap-amount";/);
});

check("a ChangeNOW order goes on to its deposit screen, checked every 10 s, then Complete", () => {
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: "deposit", id: String\(response\.id\) \}\);/);
  assert.doesNotMatch(swaps, /kusdtDone|Order Sent/);
  assert.match(swaps, /\}, 10_000\);/);
  assert.match(swaps, /if \(String\(status \|\| ""\)\.toLowerCase\(\) === "finished"\) state\.flowPath\[state\.flowPath\.length - 1\] = \{ kind: "complete", id \};/);
  assert.match(swaps, /const wanted = step\.kind === "deposit" && state\.agreed && handle\?\.isOpen\(\) && !document\.hidden;/, "only while it shows");
  assert.match(swaps, /swap\?\.toTicker === "kas" \? "Purchase Complete" : "Sale Complete"/);
  assert.match(swaps, /esc\(held \? SWAP_PORTFOLIO_TEXT\.added : SWAP_PORTFOLIO_TEXT\.title\)/);
  // Send KAS from K: Send Kaspa filled in, then back on this order's deposit screen
  assert.match(swaps, /recipient: swap\.payinAddress, amountSompi,/);
  assert.match(swaps, /onClose: \(\) => \{ dock\.returnToTab\(\); showSwap\(\{ deposit: id, onClose \}\); \},/);
});

check("a coin picked from outside goes to buying Kaspa with it; \"kusdt\" is no coin any more", () => {
  assert.match(swaps, /const picked = coinByKey\(coin\);\n/);
  assert.match(swaps, /if \(picked\) \{\n\s+state\.flowStart = "buy";\n\s+state\.flowPath = \[\{ kind: "destination" \}\];/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
