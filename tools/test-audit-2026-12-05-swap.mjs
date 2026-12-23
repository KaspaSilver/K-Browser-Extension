// Audit 2026-12-05, Swap (S1-S6): src/swaps.js's real screens driven by clicks on a small page
// (tools/mini-dom.mjs, as tools/test-ios-5d9bb760-swap.mjs does), the pure rules in
// src/swap-sell-from.js and src/swap-extra-id.js, and src/swap-kusdt.js's trade lock (in a child
// process of its own: the screens' run stubs that module).
// - S1 a sale's Max is what an ordinary send can pay; ChangeNOW asking for more: no Review by itself
// - S2 Send KAS from K reads the order as saved (another window's send counts)
// - S3 a new amount takes Swap out of "success" at once
// - S4 a refund address answered must be the one sent; well under the quote: no Review by itself
// - S5 Send KAS from K opens one Send Kaspa
// - S6 one kUSDT trade per address across windows (a Web Lock)
// Run: node tools/test-audit-2026-12-05-swap.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { installPage, stubModules, settle, makeEvent } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
const finish = () => {
  if (failures.length) {
    console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
    process.exit(1);
  }
  console.log(`\n${passed} passed`);
  process.exit(0);
};

// --- S6, in its own process -------------------------------------------------------------------------
if (process.argv.includes("--locks")) {
  const check = async (name, fn) => {
    try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
  };
  stubModules(root, {
    "src/wallet.js": {}, "src/bell.js": {},
    "src/kusdt.js": { kusdtAccount: () => "kaspa:qowner", kusdt: () => ({}) },
  });
  const KT = await import("../src/swap-kusdt.js");
  const { TRADE_CODE } = await import("../shared/engine/kusdt-trade.js");
  const ADDRESS = "kaspa:qTrader";
  await check("S6: a trade from an address another window is trading from is refused, nothing asked", async () => {
    assert.ok(globalThis.navigator?.locks, "this node has Web Locks");
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let otherHas;
    const other = new Promise((resolve) => { otherHas = resolve; });
    // the other window's trade, under way (letter case aside: one address)
    const otherTrade = navigator.locks.request("kachat-kusdt-trade:kaspa:qtrader", async () => { otherHas(); await held; });
    await other;
    let asked = 0;
    const error = await KT.runTrestlyTrade({
      method: "kusdt_swap", params: {}, target: { address: ADDRESS, spendingIndex: null },
      askApproval: async () => { asked += 1; return false; }, isClosed: () => false,
    }).then(() => null, (e) => e);
    assert.ok(error, "refused");
    assert.equal(error.message, "Another kUSDT trade from this address is under way.");
    assert.equal(error.message, KT.TRADE_UNDER_WAY_MESSAGE);
    assert.equal(error.code, TRADE_CODE.busy);
    assert.notEqual(error.maybeSent, true, "nothing went out");
    assert.equal(asked, 0, "no approval shown");
    // another address isn't held
    assert.equal(await KT.withAddressTradeLock("kaspa:qsomeoneelse", async () => "ran"), "ran");
    release();
    await otherTrade;
    // free again once it's done
    assert.equal(await KT.withAddressTradeLock(ADDRESS, async () => "ran"), "ran");
  });
  await check("S6: the lock is held through the trade and let go after, a failure too", async () => {
    let inside = null;
    await KT.withAddressTradeLock(ADDRESS, async () => {
      inside = await KT.withAddressTradeLock(ADDRESS, async () => "twice").then(() => "ran", (e) => e.message);
    });
    assert.equal(inside, KT.TRADE_UNDER_WAY_MESSAGE, "a second trade while the first runs is refused");
    await assert.rejects(KT.withAddressTradeLock(ADDRESS, async () => { throw new Error("pool said no"); }), /pool said no/);
    assert.equal(await KT.withAddressTradeLock(ADDRESS, async () => "ran"), "ran", "let go after a failure");
  });
  await check("S6: without Web Locks, no lock", async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true, writable: true });
    try {
      assert.equal(await KT.withAddressTradeLock(ADDRESS, async () => "ran"), "ran");
    } finally {
      Object.defineProperty(globalThis, "navigator", saved);
    }
  });
  await check("S6: runTrestlyTrade goes through the lock; approve.js and the native Swap both call it", () => {
    const src = read("src/swap-kusdt.js");
    assert.match(src, /export async function runTrestlyTrade\(args\) \{\n {2}return withAddressTradeLock\(args\.target\?\.address, \(\) => runTrestlyTradeNow\(args\)\);/);
    assert.match(src, /\{ ifAvailable: true \}/);
    assert.match(src, /return runTrestlyTrade\(\{ method: "kusdt_swap", params, target, native: true, askApproval, isClosed \}\);/);
    assert.match(read("src/approve.js"), /await runTrestlyTrade\(\{/);
  });
  finish();
}

// --- the screens ---------------------------------------------------------------------------------------
const page = installPage();
const MAIN = "kaspa:qchatting0000000000000000000000000000000000000000000000000";
const OWN = { 0: "kaspa:qown0", 1: "kaspa:qown1", 7: "kaspa:qfresh7" };
const KAS = 100_000_000n;
const TXID = "cd".repeat(32);

const calls = { sends: [], feeAmounts: [] };
const world = {
  balances: { [MAIN]: 5n * KAS, [OWN[0]]: 2n * KAS, [OWN[1]]: 50n * KAS },
  // an ordinary send's fee, priced with a change output: more than one-output Max's 0.0001 KAS
  feeKas: 0.0002,
  derive: null, // a promise swapPayoutAddressAt waits on, when set
};
const rows = () => [0, 1].map((index) => ({ index, address: OWN[index], label: `Address #${index + 1}`, balanceSompi: world.balances[OWN[index]], hidden: false, quantum: false, spent: false }));
stubModules(root, {
  "src/vault.js": { readAccounts: async () => ({ activeAccountId: "a1", accounts: [{ id: "a1" }] }) },
  "src/wallet.js": {
    cachedAddresses: async () => ({ main: MAIN, spending: { 0: OWN[0], 1: OWN[1] } }), cachedBalances: async () => null, spendingState: async () => null,
    labelFor: (s, i) => `Address #${i + 1}`, isQuantumIndex: (i) => i >= 1_000_000, formatKas: String,
    nextSwapPayoutAddress: async () => ({ index: 7, address: OWN[7] }),
    reserveSwapPayoutAddress: async (shown) => shown,
    swapPayoutAddressAt: async (i) => { if (world.derive) await world.derive; return OWN[i]; },
    releaseFreshSlot: () => {}, FRESH_SLOT_PURPOSE: { swapPayout: "swapPayout" },
    PAYOUT_CHANGED: "PAYOUT_CHANGED", FRESH_SLOT_UNAVAILABLE: "FRESH_SLOT_UNAVAILABLE",
    spendingList: async () => ({ accountId: "a1", rows: rows() }), balancesFor: async (list) => Object.fromEntries(list.map((a) => [a, world.balances[a] ?? 0n])),
    spendableSompiAt: async (a) => world.balances[a] ?? 0n,
    // one output, no change: a 0.0001 KAS fee
    estimateMax: async ({ address }) => ({ amountSompi: (world.balances[address] ?? 0n) - 10_000n, totalSompi: world.balances[address] ?? 0n, feeSompi: 10_000n }),
    estimateFee: async ({ amountKas }) => { calls.feeAmounts.push(amountKas); return { policyKas: world.feeKas, sdkBaseKas: 0.000002, coinsLeftBehind: 0 }; },
    knownUsedState: async () => true, addressUsed: async () => true, explorerTxUrl: (t) => `https://explorer/${t}`,
  },
  "src/kusdt.js": { kusdt: () => ({ lastRefreshed: 1, error: null, followTrade() {}, heldHoldings: () => [] }), kusdtListedIndices: () => [] },
  "src/swap-kusdt.js": {
    swapTrade: () => ({ prepare: async () => ({ quote: "1000000" }) }), kusdtUnitsAt: () => 0n, kusdtHoldingsFresh: async () => {}, kusdtFromChoices: async () => [],
    trestlyTermsUrl: () => "https://trestly.io/terms",
  },
  "src/manage.js": {}, "src/send.js": { showSend: (opts) => calls.sends.push(opts) }, "src/dock.js": {}, "src/send-pieces.js": {},
  "src/account-backup.js": {}, "src/portfolio.js": {},
  "shared/engine/qr.js": { drawKaspaQr: async () => {} },
});
const requests = [];
let answerCreate = null;
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  if (target.endsWith("__swap")) return ok("on");
  requests.push({ url: target, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
  // the quote: 20 of the other coin for each one sent
  if (/estimated-amount/.test(target)) { const amount = Number(new URL(target).searchParams.get("fromAmount")); return ok({ fromAmount: amount, toAmount: amount * 20, flow: "standard" }); }
  if (/min-amount/.test(target)) return ok({ minAmount: 0.1 });
  if (/by-id/.test(target)) { if (world.statusDown) throw new Error("offline"); return ok({ status: "waiting" }); }
  if ((init.method || "").toUpperCase() === "POST") return ok(await answerCreate(JSON.parse(init.body)));
  return ok({});
};
const creates = () => requests.filter((r) => r.method === "POST");
/** ChangeNOW's answer: the exchange asked for, then `change(body)` over it. */
const answer = (id, change = () => ({})) => (body) => ({
  id, payinAddress: `payin-${id}`, payoutAddress: body.address, fromCurrency: body.fromCurrency, toCurrency: body.toCurrency,
  fromNetwork: body.fromNetwork, toNetwork: body.toNetwork, fromAmount: Number(body.fromAmount), toAmount: String(Number(body.fromAmount) * 20),
  ...change(body),
});

const swaps = await import("../src/swaps.js");
const SF = await import("../src/swap-sell-from.js");
const XI = await import("../src/swap-extra-id.js");
const HISTORY = await import("../src/swap-history.js");

async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
  for (const el of page.document.querySelectorAll(".panel-backdrop, .sheet-backdrop, .alert-backdrop")) el.remove();
  world.derive = null;
  world.feeKas = 0.0002;
  await settle();
}
const panels = () => page.document.querySelectorAll(".panel-backdrop");
const top = () => panels().at(-1)?.querySelector(".panel");
const $ = (s) => top().querySelector(s);
const text = () => top().textContent.replace(/\s+/g, " ").trim();
const title = () => $(".nav-title").textContent;
const click = async (s) => { const el = typeof s === "string" ? $(s) : s; assert.ok(el, `there is ${s} in: ${top() ? text() : "no panel"}`); assert.equal(el.disabled, false, `${s} is on`); el.click(); await settle(); };
const type = async (s, value) => { const el = $(s); el.value = value; el.dispatchEvent(makeEvent("input")); await settle(); };
const quoted = () => settle(560);
const history = () => HISTORY.readSwapHistory(MAIN);
const clear = () => {
  page.localStorage.clear();
  page.localStorage.setItem(`kachat-swap-agreements-v2:${MAIN.toLowerCase()}`, "true");
  requests.length = 0;
  calls.feeAmounts.length = 0;
  answerCreate = answer("x1");
};
/** Swap > Other Cryptos selling Kaspa for USDC, paid out to 0xmine, `amount` typed, From `label`. */
const saleOrder = async ({ amount, label = "Address #1" }) => {
  await swaps.showSwap({ start: "swapOther" });
  await settle();
  await click("[data-swap-flip]");
  await type("[data-swap-payout]", "0xmine");
  await type('[data-swap-field="send"]', amount);
  await quoted();
  await click("[data-swap-sale-from]");
  assert.equal(title(), "From");
  await click(top().querySelectorAll("[data-sale-pick]").find((r) => r.textContent.includes(label)));
  await settle(5);
};
/** An order waiting for its deposit, sold from Address #1, saved as another window would. */
const savedSale = (id, extra = {}) => ({
  id, fromTicker: "kas", fromNetwork: "kas", toTicker: "usdc", toNetwork: "matic", fromAmount: "1.5", toAmount: "30",
  payinAddress: `payin-${id}`, payoutAddress: "0xmine", status: "waiting", createdAt: 1,
  soldFrom: { label: "Address #1", address: OWN[0], spendingIndex: 0 }, ...extra,
});

// --- the pure rules -----------------------------------------------------------------------------------
await check("S1: a sale's Max is what an ordinary send can pay: the coins less that send's fee", async () => {
  const fees = { [String(2n * KAS - 10_000n)]: 20_000n, [String(2n * KAS - 20_000n)]: 20_000n };
  const asked = [];
  const max = await SF.saleMaxThatPaysFee({
    maxPlan: { amountSompi: 2n * KAS - 10_000n, totalSompi: 2n * KAS },
    feeFor: async (sompi) => { asked.push(sompi); return fees[String(sompi)]; },
  });
  assert.equal(max, 2n * KAS - 20_000n);
  assert.deepEqual(asked, [2n * KAS - 10_000n, 2n * KAS - 20_000n], "priced again at the amount it settles on");
  // a fee that fits at once stays one-output Max
  assert.equal(await SF.saleMaxThatPaysFee({ maxPlan: { amountSompi: 990n, totalSompi: 1000n }, feeFor: async () => 10n }), 990n);
  // a fee that grows as the amount drops: priced again until it fits
  const growing = [20n, 30n, 30n];
  assert.equal(await SF.saleMaxThatPaysFee({ maxPlan: { amountSompi: 990n, totalSompi: 1000n }, feeFor: async () => growing.shift() }), 970n);
  // nothing left after the fee, no fee, nothing known
  assert.equal(await SF.saleMaxThatPaysFee({ maxPlan: { amountSompi: 5n, totalSompi: 10n }, feeFor: async () => 10n }), 0n);
  assert.equal(await SF.saleMaxThatPaysFee({ maxPlan: { amountSompi: 990n, totalSompi: 1000n }, feeFor: async () => null }), null);
  assert.equal(await SF.saleMaxThatPaysFee({ maxPlan: { amountSompi: 990n }, feeFor: async () => 10n }), null, "no total, no Max");
  // never settles: unknown, not a guess
  assert.equal(await SF.saleMaxThatPaysFee({ maxPlan: { amountSompi: 990n, totalSompi: 1000n }, feeFor: async (a) => 1000n - a + 1n }), null);
});

await check("S1/S4: the deposit screen's words when its Review doesn't open by itself", () => {
  assert.equal(SF.depositHeldText({ short: true, label: "Address #1", maxSompi: 199_980_000n }),
    "ChangeNOW asks for more than Address #1 can send (1.9998 KAS, after the network fee). Add Kaspa to Address #1, or pay from another wallet.");
  assert.equal(SF.depositHeldText({ belowQuote: true, toText: "28 USDC Coin" }), "ChangeNOW now gives about 28 USDC Coin, well under the quote. Check it before you send.");
  assert.equal(SF.depositHeldText({}), "");
});

await check("S4: an answered refund address must be the one sent; toAmount well under the quote is caught", () => {
  const asked = { from: { ticker: "kas", network: "kas" }, to: { ticker: "btc", network: "btc" }, amount: "10", payoutAddress: "bc1qmine", refundAddress: "kaspa:qown1" };
  const ok = { payoutAddress: "bc1qmine", fromCurrency: "kas", toCurrency: "btc", fromAmount: 10 };
  assert.equal(XI.swapAnswerMatches(ok, asked), true, "none answered");
  assert.equal(XI.swapAnswerMatches({ ...ok, refundAddress: "" }, asked), true, "an empty one");
  assert.equal(XI.swapAnswerMatches({ ...ok, refundAddress: "KASPA:QOWN1" }, asked), true, "letter case aside");
  assert.equal(XI.swapAnswerMatches({ ...ok, refundAddress: "kaspa:qsomeoneelse" }, asked), false);
  assert.equal(XI.swapAnswerMatches({ ...ok, refundAddress: "kaspa:qown1" }, { ...asked, refundAddress: null }), false, "one answered where none was sent");
  assert.equal(XI.swapAnswerBelowQuote({ toAmount: "97.9" }, "100"), true);
  assert.equal(XI.swapAnswerBelowQuote({ toAmount: 98 }, 100), false, "2% under is within");
  assert.equal(XI.swapAnswerBelowQuote({ toAmount: "120" }, "100"), false);
  assert.equal(XI.swapAnswerBelowQuote({}, "100"), false, "no figure, nothing said");
  assert.equal(XI.swapAnswerBelowQuote({ toAmount: "1" }, undefined), false);
});

// --- the screens --------------------------------------------------------------------------------------
await check("S1: a sale's Max takes off the fee an ordinary send of it pays, so the deposit's Review can pay it", async () => {
  clear();
  await saleOrder({ amount: "10" });
  assert.match(text(), /The most Address #1 can send is 1\.9998 KAS, after the network fee\./);
  assert.deepEqual(calls.feeAmounts, ["1.9999", "1.9998"], "priced as an ordinary send at the amount it settles on");
  await click("[data-swap-max]");
  assert.equal($('[data-swap-field="send"]').value, "1.9998");
  await quoted();
  assert.doesNotMatch(text(), /The most/);
  assert.equal($("[data-swap-create]").disabled, false);
});

await check("S1: ChangeNOW asking for more than From can send: no Review by itself, the deposit screen says why", async () => {
  clear();
  // up to 1% over what was typed passes swapAnswerMatches
  answerCreate = answer("over", () => ({ fromAmount: 2.0097 }));
  await saleOrder({ amount: "10" });
  await click("[data-swap-max]");
  await quoted();
  const sendsBefore = calls.sends.length;
  await click("[data-swap-create]");
  await settle(700);
  assert.equal(calls.sends.length, sendsBefore, "no Send Kaspa opened");
  assert.equal(history()[0].fromAmount, "2.0097");
  assert.equal(title(), "Send Payment", "on its deposit screen");
  assert.match(text(), /ChangeNOW asks for more than Address #1 can send \(1\.9998 KAS, after the network fee\)\./);
  assert.ok($("[data-swap-send-kas]"), "Send KAS from K is still there");
  // within what it can send: straight on
  clear();
  answerCreate = answer("fits");
  await saleOrder({ amount: "1.5" });
  await click("[data-swap-create]");
  await settle(700);
  assert.equal(calls.sends.length, sendsBefore + 1, "the Review opened");
  assert.equal(calls.sends.at(-1).amountSompi, 150_000_000n);
});

await check("S3: a new amount puts Swap off at once, through the wait; no exchange for an amount never quoted", async () => {
  clear();
  await saleOrder({ amount: "1.5" });
  assert.equal($("[data-swap-create]").disabled, false, "quoted");
  await type('[data-swap-field="send"]', "1.2");
  assert.equal($("[data-swap-create]").disabled, true, "off before the new quote");
  $("[data-swap-create]").click();
  await settle(5);
  assert.equal(creates().length, 0, "nothing made from the old quote");
  await quoted();
  assert.equal($("[data-swap-create]").disabled, false, "the new quote");
  // execute() itself asks for a quote too, and the kUSDT path keeps its own pinned quote
  const src = read("src/swaps.js");
  assert.match(src, /if \(state\.estimate\.status !== "success"\) return;\n {4}const quotedToAmount = state\.estimate\.toAmount;/);
  assert.match(src, /const reschedule = \(\) => \{\n {4}clearTimeout\(estimateTimer\);\n {4}const token = \+\+estimateToken;\n {4}state\.kusdtQuote = null;/);
  assert.match(src, /const canSwap = state\.estimate\.status === "success" && !busy && \(!kusdt \|\| state\.kusdtQuote != null\)/);
});

await check("S4: a refund address answered that isn't the one sent: no deposit address, nothing filed", async () => {
  clear();
  answerCreate = answer("refund", () => ({ refundAddress: "kaspa:qsomeoneelse" }));
  await saleOrder({ amount: "1.5" });
  const sendsBefore = calls.sends.length;
  await click("[data-swap-create]");
  await settle(700);
  assert.match($(".swap-failure").textContent, /ChangeNOW's answer doesn't match this swap/);
  assert.equal(history().length, 0);
  assert.equal(calls.sends.length, sendsBefore);
  // the one sent, echoed: fine
  clear();
  answerCreate = answer("refund-ok", (body) => ({ refundAddress: body.refundAddress }));
  await saleOrder({ amount: "1.5" });
  await click("[data-swap-create]");
  await settle(700);
  assert.equal(history()[0].id, "refund-ok");
  assert.equal(calls.sends.length, sendsBefore + 1);
});

await check("the deposit screen: three checks unanswered say ChangeNOW can't be reached and when it last was, with Retry (K iOS 2026-12-10-5 M11)", async () => {
  clear();
  // the 10 s between checks, shortened
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => real(fn, ms === 10_000 ? 20 : ms, ...rest);
  try {
    answerCreate = answer("poll");
    await saleOrder({ amount: "1.5" });
    await click("[data-swap-create]");
    await settle(60);
    assert.ok(requests.some((r) => /by-id/.test(r.url)), "asked when the screen opens");
    assert.doesNotMatch(text(), /Couldn't reach/);
    world.statusDown = true;
    await settle(200);
    assert.match(text(), /Couldn't reach ChangeNOW\. Last checked \d+:\d\d/);
    assert.ok($("[data-swap-retry-status]"));
    world.statusDown = false;
    await click("[data-swap-retry-status]");
    await settle(60);
    assert.doesNotMatch(text(), /Couldn't reach/, "answered again: the card goes");
  } finally { globalThis.setTimeout = real; world.statusDown = false; }
});

await check("S4: ChangeNOW giving well under the quote: no Review by itself, its own figure on the deposit screen", async () => {
  clear();
  answerCreate = answer("low", (body) => ({ toAmount: String(Number(body.fromAmount) * 20 * 0.95) }));
  await saleOrder({ amount: "1.5" });
  const sendsBefore = calls.sends.length;
  await click("[data-swap-create]");
  await settle(700);
  assert.equal(calls.sends.length, sendsBefore, "no Send Kaspa opened");
  assert.match(text(), /ChangeNOW now gives about 28\.5 USDC Coin \(Polygon\), well under the quote\. Check it before you send\./);
  assert.match(text(), /You get about 28\.5 USDC Coin \(Polygon\)/);
  // 1% under: within, straight on
  clear();
  answerCreate = answer("near", (body) => ({ toAmount: String(Number(body.fromAmount) * 20 * 0.99) }));
  await saleOrder({ amount: "1.5" });
  await click("[data-swap-create]");
  await settle(700);
  assert.equal(calls.sends.length, sendsBefore + 1);
});

await check("S2: a deposit another window sent isn't sent again: the order as saved is read", async () => {
  clear();
  HISTORY.updateSwapHistory(MAIN, () => [savedSale("s2")]);
  await swaps.showSwap({ deposit: "s2" });
  await settle(5);
  assert.ok($("[data-swap-send-kas]"));
  // another window's Send Kaspa sent it meanwhile (no event reaches this one)
  page.localStorage.setItem(`kachat-swap-history-v1:${MAIN.toLowerCase()}`, JSON.stringify([savedSale("s2", { kasSendTxId: TXID })]));
  const sendsBefore = calls.sends.length;
  await click("[data-swap-send-kas]");
  await settle(5);
  assert.equal(calls.sends.length, sendsBefore, "no second send");
  assert.match(text(), new RegExp(`Sent from K ?${TXID}`));
  assert.equal($("[data-swap-send-kas]"), null);
  // sent while this one was setting up the send (its address being checked): nothing opens either
  clear();
  HISTORY.updateSwapHistory(MAIN, () => [savedSale("s2b")]);
  await swaps.showSwap({ deposit: "s2b" });
  await settle(5);
  let derived;
  world.derive = new Promise((resolve) => { derived = resolve; });
  $("[data-swap-send-kas]").click();
  await settle(5);
  page.localStorage.setItem(`kachat-swap-history-v1:${MAIN.toLowerCase()}`, JSON.stringify([savedSale("s2b", { kasSendUnconfirmed: true, kasSendTxId: TXID })]));
  derived();
  await settle(5);
  assert.equal(calls.sends.length, sendsBefore, "still none");
  assert.match(text(), /Sent — waiting for ChangeNOW/);
});

await check("S5: a double click, or a click as the Review opens by itself, opens one Send Kaspa", async () => {
  clear();
  HISTORY.updateSwapHistory(MAIN, () => [savedSale("s5")]);
  await swaps.showSwap({ deposit: "s5" });
  await settle(5);
  const sendsBefore = calls.sends.length;
  const button = $("[data-swap-send-kas]");
  button.click();
  button.click();
  await settle(5);
  assert.equal(calls.sends.length, sendsBefore + 1);
  // a sale just made: clicked while the Review is still being set up when the 600 ms open comes
  clear();
  await saleOrder({ amount: "1.5" });
  await click("[data-swap-create]");
  await settle(5);
  assert.equal(title(), "Send Payment");
  let derived;
  world.derive = new Promise((resolve) => { derived = resolve; });
  $("[data-swap-send-kas]").click();
  await settle(700);
  derived();
  await settle(5);
  assert.equal(calls.sends.length, sendsBefore + 2, "one more, not two");
  // a refused one (another account's address) lets the button work again
  const src = read("src/swaps.js");
  assert.match(src, /if \(sendingKas\) return;\n {4}sendingKas = true;\n {4}let opened = false;\n {4}try \{ opened = await openKasSend\(id\); \} finally \{ if \(!opened\) sendingKas = false; \}/);
});

// --- S6, in a process without the stubbed swap-kusdt.js --------------------------------------------------
await check("S6 (child process): one kUSDT trade per address across windows", () => {
  const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--locks"], { encoding: "utf8" });
  process.stdout.write(out.split("\n").filter((l) => l.startsWith("ok - ")).map((l) => `  ${l}\n`).join(""));
  assert.match(out, /4 passed/);
});

finish();
