// Buy and Sell, step by step (K iOS 824a30bb, bc0e6ba9, 6d1971c8; K-Desktop 32c457c, 31f8c41): the
// Wallet's buttons are Send, Receive, Buy and Sell, with Request Payment and Buy/Sell History as
// rows; Buy asks Crypto or Debit Card on mainnet; the steps go coin, where the Kaspa lands, the
// order, then the deposit and Purchase / Sale Complete (Order Sent for kUSDT). Source checks only;
// nothing here reaches a network.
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

const popup = read("src/popup.js");
const swaps = read("src/swaps.js");
const buy = read("src/buy-kaspa.js");

check("the Wallet: Send, Receive, Buy, Sell; Request Payment and Buy/Sell History are rows", () => {
  assert.match(popup, /actionButton\("send", "Send", ACTION\.send\)\}\n\s+\$\{actionButton\("receive", "Receive", ACTION\.receive\)\}\n\s+\$\{actionButton\("buy", "Buy", ACTION\.buy\)\}\n\s+\$\{actionButton\("sell", "Sell", ACTION\.sell\)\}/);
  assert.doesNotMatch(popup, /actionButton\("swap"|actionButton\("request"/);
  // the Chatting Address row went in K iOS 09c9e601: Receive offers it
  const rows = ["request", "domains", "swap-history", "address-book"].map((id) => popup.indexOf(`class="glass nav-row" id="${id}"`));
  assert.ok(rows.every((at, i) => at > 0 && (i === 0 || at > rows[i - 1])), "Request Payment, Your Usernames, Buy/Sell History, Contacts");
  assert.doesNotMatch(popup, /id="chatting-qr"/);
  assert.match(popup, /\$\("#buy"\)\.onclick = \(\) => import\("\.\/buy-kaspa\.js"\)\.then\(\(m\) => m\.openBuyKaspa\(\)\);/);
  assert.match(popup, /\$\("#sell"\)\.onclick = \(\) => import\("\.\/swaps\.js"\)\.then\(\(m\) => m\.showSwap\(\{ start: "sell" \}\)\);/);
  assert.match(popup, /\$\("#swap-history"\)\.onclick = \(\) => import\("\.\/swaps\.js"\)\.then\(\(m\) => m\.showSwap\(\{ start: "history" \}\)\);/);
});

check("Buy: Crypto, Debit Card on mainnet, Buy kUSDT on every network (K 09c9e601, 7dcef32f)", () => {
  assert.match(buy, /if \(IS_TESTNET && !offersKusdt\) \{ openBuySell\("buy"\); return; \}/);
  assert.match(buy, /label: "Buy Kaspa with Crypto"/);
  assert.match(buy, /cardBuyOffered\(\) \? \{ label: "Buy Kaspa with Debit Card"/);
  assert.match(buy, /export function cardBuyOffered\(\) \{\n\s+return !IS_TESTNET;\n\}/, "the card on mainnet only");
  // the row's subtitle says Kaspa or a card where the card is offered; it opens the choice
  assert.match(buy, /offersKusdt \? \{ label: SELL_FROM_TEXT\.buyKusdtRowTitle, subtitle: buyKusdtRowSubtitle\(cardBuyOffered\(\)\), icon: kusdtCoinIconHtml\(20\), onClick: \(\) => openBuySell\("buyKusdtHow"\) \} : null,/);
});

check("Debit Card: where the kUSDT lands, a regular slot reserved, copied, then Trestly's /buy in a new tab", () => {
  assert.match(buy, /stepQuestionHtml\("Where should your kUSDT land\?"\)/);
  assert.match(buy, /title: cardBuyTitle\(kusdtOnly\)/, "Buy kUSDT when only kUSDT is bought (K 7dcef32f)");
  assert.match(buy, /\{ id: "card-buy-fresh", title: "Fresh Address", on: st\.useFresh \}/);
  assert.match(buy, /\{ id: "card-buy-choose", title: "Choose an Address", on: !st\.useFresh \}/);
  // Choose an Address: any regular address, the Chatting Address too; never a quantum one (K 09c9e601)
  assert.match(buy, /excludeQuantum: true,/);
  // the fresh one: the next LEGACY address, never a quantum one and never one holding kUSDT
  // (K-Desktop 76d4a7f), held for the card buy while shown and let go on close; the slot shown is
  // the one reserved (K e0ecf6ec)
  assert.match(buy, /st\.fresh = await wallet\.nextCardBuyAddress\(\{ skip: kusdtListedIndices\(\) \}\);/);
  assert.match(buy, /const reserved = await wallet\.reserveCardBuyAddress\(st\.fresh, \{ skip: kusdtListedIndices\(\) \}\);/);
  assert.match(buy, /onClose: \(\) => \{ try \{ wallet\.releaseFreshSlot\(wallet\.FRESH_SLOT_PURPOSE\.cardBuy, accountId\); \}/);
  assert.match(buy, /if \(\(await vault\.readAccounts\(\)\)\.activeAccountId !== accountId\) \{ handle\.close\(\); return; \}/, "an account switch meanwhile does nothing");
  // only this account's address (K e0ecf6ec isOwnRegularAddress)
  assert.match(buy, /if \(!isOwnRegularAddress\(\{ address, spendingIndex: index, chatting: owner, derivedAddress \}\)\) \{\n\s+toast\(SWAP_GUARD_TEXT\.cardBuyNotOwn\);/);
  const copy = buy.indexOf("navigator.clipboard.writeText(address)");
  const open = buy.indexOf("ext.tabs.create({ url: trestlyBuyUrl() })");
  assert.ok(copy > 0 && open > copy, "copied before the tab opens");
  assert.match(buy, /return u\.protocol === "https:" \? `\$\{u\.origin\}\/buy` : "https:\/\/trestly\.io\/buy";/, "only an https site");
});

check("the steps: the coin, where (buying), the order; Back one step, Cancel on the first", () => {
  assert.match(swaps, /case "buy": return coinChoiceHtml\("What do you want to pay with\?"\);/);
  // Sell: where from first, then what for (K 09c9e601)
  assert.match(swaps, /case "sell": return sellFromHtml\(true\);/);
  assert.match(swaps, /case "sellCoin": return coinChoiceHtml\(SELL_FROM_TEXT\.sellCoinQuestion, /);
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: kasSends \? "form" : "destination" \}\);/, "buying asks where; selling goes to the order");
  assert.match(swaps, /stepQuestionHtml\("Where should your Kaspa land\?"\)/);
  assert.match(swaps, /\{ id: "swap-dest-fresh", title: "Fresh Address", on: !choosing \}/);
  assert.match(swaps, /\{ id: "swap-dest-choose", title: "Choose an Address", on: choosing \}/);
  // Choose an Address: your addresses, the Chatting Address too; that pick is the payout
  assert.match(swaps, /state\.payoutOverride = source\.kind === "chatting" \? \{ index: null, address: source\.address \}/);
  assert.match(swaps, /address = state\.payoutOverride\.address;/);
  assert.match(swaps, /stepNoteHtml\("kUSDT is paid from one address, and your Kaspa lands on that same address\."\)/);
  assert.match(swaps, /const canBack = state\.agreed && !finishedStep\(step\) && state\.flowPath\.length > 0;/);
});

check("the order: You Pay / You Get, no flip and no coin picker, Buy Kaspa / Sell Kaspa", () => {
  assert.match(swaps, /label: "You Pay"/);
  assert.match(swaps, /label: "You Get"/);
  assert.doesNotMatch(swaps, /data-swap-flip|data-swap-pick[^-]|openCoinPicker|openAddressPicker/);
  assert.match(swaps, /state\.kasIsSendSide \? "Sell Kaspa" : "Buy Kaspa"/);
  // no Swap From row: the address is picked first (K 09c9e601)
  assert.doesNotMatch(swaps, /Swap From \(kUSDT Lands Here\)|data-swap-kusdt-from|openKusdtFromPicker/);
  // both amounts group thousands as you type
  assert.match(read("src/grouped-amount.js"), /#pf-atp-amount, \.swap-amount";/);
});

check("a ChangeNOW order goes on to its deposit screen, checked every 10 s, then Complete; kUSDT ends on Order Sent", () => {
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: "deposit", id: String\(response\.id\) \}\);/);
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: "kusdtDone", message: record\?\.text \|\| "Swap sent" \}\);/);
  assert.match(swaps, /\}, 10_000\);/);
  assert.match(swaps, /if \(String\(status \|\| ""\)\.toLowerCase\(\) === "finished"\) state\.flowPath\[state\.flowPath\.length - 1\] = \{ kind: "complete", id \};/);
  assert.match(swaps, /const wanted = step\.kind === "deposit" && state\.agreed && handle\?\.isOpen\(\) && !document\.hidden;/, "only while it shows");
  assert.match(swaps, /swap\?\.toTicker === "kas" \? "Purchase Complete" : "Sale Complete"/);
  assert.match(swaps, /swap\.addedToPortfolio \? "Added to Portfolio" : "Add to Portfolio"/);
  // Send KAS from K: Send Kaspa filled in, then back on this order's deposit screen
  assert.match(swaps, /recipient: swap\.payinAddress, amountSompi,/);
  assert.match(swaps, /onClose: \(\) => \{ dock\.returnToTab\(\); showSwap\(\{ deposit: id \}\); \},/);
});

check("Send kUSDT's Swap for kUSDT goes to Buy kUSDT, its address first (K-Desktop 6dfa609)", () => {
  assert.match(read("src/kusdt-screens.js"), /m\.showSwap\(\{ coin: "kusdt", buying: true \}\)/);
  assert.match(swaps, /if \(picked && isTrestlyCoin\(picked\)\) \{\n[^\n]*\n\s+state\.flowStart = "buyKusdt";/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
