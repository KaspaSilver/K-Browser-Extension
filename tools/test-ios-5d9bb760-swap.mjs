// The Wallet's Swap and Buy (K iOS 5d9bb760, 46bde0ad, owner 2026-12-01; K-Desktop d0adeed, 76e344e):
// src/swaps.js's real screens, driven by clicks on a small page (tools/mini-dom.mjs). The wallet,
// ChangeNOW and Trestly's pool answer from here; nothing reaches a network.
// Run: node tools/test-ios-5d9bb760-swap.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules, settle, makeEvent } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const page = installPage();
const MAIN = "kaspa:qchatting0000000000000000000000000000000000000000000000000";
const OWN = { 0: "kaspa:qown0", 1: "kaspa:qown1", 7: "kaspa:qfresh7" };
const KAS = 100_000_000n;
const TXID = "ab".repeat(32);

// --- what the screens call ------------------------------------------------------------------------
const calls = { reserved: 0, released: 0, sends: [], bell: [], notes: [] };
const world = { balances: { [MAIN]: 5n * KAS, [OWN[0]]: 2n * KAS, [OWN[1]]: 50n * KAS }, units: {}, trade: null };
const rows = () => [0, 1].map((index) => ({ index, address: OWN[index], label: `Address #${index + 1}`, balanceSompi: world.balances[OWN[index]], hidden: false, quantum: false, spent: false }));
stubModules(root, {
  "src/vault.js": { readAccounts: async () => ({ activeAccountId: "a1", accounts: [{ id: "a1" }] }) },
  "src/wallet.js": {
    cachedAddresses: async () => ({ main: MAIN, spending: { 0: OWN[0], 1: OWN[1] } }), cachedBalances: async () => null, spendingState: async () => null,
    labelFor: (s, i) => `Address #${i + 1}`, isQuantumIndex: (i) => i >= 1_000_000, formatKas: String,
    nextSwapPayoutAddress: async () => ({ index: 7, address: OWN[7] }),
    reserveSwapPayoutAddress: async (shown) => { calls.reserved += 1; return shown; },
    swapPayoutAddressAt: async (i) => OWN[i], releaseFreshSlot: () => { calls.released += 1; }, FRESH_SLOT_PURPOSE: { swapPayout: "swapPayout" },
    PAYOUT_CHANGED: "PAYOUT_CHANGED", FRESH_SLOT_UNAVAILABLE: "FRESH_SLOT_UNAVAILABLE",
    spendingList: async () => ({ accountId: "a1", rows: rows() }), balancesFor: async (list) => Object.fromEntries(list.map((a) => [a, world.balances[a] ?? 0n])),
    spendableSompiAt: async (a) => world.balances[a] ?? 0n,
    // one transaction's Max after a 0.0001 KAS fee; an ordinary send's fee the same here (a sale's
    // Max is what such a send can pay, audit 2026-12-05 S1: tools/test-audit-2026-12-05-swap.mjs)
    estimateMax: async ({ address }) => ({ amountSompi: (world.balances[address] ?? 0n) - 10_000n, totalSompi: world.balances[address] ?? 0n }),
    estimateFee: async () => ({ policyKas: 0.0001, sdkBaseKas: 0.000001, coinsLeftBehind: 0 }), knownUsedState: async () => true, addressUsed: async () => true, explorerTxUrl: (t) => `https://explorer/${t}`,
  },
  "src/kusdt.js": { kusdt: () => ({ lastRefreshed: 1, error: null, followTrade() {}, heldHoldings: () => [] }), kusdtListedIndices: () => [] },
  "src/swap-kusdt.js": {
    swapTrade: () => ({ prepare: async () => ({ quote: "1000000" }) }), kusdtUnitsAt: (a) => world.units[a] ?? 0n, kusdtHoldingsFresh: async () => {}, kusdtFromChoices: async () => [],
    trestlyTermsUrl: () => "https://trestly.io/terms", runKusdtSwap: (args) => world.trade(args),
    noteKusdtSwap: (n) => calls.notes.push(n), noteMaybeSentSwap: (n) => calls.bell.push(n),
  },
  "src/manage.js": {}, "src/send.js": { showSend: (opts) => calls.sends.push(opts) }, "src/dock.js": {}, "src/send-pieces.js": {},
  "src/account-backup.js": {}, "src/portfolio.js": { showAddSwapToPortfolio: (swap, opts) => calls.sends.push({ portfolio: swap.id, opts }) },
  "shared/engine/qr.js": { drawKaspaQr: async () => {} },
});
// ChangeNOW through the relay
const requests = [];
let answerCreate = null; // (body) => response, or a promise of it
let statusAnswer = { status: "waiting" };
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  if (target.endsWith("__swap")) return ok("on");
  requests.push({ url: target, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
  if (/estimated-amount/.test(target)) { const amount = Number(new URL(target).searchParams.get("fromAmount")); return ok({ fromAmount: amount, toAmount: amount * 20, flow: "standard" }); }
  if (/min-amount/.test(target)) return ok({ minAmount: 1 });
  if (/by-id/.test(target)) return ok(statusAnswer);
  if ((init.method || "").toUpperCase() === "POST") return ok(await answerCreate(JSON.parse(init.body)));
  return ok({});
};
const creates = () => requests.filter((r) => r.method === "POST");
const goodAnswer = (id) => (body) => ({ id, payinAddress: `payin-${id}`, payoutAddress: body.address, fromCurrency: body.fromCurrency, toCurrency: body.toCurrency, fromNetwork: body.fromNetwork, toNetwork: body.toNetwork, fromAmount: Number(body.fromAmount), toAmount: "400.50000000" });

const swaps = await import("../src/swaps.js");
const START = await import("../src/swap-start.js");
const SF = await import("../src/swap-sell-from.js");
const HISTORY = await import("../src/swap-history.js");
const { swapPortfolioCandidate } = await import("../src/swap-portfolio.js");
const { showBuyStart } = await import("../src/buy-kaspa.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
  for (const el of page.document.querySelectorAll(".panel-backdrop, .sheet-backdrop, .alert-backdrop")) el.remove();
  await settle();
}
const panels = () => page.document.querySelectorAll(".panel-backdrop");
const top = () => panels().at(-1)?.querySelector(".panel");
const $ = (s) => top().querySelector(s);
const text = () => top().textContent.replace(/\s+/g, " ").trim();
const title = () => $(".nav-title").textContent;
const bar = () => $(".panel-bar").children.map((c) => c.textContent.trim());
const click = async (s) => { const el = typeof s === "string" ? $(s) : s; assert.ok(el, `there is ${s} in: ${top() ? text() : "no panel"}`); assert.equal(el.disabled, false, `${s} is on`); el.click(); await settle(); };
const type = async (s, value) => { const el = $(s); el.value = value; el.dispatchEvent(makeEvent("input")); await settle(); };
const quoted = () => settle(560);
const agree = () => page.localStorage.setItem(`kachat-swap-agreements-v2:${MAIN.toLowerCase()}`, "true");
const history = () => HISTORY.readSwapHistory(MAIN);
const clear = () => { page.localStorage.clear(); agree(); requests.length = 0; answerCreate = goodAnswer("x1"); };

// --- the pure rules --------------------------------------------------------------------------------
await check("the words, Other Cryptos' coin picks, the delete titles", () => {
  assert.equal(START.WALLET_SWAP_TEXT.question, "What do you want to swap?");
  assert.deepEqual(START.walletSwapChoices().map((c) => [c.title, c.subtitle]), [
    ["Kaspa with kUSDT", "Swap between Kaspa and kUSDT, right on one of your addresses."],
    ["Kaspa with Other Cryptos", "Swap between Kaspa and Bitcoin, Ethereum, USDT and more."],
  ]);
  const btc = { ticker: "btc" };
  const kas = { ticker: "kas" };
  // buying Kaspa: KAS is under You Get
  assert.deepEqual(START.sideCoinPick({ coin: btc, side: "pay", kasIsSendSide: false }), { flip: false, otherCoin: btc });
  assert.deepEqual(START.sideCoinPick({ coin: btc, side: "get", kasIsSendSide: false }), { flip: true, otherCoin: btc }, "Kaspa moves to the other side");
  assert.deepEqual(START.sideCoinPick({ coin: kas, side: "pay", kasIsSendSide: false }), { flip: true, otherCoin: null });
  assert.deepEqual(START.sideCoinPick({ coin: kas, side: "get", kasIsSendSide: false }), { flip: false, otherCoin: null });
  assert.equal(START.deleteSwapsTitle(1), "Delete this swap?");
  assert.equal(START.deleteSwapsTitle(3), "Delete 3 Swaps?");
});
await check("a sale's From says when it can't send what's typed, from its Max after the fee (K bbb15042)", () => {
  const choice = (index, kas) => ({ target: { label: `#${index}`, address: `a${index}`, spendingIndex: index }, kasSompi: kas, blocked: false });
  const choices = [choice(0, 2n * KAS), choice(1, 50n * KAS), choice(2, null)];
  assert.equal(SF.hasValidSellPick({ target: choices[0].target, choices }), true, "the order says it, not the list");
  assert.equal(SF.saleIsShort({ typedSompi: 10n * KAS, maxSompi: 9n * KAS, heldSompi: 10n * KAS }), true, "Max, after the fee, is what counts");
  assert.equal(SF.saleIsShort({ typedSompi: 10n * KAS, heldSompi: 9n * KAS }), true, "what it holds while Max isn't known");
  assert.equal(SF.saleIsShort({ typedSompi: 10n * KAS }), false, "nothing known, nothing said");
  assert.equal(SF.saleIsShort({ maxSompi: 1n }), false, "nothing typed");
  assert.equal(SF.saleMostText("Address #1", 2n * KAS), "The most Address #1 can send is 2 KAS, after the network fee.");
  assert.equal(SF.SELL_FROM_TEXT.anotherWallet, "Another Wallet");
});
await check("a finished order keeps the amounts that really moved (W5); a swap's Add to Portfolio candidate", () => {
  const order = { id: "z", status: "sending", fromAmount: "25", toAmount: "400.5" };
  assert.equal(HISTORY.noteChangeNowStatus(order, { status: "exchanging", amountFrom: 1, amountTo: 2 }), true);
  assert.equal(order.toAmount, "400.5", "not before it's finished");
  assert.equal(HISTORY.noteChangeNowStatus(order, { status: "finished", amountFrom: "25.0", amountTo: 398.12345678 }), true);
  assert.deepEqual([order.fromAmount, order.toAmount], ["25", "398.12345678"]);
  assert.equal(HISTORY.noteChangeNowStatus(order, { status: "finished", amountTo: "junk" }), false, "nothing moved, nothing odd kept");
  const dollar = { id: "e1", fromTicker: "usdt", toTicker: "kas", fromAmount: "20", toAmount: "400", payoutAddress: OWN[7], createdAt: 5 };
  const c = swapPortfolioCandidate(dollar, { currency: "usd" });
  assert.deepEqual([c.type, c.amountKas, c.pricePerKas, c.sourceTxId, c.sourceAddress, c.shownId], ["buy", 400, 0.05, "changenow:e1", OWN[7], "e1"]);
  assert.equal(swapPortfolioCandidate(dollar, { currency: "eur" }).pricePerKas, null, "the day's price is looked up");
  const sale = swapPortfolioCandidate({ id: "e2", fromTicker: "kas", toTicker: "btc", fromAmount: "100", toAmount: "0.001", payinAddress: "kaspa:theirs", kasSendTxId: TXID, createdAt: 5 });
  assert.deepEqual([sale.type, sale.pricePerKas, sale.sourceAddress], ["sell", null, null], "ChangeNOW's pay-in address isn't yours");
  assert.deepEqual(sale.keys, ["changenow:e2", TXID]);
  assert.equal(swapPortfolioCandidate({ id: "e3", fromTicker: "kas", toTicker: "btc", fromAmount: "", toAmount: "1" }), null);
});

// --- the screens ------------------------------------------------------------------------------------
await check("Swap asks what first; the agreements come before either swap, both boxes, and Cancel leaves", async () => {
  page.localStorage.clear();
  let closed = 0;
  await swaps.showSwapStart({ onClose: () => { closed += 1; } });
  await settle();
  assert.equal(title(), "Swap");
  assert.match(text(), /What do you want to swap\?/);
  assert.deepEqual(bar(), ["Cancel", "Swap", ""]);
  await click('[data-start-choice="other"]');
  assert.match(text(), /Before You Swap/);
  assert.equal($("[data-swap-field]"), null, "no order before both are agreed to");
  assert.equal($("[data-swap-agree]").disabled, true);
  const box = async (kind) => { const el = $(`[data-swap-terms="${kind}"]`); el.checked = true; el.dispatchEvent(makeEvent("change")); await settle(); };
  await box("changenow");
  assert.equal($("[data-swap-agree]").disabled, true, "one isn't enough");
  await box("trestly");
  await click("[data-swap-agree]");
  assert.ok($('[data-swap-field="send"]'));
  await click("[data-close]");
  assert.equal(closed, 1);
  assert.equal(requests.length, 0, "nothing was asked of ChangeNOW");
});

await check("Other Cryptos into Kaspa: the order, where it lands, then the exchange; its deposit; Done at the top right", async () => {
  clear();
  await swaps.showSwapStart();
  await settle();
  await click('[data-start-choice="other"]');
  assert.deepEqual(bar(), ["", "Swap", "Done"]);
  assert.match(text(), /You Pay.*USDC Coin.*You Get.*Kaspa/);
  await type('[data-swap-field="send"]', "20");
  assert.equal($("[data-swap-create]").disabled, true, "not without a quote");
  await quoted();
  await click("[data-swap-create]");
  assert.equal(creates().length, 0, "the order's Swap only asks where it lands");
  assert.match(text(), /Where should your Kaspa land\?/);
  assert.equal(bar()[0], "Back");
  assert.match(text(), new RegExp(OWN[7]));
  await click("[data-swap-continue]");
  await settle(5);
  assert.equal(creates().length, 1);
  assert.equal(creates()[0].body.address, OWN[7], "exactly the address shown");
  assert.equal(calls.reserved, 1);
  assert.equal(title(), "Send Payment");
  assert.match(text(), /Send 20 USDC Coin/);
  assert.match(text(), /You get about 400\.5 Kaspa/, "no trailing zeros");
  assert.equal(history()[0].id, "x1");
  assert.equal(HISTORY.savedHistoryCount(MAIN), 1);
});

await check("a failure is said on the step that ran the swap, and goes once something changes (M1)", async () => {
  clear();
  answerCreate = (body) => ({ ...goodAnswer("bad")(body), payoutAddress: "kaspa:someone-else" });
  await swaps.showSwap({ start: "swapOther" });
  await settle();
  await type('[data-swap-field="send"]', "20");
  await quoted();
  await click("[data-swap-create]");
  await click("[data-swap-continue]");
  await settle(5);
  assert.match($(".swap-failure").textContent, /ChangeNOW's answer doesn't match this swap/);
  assert.match(text(), /Where should your Kaspa land\?/, "still on that step");
  assert.equal(history().length, 0, "its deposit address is nowhere");
  assert.equal($("[data-swap-continue]").disabled, false, "another try");
  await click("[data-swap-back]");
  assert.equal($(".swap-failure"), null);
});

await check("selling Kaspa: a payout address, then From on the order, with Max; the Review opens by itself (K bbb15042)", async () => {
  clear();
  await swaps.showSwap({ start: "swapOther" });
  await settle();
  await click("[data-swap-flip]");
  assert.match(text(), /You Pay.*Kaspa.*From ?Choose an Address.*You Get.*USDC Coin/);
  // picking Kaspa under You Get turns it back, then Bitcoin under You Get sells again
  await click('[data-swap-side="get"]');
  assert.equal(title(), "Choose a Coin");
  assert.match(text(), /What do you want to get\?/);
  assert.equal($('[data-swap-choice="kusdt"]'), null, "kUSDT is its own Swap");
  await click('[data-swap-choice="kas:kas"]');
  assert.match(text(), /You Pay.*USDC Coin.*You Get.*Kaspa/);
  assert.equal($("[data-swap-sale-from]"), null, "buying Kaspa asks where it lands, later");
  await click('[data-swap-side="get"]');
  await type("[data-side-search]", "bitcoin");
  await click('[data-swap-choice="btc:btc"]');
  assert.match(text(), /You Pay.*Kaspa.*You Get.*Bitcoin/);
  await type('[data-swap-field="send"]', "10");
  await quoted();
  assert.equal($("[data-swap-create]").disabled, true, "nowhere for the Bitcoin to go");
  await type("[data-swap-payout]", "bc1qmine");
  assert.equal($("[data-swap-create]").disabled, true, "no From yet");
  // From's list: Another Wallet, then every address holding Kaspa
  const pickFrom = async (label) => {
    await click("[data-swap-sale-from]");
    assert.equal(title(), "From");
    assert.match(text(), /Where are you selling from\?.*Another Wallet.*Chatting Address.*5 KAS.*Address #1.*2 KAS.*Address #2.*50 KAS/);
    await click(top().querySelectorAll("[data-sale-pick]").find((r) => r.textContent.includes(label)));
    await settle(5);
  };
  await pickFrom("Address #1");
  assert.equal(title(), "Swap");
  assert.match(text(), /Available: 2 KAS.*From ?Address #1/);
  assert.match(text(), /The most Address #1 can send is 1\.9999 KAS, after the network fee\./);
  assert.equal($("[data-swap-create]").disabled, true, "more than it can send");
  await click("[data-swap-max]");
  assert.equal($('[data-swap-field="send"]').value, "1.9999", "Max is after the fee");
  await type('[data-swap-field="send"]', "10");
  await quoted();
  await pickFrom("Address #2");
  assert.doesNotMatch(text(), /The most/);
  assert.equal($("[data-swap-create]").disabled, false);
  let answer;
  answerCreate = (body) => new Promise((resolve) => { answer = () => resolve(goodAnswer("sale")(body)); });
  await click("[data-swap-create]");
  // being made: From and the amounts are locked, and it stays open
  assert.equal($("[data-swap-sale-from]").disabled, true);
  assert.ok($('[data-swap-field="send"]').hasAttribute("readonly"));
  assert.equal($("[data-swap-flip]").disabled, true);
  page.window.listeners.filter((l) => l.type === "keydown").forEach((l) => l.fn(makeEvent("keydown", { key: "Escape" })));
  panels()[0].click();
  assert.equal(panels().length, 1, "a click beside it doesn't close it");
  const sendsBefore = calls.sends.length;
  answer();
  await settle(5);
  const [created] = creates();
  assert.deepEqual([created.body.address, created.body.refundAddress], ["bc1qmine", OWN[1]]);
  assert.equal(history()[0].soldFrom.address, OWN[1]);
  // straight on to Send Kaspa's Review: from that address, locked, nothing to check again
  await settle(700);
  const send = calls.sends.at(-1);
  assert.equal(calls.sends.length, sendsBefore + 1);
  assert.deepEqual([send.fromAddress, send.lockedSource, send.recipient, send.amountSompi, send.swapDeposit, send.recipientName], [OWN[1], true, "payin-sale", 10n * KAS, true, "ChangeNOW"]);
  send.onSent({ txid: TXID });
  assert.equal(history()[0].kasSendTxId, TXID);
});

await check("a sale paid from another wallet: no send, the address and QR, a refund to the Chatting Address", async () => {
  clear();
  answerCreate = goodAnswer("elsewhere");
  await swaps.showSwap({ start: "swapOther" });
  await settle();
  await click("[data-swap-flip]");
  await type("[data-swap-payout]", "0xmine");
  await type('[data-swap-field="send"]', "100");
  await quoted();
  await click("[data-swap-sale-from]");
  await click('[data-sale-pick="other"]');
  assert.match(text(), /From ?Another Wallet/);
  assert.match(text(), /If ChangeNOW has to send the Kaspa back, it goes to your Chatting Address\./);
  assert.equal($("[data-swap-max]"), null, "nothing to work a Max out from");
  const sendsBefore = calls.sends.length;
  await click("[data-swap-create]");
  await settle(700);
  const [created] = creates();
  assert.equal(created.body.refundAddress, MAIN);
  assert.equal(history()[0].soldFrom, undefined);
  assert.match(text(), /Send 100 Kaspa/);
  assert.equal($("[data-swap-send-kas]"), null, "paid from there, not from K");
  assert.equal(calls.sends.length, sendsBefore, "no send opens");
});

await check("too small an amount says the minimum in words (K bbb15042)", async () => {
  const { ChangeNowError } = await import("../shared/ui/swap-quote.js");
  const error = new ChangeNowError(400, JSON.stringify({ error: "deposit_too_small", payload: { range: { minAmount: 8.59 } } }));
  assert.equal(error.leastAmount, 8.59);
  assert.equal(new ChangeNowError(400, "nope").leastAmount, null);
});

await check("an address typed for one network goes with it", async () => {
  clear();
  await swaps.showSwap({ start: "swapOther" });
  await settle();
  await click("[data-swap-flip]");
  await type("[data-swap-payout]", "0xabc");
  await click('[data-swap-side="get"]');
  await click('[data-swap-choice="btc:btc"]');
  assert.equal($("[data-swap-payout]").value, "");
});

await check("a create still in flight when Swap closes only files its exchange; the next Swap isn't touched (W1)", async () => {
  clear();
  let answer;
  answerCreate = (body) => new Promise((resolve) => { answer = () => resolve(goodAnswer("late")(body)); });
  await swaps.showSwap({ start: "swapOther" });
  await settle();
  await type('[data-swap-field="send"]', "20");
  await quoted();
  await click("[data-swap-create]");
  await click("[data-swap-continue]");
  await settle(5);
  await click("[data-close]");
  await swaps.showSwap({ start: "swapOther" });
  await settle();
  await type('[data-swap-field="send"]', "33");
  // an order another window saved meanwhile
  const other = { id: "other", fromTicker: "btc", toTicker: "kas", fromAmount: "1", toAmount: "2", status: "waiting", createdAt: 1 };
  page.localStorage.setItem(`kachat-swap-history-v1:${MAIN.toLowerCase()}`, JSON.stringify([other]));
  answer();
  await settle(5);
  assert.deepEqual(history().map((h) => h.id), ["late", "other"], "filed, and nothing written over");
  assert.equal(title(), "Swap");
  assert.equal($('[data-swap-field="send"]').value, "33");
  assert.equal($(".swap-failure"), null);
});

await check("kUSDT: which address, KAS ⇄ kUSDT on it with a flip; the approval declines when Swap closes (M4)", async () => {
  clear();
  let trade = null;
  world.trade = (args) => new Promise((resolve, reject) => {
    trade = args;
    args.askApproval({ prepared: { side: "buy", feeAbout: "1000" }, from: "x" }).then((yes) => {
      trade.answered = yes;
      if (!yes) reject(Object.assign(new Error("declined"), { code: 4001 }));
    });
  });
  await swaps.showSwapStart();
  await settle();
  await click('[data-start-choice="kusdt"]');
  assert.match(text(), /Which address do you want to swap with\?/);
  assert.match(text(), /Your Kaspa and kUSDT both come from and land on this address\./);
  await settle(5);
  await click("[data-swap-sell-continue]");
  assert.deepEqual(bar(), ["Back", "Swap", "Done"]);
  assert.match(text(), /You Pay.*Kaspa.*You Get.*kUSDT/);
  await click("[data-swap-flip]");
  assert.match(text(), /You Pay.*kUSDT.*You Get.*Kaspa/);
  await click("[data-swap-flip]");
  await type('[data-swap-field="send"]', "10");
  await quoted();
  await click("[data-swap-create]");
  assert.equal(trade.target.address, OWN[0], "the first address that can pay");
  assert.equal(panels().length, 2, "the approval is up");
  panels()[0].querySelector(".panel-bar [data-close]").click();
  await settle(5);
  assert.equal(trade.answered, false);
  assert.equal(trade.isClosed(), true);
  assert.equal(await trade.askApproval({ prepared: {} }), false, "a requote's approval isn't shown either");
  assert.equal(panels().length, 0);
});

await check("a lock or an account switch takes the panel away: the approval is declined, onClose isn't called", async () => {
  clear();
  let trade = null;
  let closed = 0;
  world.trade = (args) => { trade = args; return args.askApproval({ prepared: { side: "buy" } }).then((yes) => { trade.answered = yes; throw Object.assign(new Error("x"), { code: 4001 }); }); };
  await swaps.showSwap({ start: "swapKusdt", onClose: () => { closed += 1; } });
  await settle(5);
  await click("[data-swap-sell-continue]");
  await type('[data-swap-field="send"]', "10");
  await quoted();
  await click("[data-swap-create]");
  for (const layer of panels()) layer.remove();
  await settle(5);
  assert.equal(trade.answered, false);
  assert.equal(closed, 0);
});

await check("a kUSDT trade that may have gone out: said on the order, and a bell row for its account", async () => {
  clear();
  calls.bell.length = 0;
  world.trade = async () => { throw Object.assign(new Error("Trestly's pool didn't answer. It may have gone through."), { maybeSent: true, code: -32000 }); };
  await swaps.showSwap({ start: "swapKusdt" });
  await settle(5);
  await click("[data-swap-sell-continue]");
  await type('[data-swap-field="send"]', "10");
  await quoted();
  await click("[data-swap-create]");
  await settle(5);
  assert.match($(".swap-failure").textContent, /It may have gone through/);
  assert.equal(calls.bell.length, 1);
  assert.equal(calls.bell[0].owner, MAIN);
  assert.match(calls.bell[0].summary, /^10 KAS/);
  assert.match(read("src/swap-kusdt.js"), /bell\.recordFor\(owner, \{/);
  assert.match(read("src/swap-kusdt.js"), /title: "Swap Outcome Unknown",[\s\S]{0,200}targetId: "kusdt",/);
});

await check("a kUSDT amount is capped at 6 decimals as it's typed (L8)", async () => {
  clear();
  await swaps.showSwap({ start: "swapKusdt" });
  await settle(5);
  await click("[data-swap-sell-continue]");
  await type('[data-swap-field="send"]', "1.123456789");
  assert.equal($('[data-swap-field="send"]').value, "1.12345678");
  await click("[data-swap-flip]");
  await type('[data-swap-field="send"]', "1.123456789");
  assert.equal($('[data-swap-field="send"]').value, "1.123456");
});

await check("Buy/Sell History: Select, Select All, Delete after a question; a finished order's Add to Portfolio", async () => {
  clear();
  const order = (id, status, at) => ({ id, fromTicker: "usdt", fromNetwork: "trx", toTicker: "kas", toNetwork: "kas", fromAmount: "25.50000000", toAmount: "1250.50000000", payinAddress: "p", payoutAddress: OWN[7], status, createdAt: at });
  HISTORY.updateSwapHistory(MAIN, () => [order("a", "finished", 3), order("b", "waiting", 2), order("c", "waiting", 1)]);
  await swaps.showSwap({ start: "history" });
  await settle();
  assert.deepEqual(bar(), ["Select", "Buy/Sell History", "Done"]);
  assert.match(text(), /25\.5 USDT → 1,250\.5 KAS/);
  await click("[data-swap-selecting]");
  assert.equal(bar()[0], "Cancel");
  assert.equal($("[data-swap-select-delete]").disabled, true);
  await click('[data-swap-select="b"]');
  await click("[data-swap-select-delete]");
  // asked in the panel in the middle (K iOS 4b37172c): Delete, then Cancel
  const asked = () => page.document.querySelector(".action-layer.at-middle");
  const answer = (title) => [...asked().querySelectorAll(".action-row")].find((row) => row.textContent.trim() === title);
  assert.match(asked().textContent, /Delete this swap\?.*This only removes it from your local history/s);
  assert.equal(history().length, 3, "not before it's confirmed");
  answer("Cancel").click();
  await settle();
  assert.equal(asked(), null);
  await click("[data-swap-select-all]");
  await click('[data-swap-select="a"]');
  await click("[data-swap-select-delete]");
  assert.match(asked().textContent, /Delete 2 Swaps\?/);
  answer("Delete").click();
  await settle();
  assert.deepEqual(history().map((h) => h.id), ["a"]);
  assert.equal(bar()[0], "Select", "done selecting");
  // its details: Add to Portfolio, off while a portfolio holds it, back on once it's deleted there
  const core = await import("../src/portfolio-core.js");
  await click('[data-swap-open="a"]');
  await settle(5);
  assert.equal(title(), "Swap Details");
  assert.equal($("[data-swap-add-portfolio]").textContent, "Add to Portfolio");
  await click("[data-swap-add-portfolio]");
  assert.equal(calls.sends.at(-1).portfolio, "a");
  const row = await core.addTransaction({ type: "buy", amountKas: 1250.5, fiatValue: 25.5, timestamp: 3, sourceTxId: "changenow:a" });
  await calls.sends.at(-1).opts.onAdded();
  await settle(5);
  assert.equal($("[data-swap-add-portfolio]").textContent, "Added to Portfolio");
  assert.equal($("[data-swap-add-portfolio]").disabled, true);
  await click("[data-close]");
  await core.deleteTransactions([row.id]);
  await click('[data-swap-open="a"]');
  await settle(5);
  assert.equal($("[data-swap-add-portfolio]").textContent, "Add to Portfolio");
});

await check("the deposit screen: a finished order becomes Complete with the real amounts", async () => {
  clear();
  HISTORY.updateSwapHistory(MAIN, () => [{ id: "d1", fromTicker: "usdc", fromNetwork: "matic", toTicker: "kas", toNetwork: "kas", fromAmount: "20", toAmount: "400", payinAddress: "p", payoutAddress: OWN[7], status: "sending", createdAt: 1 }]);
  statusAnswer = { status: "finished", amountFrom: "20", amountTo: "395.25" };
  await swaps.showSwap({ start: "history" });
  await settle();
  await click('[data-swap-open="d1"]');
  await click("[data-swap-refresh-detail]");
  await settle(5);
  assert.equal(history()[0].toAmount, "395.25");
  assert.match(text(), /→ 395\.25 KAS/);
  assert.equal($("[data-swap-add-portfolio]").textContent, "Add to Portfolio");
});

await check("the saved history: newest first, kept in memory while storage is full", () => {
  page.localStorage.clear();
  assert.equal(HISTORY.savedHistoryCount(MAIN), 0);
  assert.equal(HISTORY.savedHistoryCount(""), 0);
  page.localStorage.setItem(`kachat-swap-history-v1:${MAIN.toLowerCase()}`, "{not json");
  assert.equal(HISTORY.savedHistoryCount(MAIN), 0);
  page.localStorage.full = true;
  HISTORY.updateSwapHistory(MAIN, (list) => { list.push({ id: "m", createdAt: 1 }); });
  assert.equal(HISTORY.savedHistoryCount(MAIN), 1, "an order just made still shows");
  page.localStorage.full = false;
  HISTORY.updateSwapHistory(MAIN, (list) => { list.push({ id: "n", createdAt: 2 }); });
  assert.deepEqual(JSON.parse(page.localStorage.getItem(`kachat-swap-history-v1:${MAIN.toLowerCase()}`)).map((h) => h.id), ["n", "m"]);
});

await check("Buy: only the card purchases, Trestly's page in a tab; on testnet why not", async () => {
  let closed = 0;
  showBuyStart({ onClose: () => { closed += 1; } });
  assert.match(text(), /What do you want to buy\?.*Buy Kaspa with Debit Card.*Buy kUSDT with Debit Card/);
  await click('[data-start-choice="kusdtCard"]');
  assert.deepEqual(page.tabs, ["https://trestly.io/buy"]);
  assert.equal(closed, 1);
  assert.deepEqual(START.walletBuyChoices(false), []);
  assert.equal(START.walletBuyNote(false), "Buying with a debit card is only available on mainnet.");
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
process.exit(0);
