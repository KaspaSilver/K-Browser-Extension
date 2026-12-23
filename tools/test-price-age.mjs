// The gaps a full comparison with K iOS 5.6 found (2026-12-23): no amount typed in your currency on a price over 15
// minutes old, the .kachat Names Guide, and when ChangeNOW was last checked. (The deposit screen itself:
// test-audit-2026-12-05-swap.mjs. Multi Send's notes: read here in the source.)
// Run: node tools/test-price-age.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
const page = installPage();
stubModules(root, { "src/account-backup.js": {}, "src/bell.js": {} });
const { priceIsStale, createPriceGuard, PRICE_STALE_MS } = await import("../src/price-age.js");
const { amountState } = await import("../src/amount-state.js");
const { changeNowUnreachableText } = await import("../src/swap-history.js");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const MIN = 60_000;

await check("a price is out of date from 15 minutes on; none at all isn't; a clock set back doesn't make one fresh", () => {
  assert.equal(PRICE_STALE_MS, 15 * MIN);
  const at = 1_000 * MIN;
  assert.equal(priceIsStale({ price: 0.05, fetchedAt: at }, at + 15 * MIN - 1), false);
  assert.equal(priceIsStale({ price: 0.05, fetchedAt: at }, at + 15 * MIN), true);
  assert.equal(priceIsStale({ price: 0.05 }, at), true, "no age known");
  assert.equal(priceIsStale({ price: 0.05, fetchedAt: at }, at - 5 * MIN), true);
  assert.equal(priceIsStale(null, at), false);
});

/** A guard on a pretend clock. */
function setUp({ price, answers = [] }) {
  const w = { now: 1_000 * MIN, price, up: true, asked: 0, painted: 0, timers: [], field: amountState() };
  w.guard = createPriceGuard({
    field: w.field, get: () => w.price, set: (p) => { w.price = p; }, now: () => w.now, alive: () => w.up,
    refresh: async () => { w.asked += 1; const a = answers.shift(); if (a instanceof Error) throw a; return a ? { price: a, fetchedAt: w.now } : w.price; },
    onChange: () => { w.painted += 1; }, later: (fn, ms) => { const t = { fn, at: w.now + ms }; w.timers.push(t); return t; }, stop: (t) => { w.timers = w.timers.filter((x) => x !== t); },
  });
  w.pass = async (ms) => {
    w.now += ms;
    const due = w.timers.filter((t) => t.at <= w.now); w.timers = w.timers.filter((t) => t.at > w.now);
    for (const t of due) await t.fn();
    await new Promise((r) => setImmediate(r));
  };
  return w;
}

await check("an amount typed in dollars goes back to the KAS it holds when the price goes out of date, which is asked for again", async () => {
  const w = setUp({ price: { price: 0.05, fetchedAt: 1_000 * MIN }, answers: [null, new Error("offline"), 0.06] });
  w.field.toggle(0.05);
  assert.equal(w.field.onInput("5", 0.05), "100");
  w.guard.watch();
  await w.pass(14 * MIN);
  assert.equal(w.field.fiat, true); assert.equal(w.guard.stale(), false); assert.equal(w.asked, 0);
  await w.pass(MIN);
  assert.equal(w.field.fiat, false); assert.equal(w.field.display, "100"); assert.equal(w.field.kasText, "100", "the same KAS");
  assert.equal(w.asked, 1); assert.equal(w.guard.stale(), true, "nothing newer yet");
  await w.pass(30_000);
  assert.equal(w.asked, 2);
  await w.pass(30_000);
  assert.equal(w.asked, 3); assert.equal(w.guard.stale(), false); assert.equal(w.price.price, 0.06);
  assert.equal(w.field.display, "100");
});

await check("a computer that slept: the next key finds the entry back in KAS; nothing is asked once the screen is gone", async () => {
  const w = setUp({ price: { price: 0.05, fetchedAt: 1_000 * MIN } });
  w.field.toggle(0.05); w.field.onInput("5", 0.05);
  assert.equal(w.guard.backToKas(), false);
  w.now += 60 * MIN; // no timer ran
  assert.equal(w.guard.backToKas(), true); assert.equal(w.field.display, "100");
  assert.equal(w.guard.backToKas(), false, "in KAS already");
  w.up = false;
  w.guard.watch();
  assert.equal(w.asked, 0); assert.equal(w.timers.length, 0);
});

await check("the amount step: the switch is off and says why, only while the price is out of date", async () => {
  const { keypadAmountEntryHtml, paintKeypadAmountEntry } = await import("../src/send-steps.js");
  const host = page.document.createElement("div");
  const opts = { typed: "1", unit: "KAS", canSwitch: true, switchText: "USD", showsMax: true };
  host.innerHTML = keypadAmountEntryHtml(opts);
  assert.equal(host.querySelector("#unit-switch").disabled, false);
  assert.equal(host.querySelector("#ss-price-note").hidden, true);
  paintKeypadAmountEntry(host, { ...opts, stalePrice: true });
  assert.equal(host.querySelector("#unit-switch").disabled, true);
  assert.equal(host.querySelector("#ss-price-note").hidden, false);
  assert.equal(host.querySelector("#ss-price-note").textContent, "The price is out of date.");
  assert.equal(host.querySelector("#max").disabled, false, "Max needs no price");
});

await check("when ChangeNOW was last checked: the time, its day too when that isn't today", () => {
  const now = new Date(2026, 11, 23, 15, 30).getTime();
  assert.equal(changeNowUnreachableText(null, now), "Couldn't reach ChangeNOW - try again");
  assert.match(changeNowUnreachableText(new Date(2026, 11, 23, 15, 4).getTime(), now), /^Couldn't reach ChangeNOW\. Last checked \d+:04\D*\.$/);
  assert.match(changeNowUnreachableText(new Date(2026, 11, 22, 15, 4).getTime(), now), /Last checked .*22.*:04/);
});

await check("the .kachat Names Guide: five steps, Previous and Next, Done and Close go back", async () => {
  const { showKachatGuide, KACHAT_GUIDE_STEPS } = await import("../src/kachat-guide.js");
  const app = page.document.getElementById("app");
  let back = 0;
  showKachatGuide({ onBack: () => { back += 1; } });
  const seen = [];
  for (let i = 0; i < 5; i += 1) {
    seen.push(app.querySelector("h2").textContent);
    assert.equal(app.querySelector("#guide-previous").disabled, i === 0);
    assert.equal(app.querySelector("#guide-next").textContent, i === 4 ? "Done" : "Next");
    if (i < 4) app.querySelector("#guide-next").click();
  }
  assert.deepEqual(seen, KACHAT_GUIDE_STEPS.map((s) => s.title));
  app.querySelector("#guide-previous").click();
  assert.equal(app.querySelector("h2").textContent, "Keep it");
  app.querySelector("#guide-next").click(); app.querySelector("#guide-next").click();
  assert.equal(back, 1);
  app.querySelector("#guide-close").click();
  assert.equal(back, 2);
});

await check("Send and Request Payment both have the guard; Multi Send says what isn't needed and what moves", () => {
  for (const file of ["src/send.js", "src/request-payment.js"]) {
    const src = readFileSync(new URL(file, root), "utf8");
    assert.match(src, /if \(priceGuard\.backToKas\(\)\) \{ paintAmount\(\); return false; \}/, file);
    assert.match(src, /stalePrice: priceGuard\.stale\(\)/, file);
    assert.match(src, /force: true/, file);
  }
  const send = readFileSync(new URL("src/send.js", root), "utf8");
  assert.match(send, /Addresses you picked that this amount doesn't need: \$\{idle\}\. Nothing leaves them\./);
  assert.match(send, /moves to a new quantum-protected address of yours, because this send puts its key on chain\./);
});

console.log(`\n${passed} passed`);
if (failures.length) { console.error(`${failures.length} failed:\n${failures.join("\n\n")}`); process.exit(1); }
process.exit(0);
