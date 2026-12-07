// Buy and Sell since K-Desktop Build 375-383 (K iOS 09c9e601, e0ecf6ec, 4ada9c85; K-Desktop 14489c5,
// 6dfa609, e88ea0a, caf31b5, 53c3faa), in the extension. Pure rules from src/swap-sell-from.js and
// shared/ui/swap-quote.js evaluated, the wiring in src/swaps.js and src/swaps.css read as text.
// Nothing here reaches a network. Covers:
//   - Sell asks the address first, then the coin; Send KAS from K locked to it, checked by address;
//     the refund address; an oversized sale said in red; full coin names;
//   - audit fixes: the deposit recorded on send (pending on an unknown outcome), ChangeNOW's
//     fromAmount, the previewed payout exactly, a picked payout's own-address check, the QR drawn
//     once; Add to Portfolio carries its currency.
// Buy kUSDT, Buy Kaspa with kUSDT and the card buy went with Trestly (K iOS cf8b57dd, owner 2026-12-07).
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

// --- Pure rules ----------------------------------------------------------------------------------

await check("Sell lists every address holding Kaspa: the Chatting Address first, then regular, then quantum (K 09c9e601)", () => {
  const list = SF.sellFromChoices({ chatting, entries });
  assert.deepEqual(list.map((c) => c.target.label), ["Chatting Address", "Address #1", "Address #2", "Address #3", "Quantum #1"]);
  assert.equal(list[0].kasSompi, 5n * KAS);
  const q = list.find((c) => c.target.label === "Quantum #1");
  assert.equal(q.quantum, "protected");
  assert.equal(q.blocked, false, "Sell can go from a quantum address");
  assert.ok(list.every((c) => !c.blocked));
  // an unknown Chatting Address balance stays unknown
  assert.equal(SF.sellFromChoices({ chatting: { address: "kaspa:qchat", balanceSompi: null }, entries: [] })[0].kasSompi, null);
  const spent = SF.sellFromChoices({ chatting, entries, quantumSpent: (a) => a === "kaspa:pq0" });
  assert.equal(spent.find((c) => c.target.label === "Quantum #1").quantum, "revealedWithFunds");
});

await check("Sell's default: a valid pick stays; else the first address holding Kaspa", () => {
  const list = SF.sellFromChoices({ chatting, entries });
  const fallback = { label: "Chatting Address", address: chatting.address, spendingIndex: null };
  assert.equal(SF.defaultSellPick({ target: fallback, choices: list }), null);
  const gone = { label: "Old", address: "kaspa:qgone", spendingIndex: 9 };
  assert.equal(SF.hasValidSellPick({ target: gone, choices: list }), false);
  assert.equal(SF.defaultSellPick({ target: gone, choices: list }).label, "Chatting Address");
  const empty = SF.sellFromChoices({ chatting: { address: "kaspa:qchat", balanceSompi: 0n }, entries: [entries[1]] });
  assert.equal(SF.defaultSellPick({ target: null, choices: empty }).label, "Address #2", "one holding Kaspa first");
  assert.equal(SF.kasAmountLabel(123_450_000_000n), "1,234.5 KAS");
});

await check("K's words, exactly", () => {
  assert.equal(SF.SELL_FROM_TEXT.sellQuestion, "Where are you selling from?");
  assert.equal(SF.SELL_FROM_TEXT.sellNote, "Your Kaspa is sent from this address.");
  assert.equal(SF.SELL_FROM_TEXT.sellCoinQuestion, "What do you want for your Kaspa?");
  for (const gone of ["buyKusdtQuestion", "buyKusdtNote", "quantumBlocked", "noKusdtFootnote"]) assert.equal(SF.SELL_FROM_TEXT[gone], undefined, gone);
  for (const gone of ["needsMoreToBuyText", "NO_KUSDT_TEXT", "BUY_KUSDT_HOW_TEXT", "sellOffersKusdt", "lacksKusdtToPay", "kusdtHoldingPick", "buyKusdtFirstStep"]) assert.equal(SF[gone], undefined, gone);
  assert.equal(SF.SWAP_GUARD_TEXT.payoutUnset, "K couldn't set up the address your Kaspa lands on. Nothing was sent. Try again.");
  assert.equal(SF.SWAP_GUARD_TEXT.lockedSourceNotInAccount, "This address isn't part of the account you're signed in to.");
});

await check("a sale's refund address: the regular address sold from (if it's this account's), else the Chatting Address", () => {
  const own = () => "kaspa:qa1";
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting: "kaspa:qchat", addressAt: own }), "kaspa:qa1");
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:qother", spendingIndex: 1 }, chatting: "kaspa:qchat", addressAt: own }), "kaspa:qchat", "another account's: the Chatting Address (K e0ecf6ec)");
  assert.equal(SF.saleRefundAddress({ fromIsKas: true, target: { address: "kaspa:pq0", spendingIndex: Q0 }, chatting: "kaspa:qchat" }), "kaspa:qchat");
  assert.equal(SF.saleRefundAddress({ fromIsKas: false, target: { address: "kaspa:qa1", spendingIndex: 1 }, chatting: "kaspa:qchat" }), null);
});

await check("the order's red note: an oversized sale", () => {
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 3n * KAS, typedSompi: 5n * KAS, label: "Quantum #1" }), "Quantum #1 has 3 KAS, less than this sale.");
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: 3n * KAS, typedSompi: 3n * KAS }), null);
  assert.equal(SF.sellShortfallText({ kasSends: true, kasSompi: null, typedSompi: 5n * KAS }), null, "not known yet");
  assert.equal(SF.sellShortfallText({ kasSends: false, kasSompi: 3n * KAS, typedSompi: 5n * KAS }), null, "Kaspa isn't what's sent");
});

await check("Send KAS from K's source: locked to the sale's address, checked by address", () => {
  assert.deepEqual(SF.sellSendSource({ address: "kaspa:pq0", spendingIndex: Q0 }), { spendingIndex: Q0, address: "kaspa:pq0", locked: true });
  assert.deepEqual(SF.sellSendSource(undefined), { spendingIndex: null, address: null, locked: false });
  assert.equal(SF.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "KASPA:QA1" }), false);
  assert.equal(SF.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "kaspa:qother" }), true);
  assert.equal(SF.lockedSourceMismatch({ expectedAddress: "kaspa:qa1", derivedAddress: "" }), true, "can't derive: refused");
});

await check("a picked payout's own-address check (K e0ecf6ec isOwnRegularAddress)", () => {
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qchat", spendingIndex: null, chatting: "kaspa:qchat" }), true);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qchat", spendingIndex: null, chatting: "kaspa:qelse" }), false);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qa1", spendingIndex: 1, derivedAddress: "kaspa:qa1" }), true);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:qa1", spendingIndex: 1, derivedAddress: "kaspa:qx" }), false);
  assert.equal(SF.isOwnRegularAddress({ address: "kaspa:pq0", spendingIndex: Q0, derivedAddress: "kaspa:pq0" }), false, "never a quantum slot");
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
  // the same two steps as a transaction's since K iOS 5d9bb760 (tools/test-ios-46bde0ad-portfolio.mjs)
  assert.match(swaps, /showAddSwapToPortfolio\(swap, \{/);
});

// --- The wiring ----------------------------------------------------------------------------------

await check("Sell: the address step, then the coin step, every ChangeNOW coin", () => {
  assert.match(swaps, /case "sell": return sellFromHtml\(\);/);
  assert.match(swaps, /case "sellCoin": return coinChoiceHtml\(SELL_FROM_TEXT\.sellCoinQuestion\);/);
  assert.match(swaps, /const c = coinByKey\(choice\.dataset\.swapChoice\);\n\s+if \(c\) choosePair\(c, currentStep\(\)\.kind === "sellCoin"\);/);
  assert.match(swaps, /state\.flowPath\.push\(\{ kind: "sellCoin" \}\);/);
  assert.match(swaps, /if \(!c \|\| c\.blocked\) return;\n\s+setSaleFrom\(c\.target\);/);
  // the saved list at once, then the node's, reused for 20 s
  assert.match(swaps, /savedSellFromEntries\(\)\.then\(\(saved\) => \{/);
  assert.match(swaps, /if \(!st\.loading && \(!st\.live \|\| Date\.now\(\) - st\.at > SELL_FROM_REUSE_MS\)\) loadSellFromLive\(st\);/);
  assert.doesNotMatch(swaps, /coinChoiceOffersKusdt|sellOffersKusdt|isTrestlyCoin|KUSDT_COIN/);
});

await check("a ChangeNOW sale: the refund address, the sold-from kept on the order, Send KAS from K locked and checked", () => {
  assert.match(swaps, /const refundAddress = saleRefundAddress\(\{ fromIsKas: from\.ticker === "kas", target: soldFrom, chatting: main, addressAt: \(\) => soldFromOwn \}\);/);
  assert.match(swaps, /\.create\(from, to, amountStr, address, null, refundAddress\);/);
  assert.match(swaps, /soldFrom: \{ label: soldFrom\.label, address: soldFrom\.address, spendingIndex: soldFrom\.spendingIndex \?\? null \}/);
  assert.match(swaps, /const from = sellSendSource\(swap\.soldFrom\);/);
  assert.match(swaps, /if \(lockedSourceMismatch\(\{ expectedAddress: from\.address, derivedAddress \}\)\) \{ toast\(SWAP_GUARD_TEXT\.lockedSourceNotInAccount\); return; \}/);
  assert.match(swaps, /source, fromAddress, lockedSource: from\.locked, navTitle: "Send Kaspa",/);
  // the oversized sale in red, from the picked address's own Kaspa
  assert.match(swaps, /const address = state\.kasIsSendSide \? saleTarget\(\)\?\.address : null;/);
  assert.match(swaps, /const shortfall = state\.kasIsSendSide && !other \? sellShortfallText\(\{/);
  assert.match(css, /\.swap-max-note\.swap-shortfall \{ color: #ff453a;/);
  // no Swap From row on the order any more
  assert.doesNotMatch(swaps, /data-swap-kusdt-from|openKusdtFromPicker/);
});

await check("full coin names: the chip wraps, the order's title takes two lines (K 4ada9c85)", () => {
  assert.match(swaps, /classList\.toggle\("swap-form-title", state\.agreed && step\.kind === "form"\)/);
  assert.match(css, /\.panel-bar \.nav-title\.swap-form-title \{/);
  assert.match(css, /-webkit-line-clamp: 2;/);
  assert.match(css, /\.swap-card-row \.swap-badge \{ flex: 0 1 auto; min-width: 0; border-radius: 18px; white-space: normal; \}/);
  assert.doesNotMatch(css, /swap-no-kusdt|swap-how-card|swap-sending|swap-blocked-note/);
});

await check("audit fixes: the deposit recorded on send, ChangeNOW's fromAmount, the previewed payout exactly", () => {
  assert.match(swaps, /const note = \(what\) => changeHistory\(\(list\) => recordDepositSend\(/);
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
  assert.doesNotMatch(swaps, /data-swap-pick-kusdt|swapKusdtInstead|Use kUSDT Instead/);
  // the QR drawn once per deposit address
  assert.match(swaps, /const swapQrCache = new Map\(\);/);
  assert.match(swaps, /function drawQrs\(root\) \{ paintSwapQrs\(root\); \}/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
