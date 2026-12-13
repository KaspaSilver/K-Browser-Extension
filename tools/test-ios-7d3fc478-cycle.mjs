// K iOS 7d3fc478 / 7612c310 (audits 2026-12-08-4 L29, -5 L32, -6 L38): time frames are the cycle
// button, never a row of pills - Make an Offer's "Refundable after". The price chart is the exception,
// a row of buttons again (K iOS 74cfd3d8, owner 2026-12-09; Portfolio's Value chart went with Portfolio).
// The range is keyed by its position (YTD can equal 7, 30 or 90 days), the pick kept only while it's
// the range shown, and a range whose chart didn't load is asked for again whenever its screen shows.
// Renew's Years stays as it is.
// Run: node tools/test-ios-7d3fc478-cycle.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, {});
const { rangePosition } = await import("../src/price-screen.js");
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

// YTD on a day it equals 30, as early February
const RANGES = [["1D", 1], ["1W", 7], ["1M", 30], ["3M", 90], ["YTD", 30], ["1Y", 365], ["All", 0]];

await check("the range is by position: YTD equal to 1M keeps its own place", () => {
  assert.equal(rangePosition(RANGES, 30, 4), 4); // YTD picked: YTD shown, the next click goes to 1Y
  assert.equal(rangePosition(RANGES, 30, 2), 2); // 1M picked: 1M shown, the next click goes to 3M
});

await check("the pick holds only while it's the range shown; else the last with that day count, else All", () => {
  // the other chart screen moved the range to 1Y: the old YTD pick isn't shown over it (-6 L38)
  assert.equal(rangePosition(RANGES, 365, 4), 5);
  assert.equal(rangePosition(RANGES, 30, null), 4);
  assert.equal(rangePosition(RANGES, 7, null), 1);
  // never "All" over another range (-5 L32): All only for 0 days or a count none has
  assert.equal(rangePosition(RANGES, 0, 3), 6);
  assert.equal(rangePosition(RANGES, 12345, null), 6);
});

await check("the price chart's range switch is a row of buttons again, keyed by position (K iOS 74cfd3d8)", async () => {
  const src = read("src/price-screen.js");
  assert.match(src, /data-range-pos="\$\{i\}" aria-checked="\$\{i === shown\}"/);
  assert.match(src, /pickedRangePos = pos;\s*onChange\(\);\s*core\.setRangeDays\(range\[1\]\);/);
  assert.doesNotMatch(src, /pageCycleHtml/);
  assert.match(read("src/price.css"), /\.pf-ranges \{ display: flex; gap: 8px; \}/);
});

await check("the price chart asks for its range's history again each time it shows (-6 L38)", () => {
  const src = read("src/price-screen.js");
  const asks = src.match(/core\.ensureHistory\(market\.rangeDays\);/g) || [];
  assert.equal(asks.length, 1);
});

await check("Make an Offer's Refundable after is the cycle button over 1, 3 and 7 days", () => {
  const src = read("src/kachat-live.js");
  assert.match(src, /export const OFFER_DAYS = \[\[1, "1 Day"\], \[3, "3 Days"\], \[7, "7 Days"\]\];/);
  assert.match(src, /\$\{offerDaysCycleHtml\(state\.days\)\}/);
  assert.match(src, /bindOfferDays\(step\.body, \(days\) => \{ state\.days = days;/);
  assert.doesNotMatch(src, /segmented\("days"/);
  // Renew's Years stays
  assert.match(src, /segmented\("years"/);
});

await check("the offer's cycle names the length shown and carries the next one", async () => {
  const { offerDaysCycleHtml } = await import("../src/kachat-live.js");
  const one = offerDaysCycleHtml(1);
  assert.match(one, /class="cycle-title[^"]*">1 Day</);
  assert.match(one, /data-offer-day="3"/);
  assert.match(one, /title="Switches the time period"/);
  assert.match(offerDaysCycleHtml(7), /data-offer-day="1"/);
});

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
