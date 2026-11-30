// Buy and Sell since K-Desktop Build 375-383 (K iOS 09c9e601, efebfbf2, e0ecf6ec, 4ada9c85, 7dcef32f;
// K-Desktop 14489c5, 6dfa609, e88ea0a, caf31b5, 53c3faa, e4439c2, c739567), in the extension. Pure
// rules from src/swap-sell-from.js and shared/ui/swap-quote.js evaluated, the wiring in src/swaps.js,
// src/buy-kaspa.js and src/swaps.css read as text. Nothing here reaches a network. Covers:
//   - Sell asks the address first, then the coin; kUSDT from any regular address (the Chatting
//     Address too), never a quantum one; Send KAS from K locked to it, checked by address; the
//     refund address; an oversized sale said in red;
//   - Buy kUSDT: how to pay (Kaspa, or the card on mainnet), which address pays (the Chatting
//     Address last, another that can pay the default, a tap only), the card buy as kUSDT only;
//   - Buy Kaspa with kUSDT: none held blocks Buy and offers Buy kUSDT, the "where" step never
//     blocks, full coin names;
//   - audit fixes: the deposit recorded on send (pending on an unknown outcome), ChangeNOW's
//     fromAmount, Swap kUSDT instead through the address step, the previewed payout exactly, the
//     card buy's own-address check, the QR drawn once; Add to Portfolio carries its currency.
// Run: node tools/test-ios-swaps-sell-buy.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const SF = await import("../src/swap-sell-from.js");
const SQ = await import("../shared/ui/swap-quote.js");
const { QUANTUM_INDEX_BASE } = await import("../shared/engine/quantum.js");
const swaps = read("src/swaps.js");
const buy = read("src/buy-kaspa.js");
const css = read("src/swaps.css");
const KAS = 100_000_000n;
const Q0 = QUANTUM_INDEX_BASE;

const chatting = { address: "kaspa:qchat", balanceSompi: 5n * KAS };
const entries = [
  { index: 0, address: "kaspa:qa0", label: "Address #1", balanceSompi: KAS / 2n, hidden: false },
  { index: 1, address: "kaspa:qa1", label: "Address #2", balanceSompi: 10n * KAS, hidden: false },
  { index: 2, address: "kaspa:qa2", label: "Address #3", balanceSompi: 2n * KAS, hidden: true },
  { index: 3, address: "kaspa:qa3", label: "Address #4", balanceSompi: 0n, hidden: false },
  { index: 4, address: "kaspa:qa4", label: "Address #5", balanceSompi: 0n, hidden: true },
  { index: Q0, address: "kaspa:pq0", label: "Quantum #1", balanceSompi: 3n * KAS, hidden: false },
  { index: Q0 + 1, address: "kaspa:pq1", label: "Quantum #2", balanceSompi: 0n, hidden: false },
];
const units = { "kaspa:qa4": 2_000_000n, "kaspa:qchat": 1_000_000n };
const unitsOf = (a) => units[a] ?? 0n;

// --- Pure rules ----------------------------------------------------------------------------------

await check("Sell lists every address holding Kaspa: the Chatting Address first, then regular, then quantum (K 09c9e601)", () => {
  const list = SF.sellFromChoices({ anyCoin: true, chatting, entries, unitsOf });
  assert.deepEqual(list.map((c) => c.target.label), ["Chatting Address", "Address #1", "Address #2", "Address #3", "Address #5", "Quantum #1"]);
  assert.equal(list[0].target.units, 1_000_000n, "the Chatting Address's kUSDT");
  const q = list.find((c) => c.target.label === "Quantum #1");
  assert.equal(q.quantum, "protected");
  assert.equal(q.blocked, false, "Sell can go from a quantum address");
  const spent = SF.sellFromChoices({ anyCoin: true, chatting, entries, unitsOf, quantumSpent: (a) => a === "kaspa:pq0" });
  assert.equal(spent.find((c) => c.target.label === "Quantum #1").quantum, "revealedWithFunds");
});

await check("Buy kUSDT: the Chatting Address last, pickable, never the default; funded quantum locked (K efebfbf2)", () => {
  const list = SF.sellFromChoices({ anyCoin: false, chatting, entries, unitsOf });
  assert.deepEqual(list.map((c) => c.target.label), ["Address #1", "Address #2", "Address #3", "Address #5", "Chatting Address", "Quantum #1"]);
  assert.equal(list.find((c) => c.target.label === "Chatting Address").blocked, false);
  assert.equal(list.find((c) => c.target.label === "Quantum #1").blocked, true);
  const fallback = { label: "Chatting Address", address: chatting.address, spendingIndex: null };
  // Address #1 holds no more than the 1.8 KAS a buy keeps: Address #2 is the default
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: fallback, choices: list }).label, "Address #2");
  // the Chatting Address tapped by the person stays; not tapped, it gives way (K-Desktop caf31b5 #1)
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: fallback, picked: true, choices: list }), null);
  // a quantum pick (from Sell) isn't valid here: replaced (M5)
  const quantum = { label: "Quantum #1", address: "kaspa:pq0", spendingIndex: Q0 };
  assert.equal(SF.hasValidSellPick({ target: quantum, choices: list }), false);
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: quantum, choices: list }).label, "Address #2");
  // no other address can pay: the Chatting Address
  const none = SF.sellFromChoices({ anyCoin: false, chatting, entries: [entries[5]] });
  assert.equal(SF.defaultSellPick({ anyCoin: false, target: fallback, choices: none }).label, "Chatting Address");
  // Sell keeps a valid pick as it is
  assert.equal(SF.defaultSellPick({ anyCoin: true, target: fallback, choices: SF.sellFromChoices({ anyCoin: true, chatting, entries }) }), null);
});

await check("K's words, exactly", () => {
  assert.equal(SF.SELL_FROM_TEXT.sellQuestion, "Where are you selling from?");
  assert.equal(SF.SELL_FROM_TEXT.buyKusdtQuestion, "Which address pays for the kUSDT?");
  assert.equal(SF.SELL_FROM_TEXT.sellNote, "Your Kaspa is sent from this address.");
  assert.equal(SF.SELL_FROM_TEXT.buyKusdtNote, "Your Kaspa is sent from this address, and your kUSDT lands on that same address.");
  assert.equal(SF.SELL_FROM_TEXT.quantumBlocked, "kUSDT can't be held on a quantum-protected address, so it can't pay for kUSDT.");
  assert.equal(SF.SELL_FROM_TEXT.noKusdtFootnote, "To sell for kUSDT, pick a regular address: kUSDT can't be held on a quantum-protected one.");
  assert.equal(SF.needsMoreToBuyText(), "Needs more than 1.8 KAS to buy kUSDT.");
  assert.equal(SF.NO_KUSDT_TEXT.none, "You don't have any kUSDT. Buy kUSDT first, then use it to buy Kaspa.");
  assert.equal(SF.NO_KUSDT_TEXT.failed, "K couldn't check your kUSDT balance. Try again in a moment, or buy kUSDT first.");
  assert.equal(SF.BUY_KUSDT_HOW_TEXT.question, "How do you want to pay for kUSDT?");
  assert.equal(SF.BUY_KUSDT_HOW_TEXT.kaspaTitle, "Pay with Kaspa");
  assert.equal(SF.BUY_KUSDT_HOW_TEXT.cardTitle, "Pay with Debit Card");
  assert.equal(SF.SWAP_GUARD_TEXT.payoutUnset, "K couldn't set up the address your Kaspa lands on. Nothing was sent. Try again.");
  assert.equal(SF.SWAP_GUARD_TEXT.cardBuyNotOwn, "This address isn't one of this account's addresses, so K won't buy to it. Pick another address.");
  assert.equal(SF.SWAP_GUARD_TEXT.lockedSourceNotInAccount, "This address isn't part of the account you're signed in to.");
});

await check("Sell's coins: kUSDT from a regular address, the Chatting Address too, never quantum (K efebfbf2)", () => {
  assert.equal(SF.sellOffersKusdt(null), false);
  assert.equal(SF.sellOffersKusdt({ address: "kaspa:qchat", spendingIndex: null }), true);
  assert.equal(SF.sellOffersKusdt({ address: "kaspa:qa1", spendingIndex: 1 }), true);
  assert.equal(SF.sellOffersKusdt({ address: "kaspa:pq0", spendingIndex: Q0 }), false);
});

await check("a sale's refund address: the regular address sold from (if it's this account's), else the Chatting Address", () => {
  const own = () => "kaspa:qa1";
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting: "kaspa:qchat", addressAt: own }), "kaspa:qa1");
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qother", spendingIndex: 1 }, chatting: "kaspa:qchat", addressAt: own }), "kaspa:qchat", "another account's: the Chatting Address (K e0ecf6ec)");
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:pq0", spendingIndex: Q0 }, chatting: "kaspa:qchat" }), "kaspa:qchat");
  assert.equal(SF.saleRefundAddress({ fromIsKas: false, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting: "kaspa:qchat" }), null);
});

await check("the order's red notes: an oversized sale, a kUSDT buy with too little", () => {
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 3n * KAS, typedSompi: 5n * KAS, label: "Quantum #1" }), "Quantum #1 has 3 KAS, less than this sale.");
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 3n * KAS, typedSompi: 3n * KAS }), null);
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: null, typedSompi: 5n * KAS }), null, "not known yet");
  assert.equal(SF.sellShortfallText({ kusdt: true, kasSends: true, kasSompi: KAS / 2n, label: "Address #1" }),
    "Address #1 has 0.5 KAS. Buying kUSDT needs more than 1.8 KAS on this address, so this purchase can't be done.");
});

await check("Send KAS from K's source: locked to the sale's address, checked by address", () => {
  assert.deepEqual(SF.sellSendSource({ address: "kaspa:pq0", spendingIndex: Q0 }), { spendingIndex: Q0, address: "kaspa:pq0", locked: true });
  assert.deepEqual(SF.sellSendSource(undefined), { spendingIndex: null, address: null, locked: false });
  assert.equal(SF.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "KASPA:QA1" }), false);
  assert.equal(SF.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "kaspa:qother" }), true);
  assert.equal(SF.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "" }), true, "can't derive: refused");
});

await check("the card buy's own-address check (K e0ecf6ec isOwnRegularAddress)", () => {
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qchat", spendingIndex: null, chatting: "kaspa:qchat" }), true);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qchat", spendingIndex: null, chatting: "kaspa:qelse" }), false);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qa1", spendingIndex: 1, derivedAddress: "kaspa:qa1" }), true);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qa1", spendingIndex: 1, derivedAddress: "kaspa:qx" }), false);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:pq0", spendingIndex: Q0, derivedAddress: "kaspa:pq0" }), false, "never a quantum slot");
});

await check("Buy Kaspa with kUSDT: none held blocks once known; the where step picks the address holding most, never over a tap (K 4ada9c85)", () => {
  assert.equal(SF.lacksKusdtToPay({ kusdt: true, holdingsKnown: true, units: 0n }), true);
  assert.equal(SF.lacksKusdtToPay({ kusdt: true, holdingsKnown: false, units: 0n }), false, "not known: never blocked");
  assert.equal(SF.lacksKusdtToPay({ kusdt: true, holdingsKnown: true, units: 1n }), false);
  assert.equal(SF.lacksKusdtToPay({ kusdt: true, kasIsSendSide: true, holdingsKnown: true, units: 0n }), false, "selling Kaspa isn't paying with kUSDT");
  const choices = [{ address: "kaspa:qchat", spendingIndex: null, units: 0n }, { address: "kaspa:qa1", spendingIndex: 1, units: 5n }, { address: "kaspa:qa2", spendingIndex: 2, units: 9n }];
  assert.equal(SF.kusdtHoldingPick({ choices, pickedAddress: "kaspa:qchat" }).pick.address, "kaspa:qa2");
  assert.equal(SF.kusdtHoldingPick({ choices, pickedAddress: "kaspa:qchat", pickedByPerson: true }), null);
  assert.equal(SF.kusdtHoldingPick({ choices, pickedAddress: "kaspa:qa1" }), null, "the picked one holds some");
});

await check("Buy kUSDT's first step, the Buy sheet's row, the card's title (K 7dcef32f)", () => {
  assert.equal(SF.buyKusdtFirstStep(true), "buyKusdtHow");
  assert.equal(SF.buyKusdtFirstStep(false), "buyKusdt");
  assert.equal(SF.buyKusdtRowSubtitle(true), "Pay with Kaspa or a debit card. The kUSDT lands on one of your addresses.");
  assert.equal(SF.buyKusdtRowSubtitle(false), "Pay with Kaspa from one of your addresses. The kUSDT lands on that address.");
  assert.equal(SF.cardBuyTitle(true), "Buy kUSDT");
  assert.equal(SF.cardBuyTitle(false), "Buy Kaspa");
});

await check("the engine's deposit helpers: ChangeNOW's fromAmount, the send recorded (K-Desktop caf31b5 #5, #2)", () => {
  assert.equal(SQ.changeNowFromAmountText("100.123456789", "100", 8), "100.12345679", "Kaspa rounded up to a sompi");
  assert.equal(SQ.changeNowFromAmountText(null, "100", 8), "100", "none named: the typed figure");
  const swap = { id: "x" };
  assert.equal(SQ.recordDepositSend(swap, { txid: null, unconfirmed: true }), true);
  assert.equal(swap.kasSendUnconfirmed, true);
  assert.equal(SQ.recordDepositSend(swap, { txid: "ab" }), true);
  assert.equal(swap.kasSendTxId, "ab");
  assert.equal(swap.kasSendUnconfirmed, undefined);
  assert.equal(SQ.recordDepositSend(swap, { txid: "ab", unconfirmed: true }), false, "known sent stays sent");
});

await check("Add to Portfolio: a dollar coin's amount in dollars, another coin unpriced (K e0ecf6ec)", () => {
  const usdc = SQ.portfolioPrefill({ id: "1", fromTicker: "usdc", toTicker: "kas", fromAmount: "10", toAmount: "100", createdAt: 1 });
  assert.equal(usdc.fiatCurrency, "usd");
  assert.equal(usdc.fiatValue, 10);
  const btc = SQ.portfolioPrefill({ id: "2", fromTicker: "kas", toTicker: "btc", fromAmount: "100", toAmount: "0.0001", createdAt: 1 });
  assert.equal(btc.fiatCurrency, null);
  // passed through to the portfolio, with the unpriced marker
  assert.match(swaps, /await core\.addTransaction\(\{ \.\.\.prefill, fiatCurrency: prefill\.fiatCurrency, pricePending: prefill\.fiatCurrency === null, portfolioId: p\.id, sourceTxId \}\);/);
  assert.match(swaps, /prefill\.fiatCurrency === "usd" \? "\$" : core\.currencySymbol\(\)/);
  assert.match(swaps, /Its value fills in automatically\./);
});

// --- The wiring ----------------------------------------------------------------------------------

await check("Sell: the address step, then the coin step; kUSDT left out from a quantum address with K's note", () => {
  assert.match(swaps, /case "sell": return sellFromHtml\(true\);/);
  assert.match(swaps, /case "sellCoin": return coinChoiceHtml\(SELL_FROM_TEXT\.sellCoinQuestion, coinChoiceOffersKusdt\(\) \? "" : SELL_FROM_TEXT\.noKusdtFootnote\);/);
  assert.match(swaps, /return currentStep\(\)\.kind !== "sellCoin" \|\| sellOffersKusdt\(kusdtTarget\(\)\);/);
  assert.match(swaps, /if \(c && isTrestlyCoin\(c\) && !coinChoiceOffersKusdt\(\)\) return;\n\s+if \(c\) choosePair\(c, currentStep\(\)\.kind === "sellCoin"\);/);
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: "sellCoin" \}\);/);
  // a locked (quantum) row can't be picked; only a tap is the person's pick
  assert.match(swaps, /if \(!c \|\| c\.blocked\) return;\n\s+setKusdtFrom\(c\.target\);\n\s+state\.kusdtFromPickedByPerson = true;/);
  // the saved list at once, then the node's, reused for 20 s
  assert.match(swaps, /savedSellFromEntries\(\)\.then\(\(saved\) => \{/);
  assert.match(swaps, /if \(!st\.loading && \(!st\.live \|\| Date\.now\(\) - st\.at > SELL_FROM_REUSE_MS\)\) loadSellFromLive\(st\);/);
  assert.match(swaps, /c\.blocked \? LOCK : on \? ICONS\.checkmark : ""/, "a lock on a locked row");
});

await check("a ChangeNOW sale: the refund address, the sold-from kept on the order, Send KAS from K locked and checked", () => {
  assert.match(swaps, /const refundAddress = saleRefundAddress\(\{ fromIsKas: from\.ticker === "kas", target: soldFrom, chatting: main, addressAt: \(\) => soldFromOwn \}\);/);
  assert.match(swaps, /\.create\(from, to, amountStr, address, null, refundAddress\);/);
  assert.match(swaps, /soldFrom: \{ label: soldFrom\.label, address: soldFrom\.address, spendingIndex: soldFrom\.spendingIndex \?\? null \}/);
  assert.match(swaps, /const from = sellSendSource\(swap\.soldFrom\);/);
  assert.match(swaps, /if \(lockedSourceMismatch\(\{ expectedAddress: from\.address, derivedAddress \}\)\) \{ toast\(SWAP_GUARD_TEXT\.lockedSourceNotInAccount\); return; \}/);
  assert.match(swaps, /source, fromAddress, lockedSource: from\.locked, navTitle: "Send Kaspa",/);
  // the oversized sale in red, from the picked address's own Kaspa
  assert.match(swaps, /const address = isKusdt\(\) \|\| state\.kasIsSendSide \? kusdtTarget\(\)\?\.address : null;/);
  assert.match(swaps, /const shortfall = state\.kasIsSendSide \? sellShortfallText\(\{/);
  assert.match(css, /\.swap-max-note\.swap-shortfall \{ color: #ff453a;/);
  // no Swap From row on the order any more
  assert.doesNotMatch(swaps, /data-swap-kusdt-from|openKusdtFromPicker/);
});

await check("Buy kUSDT: how to pay where the card is offered, then the address step, then the order; the card as kUSDT only", () => {
  assert.match(swaps, /if \(state\.flowStart === "buyKusdtHow"\) state\.flowStart = buyKusdtFirstStep\(cardBuyOffered\(\)\);/);
  assert.match(swaps, /case "buyKusdt": return sellFromHtml\(false\);/);
  assert.match(swaps, /case "buyKusdtHow": return buyKusdtHowHtml\(\);/);
  assert.match(swaps, /\$\{cardBuyOffered\(\) \? row\("card", BUY_KUSDT_HOW_TEXT\.cardTitle/);
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: "buyKusdt" \}\);/);
  assert.match(swaps, /openDebitCardBuy\(\{ kusdtOnly: true, stack: true \}\);/);
  assert.match(swaps, /const pick = defaultSellPick\(\{ anyCoin, target: kusdtTarget\(\), picked: state\.kusdtFromPickedByPerson, choices, kept: KAS_KEPT_FOR_BUY \}\);/);
  assert.match(buy, /title: cardBuyTitle\(kusdtOnly\), leading: "Cancel", full: true, stack,/);
});

await check("Buy Kaspa with kUSDT: none held turns Buy off with the note and Buy kUSDT; the where step never blocks", () => {
  assert.match(swaps, /const canSwap = state\.estimate\.status === "success" && !busy && \(!kusdt \|\| state\.kusdtQuote != null\) && !lacksKusdt;/);
  assert.match(swaps, /noKusdtNoteText\(\{ failed: kusdtHoldingsState\(\)\.failed \}\)/);
  assert.match(swaps, /<button class="big" data-swap-buy-kusdt-first>\$\{esc\(NO_KUSDT_TEXT\.buyKusdt\)\}<\/button>/);
  assert.match(swaps, /state\.flowStart = "buy";\n\s+state\.flowPath = \[\{ kind: buyKusdtFirstStep\(cardBuyOffered\(\)\) \}\];/, "Back returns to what to pay with");
  assert.match(swaps, /const best = kusdtHoldingPick\(\{ choices: state\.kusdtDestinations, pickedAddress: kusdtTarget\(\)\?\.address, pickedByPerson: state\.kusdtFromPickedByPerson \}\);/);
  assert.match(swaps, /resetPickedAddressUnlessListed\(state\.kusdtDestinations\);/, "M5");
  // full coin names: the chip wraps, the title takes two lines
  assert.match(swaps, /classList\.toggle\("swap-form-title", state\.agreed && step\.kind === "form"\)/);
  assert.match(css, /\.panel-bar \.nav-title\.swap-form-title \{/);
  assert.match(css, /-webkit-line-clamp: 2;/);
  assert.match(css, /\.swap-card-row \.swap-badge \{ flex: 0 1 auto; min-width: 0; border-radius: 18px; white-space: normal; \}/);
});

await check("audit fixes: the deposit recorded on send, ChangeNOW's fromAmount, the previewed payout exactly, Swap kUSDT instead", () => {
  assert.match(swaps, /if \(!recordDepositSend\(order, what\)\) return;/);
  assert.match(swaps, /onSent: \(\{ txid \} = \{\}\) => note\(\{ txid \}\),/);
  assert.match(swaps, /onOutcomeUnknown: \(\{ txid \} = \{\}\) => note\(\{ txid, unconfirmed: true \}\),/);
  assert.match(swaps, /if \(swap\.kasSendUnconfirmed\) \{/);
  assert.match(swaps, /data-swap-check-status=/);
  assert.doesNotMatch(swaps, /markSent/);
  assert.match(swaps, /const fromAmount = changeNowFromAmountText\(response\.fromAmount, amountStr, from\.ticker === "kas" \? 8 : 18\);/);
  assert.match(swaps, /if \(!previewed\) throw new Error\(SWAP_GUARD_TEXT\.payoutUnset\);/);
  assert.match(swaps, /if \(!reserved\?\.address \|\| reserved\.address\.toLowerCase\(\) !== previewed\.toLowerCase\(\)\) throw new Error\(SWAP_GUARD_TEXT\.payoutUnset\);/);
  assert.match(swaps, /if \(!isOwnRegularAddress\(\{ address: state\.payoutOverride\.address, spendingIndex: index, chatting: main, derivedAddress \}\)\) throw new Error\(SWAP_GUARD_TEXT\.payoutUnset\);/);
  // a slot that can't be checked (wallet.js throws K's words) refuses, nothing created; the held
  // preview is let go when Buy/Sell closes
  assert.match(swaps, /const refused = error\?\.code === wallet\.PAYOUT_CHANGED \|\| error\?\.code === wallet\.FRESH_SLOT_UNAVAILABLE \|\| error\?\.message === SWAP_GUARD_TEXT\.payoutUnset;/);
  assert.match(swaps, /state\.payoutError = String\(error\?\.message \|\| SWAP_GUARD_TEXT\.payoutUnset\);/);
  assert.match(swaps, /wallet\.releaseFreshSlot\(wallet\.FRESH_SLOT_PURPOSE\.swapPayout, accountId\)/);
  assert.match(swaps, /if \(t\.closest\("\[data-swap-pick-kusdt\]"\)\) \{ swapKusdtInstead\(\); return; \}/);
  assert.match(swaps, /state\.flowStart = "buyKusdt";\n\s+state\.flowPath = \[\];\n\s+preparePair\(KUSDT_COIN, true\);/);
  // the QR drawn once per deposit address
  assert.match(swaps, /const swapQrCache = new Map\(\);/);
  assert.match(swaps, /function drawQrs\(root\) \{ paintSwapQrs\(root\); \}/);
  // Trestly's holds end early only with this page's coins
  assert.match(read("src/swap-kusdt.js"), /heldOutpoints: \(\) => wallet\.heldOutpointKeys\(\),/);
});

await check("the Buy sheet: Buy kUSDT on every network, its subtitle where the card is offered", () => {
  assert.match(buy, /if \(IS_TESTNET && !offersKusdt\) \{ openBuySell\("buy"\); return; \}/);
  assert.match(buy, /subtitle: buyKusdtRowSubtitle\(cardBuyOffered\(\)\)/);
  assert.match(buy, /onClick: \(\) => openBuySell\("buyKusdtHow"\)/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
