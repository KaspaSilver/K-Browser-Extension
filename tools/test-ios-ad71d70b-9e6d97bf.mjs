// K iOS ad71d70b and 9e6d97bf, the wallet parts: the quantum tag on its own line under an address
// card's name; an address's history drawn at once from the last list read, else the newest 25
// first, then up to 200. (An approved kUSDT trade's "Sending…" left with Trestly, K iOS cf8b57dd.
// Already as K: regular-address history offers Add to Portfolio; a Max send claims no change slot.)
// Run: node tools/test-ios-ad71d70b-9e6d97bf.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const slice = (text, from, to) => {
  const start = text.indexOf(from);
  assert.ok(start >= 0, `missing ${from}`);
  const end = text.indexOf(to, start);
  assert.ok(end > start, `missing ${to}`);
  return text.slice(start, end);
};
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const manage = read("src/manage.js");
const wallet = read("src/wallet.js");
const swaps = read("src/swaps.js");
const css = read("src/styles.css");

await check("the quantum tag has its own line under the name, above the balance, and stays while renaming", () => {
  const source = slice(manage, "export function quantumTagHtml", "// SF Symbols these screens use");
  // eslint-disable-next-line no-new-func
  const { managedAddressCardHtml, quantumTagHtml } = new Function("esc", "SF", `${source.replace(/export /g, "")}; return { managedAddressCardHtml, quantumTagHtml };`)(esc, { ellipsisV: "<svg/>" });
  const html = managedAddressCardHtml({
    attrs: 'data-row="1"', name: "Savings", tagHtml: quantumTagHtml({ quantum: true }), menuAttr: 'data-menu="1"',
    amountHtml: "1 KAS", buttons: [],
  });
  assert.match(html, /<div class="ac-head"><span class="ac-name">Savings<\/span><button type="button" class="icon plain ac-menu"/);
  assert.match(html, /<\/div>\s*<div class="ac-tag-row"><span class="quantum-tag safe">Quantum Protected<\/span><\/div>\s*<div class="ac-amount">1 KAS<\/div>/);
  const plain = managedAddressCardHtml({ attrs: "", name: "kUSDT", amountHtml: "0", buttons: [] });
  assert.doesNotMatch(plain, /ac-tag-row/);
  assert.doesNotMatch(css, /\.managed-card\.renaming \.quantum-tag/);
  assert.match(css, /\.ac-tag-row \{ display: flex; \}/);
});

// readHistory with a stand-in server
const historySource = slice(wallet, "const HISTORY_MEMORY_LIMIT = 12;", "// iOS KaspaFullTransactionResponse.direction(for:)");
function historyModule(pages) {
  const calls = [];
  const history = async (address, { limit = 200 } = {}) => { calls.push(limit); return pages(limit, calls.length); };
  // eslint-disable-next-line no-new-func
  const api = new Function("history", `${historySource.replace(/export /g, "")}; return { readHistory, rememberedHistory, HISTORY_FIRST_PAGE };`)(history);
  return { ...api, calls };
}
const txs = (n) => Array.from({ length: n }, (_, i) => ({ txid: `t${i}` }));

await check("history: a short first page is the whole history, read once and remembered", async () => {
  const m = historyModule(() => ({ txs: txs(3), complete: true, fetched: 3 }));
  const firsts = [];
  const result = await m.readHistory("kaspa:a", { onFirst: (f) => firsts.push(f) });
  assert.equal(result.txs.length, 3);
  assert.deepEqual(m.calls, [25]);
  assert.equal(firsts.length, 0);
  assert.equal(m.rememberedHistory("KASPA:A").txs.length, 3);
});

await check("history: the newest 25 show first, then up to 200 replaces them", async () => {
  const m = historyModule((limit) => (limit === 25 ? { txs: txs(25), complete: true, fetched: 25 } : { txs: txs(140), complete: true, fetched: 140 }));
  const firsts = [];
  const result = await m.readHistory("kaspa:b", { onFirst: (f) => firsts.push(f) });
  assert.deepEqual(m.calls, [25, 200]);
  assert.equal(firsts.length, 1);
  assert.equal(firsts[0].txs.length, 25);
  assert.equal(result.txs.length, 140);
  assert.equal(m.rememberedHistory("kaspa:b").txs.length, 140);
});

await check("history: a full first page short of 25 after unaccepted rewards are dropped still reads the rest", async () => {
  const m = historyModule((limit) => (limit === 25 ? { txs: txs(24), complete: true, fetched: 25 } : { txs: txs(60), complete: true, fetched: 61 }));
  const result = await m.readHistory("kaspa:c");
  assert.deepEqual(m.calls, [25, 200]);
  assert.equal(result.txs.length, 60);
});

await check("history: with a list shown, only the full read; a failed read answers null and remembers nothing", async () => {
  const m = historyModule(() => ({ txs: [], complete: false }));
  assert.equal(await m.readHistory("kaspa:d", { shown: true }), null);
  assert.deepEqual(m.calls, [200]);
  assert.equal(m.rememberedHistory("kaspa:d"), null);
});

await check("history: the last 12 addresses are remembered", async () => {
  const m = historyModule(() => ({ txs: txs(1), complete: true, fetched: 1 }));
  for (let i = 0; i < 13; i += 1) await m.readHistory(`kaspa:x${i}`);
  assert.equal(m.rememberedHistory("kaspa:x0"), null);
  assert.ok(m.rememberedHistory("kaspa:x12"));
});

await check("both history pages draw the remembered list at once and keep what's shown when a read fails", () => {
  const helpers = slice(manage, "export function showFirstHistory", "function loaders(");
  // eslint-disable-next-line no-new-func
  const { historyAfterRead, showFirstHistory } = new Function(`${helpers.replace(/export /g, "")}; return { historyAfterRead, showFirstHistory };`)();
  assert.deepEqual(historyAfterRead({ txs: [1, 2], complete: true }, null), { txs: [1, 2], complete: false });
  assert.deepEqual(historyAfterRead(null, null), { txs: [], complete: false });
  const fresh = { txs: [9], complete: true };
  assert.equal(historyAfterRead({ txs: [1] }, fresh), fresh);
  const state = { history: { txs: [1] } };
  showFirstHistory(state, { txs: [5] }, () => {});
  assert.deepEqual(state.history.txs, [1]);
  const empty = { history: null };
  let painted = 0;
  showFirstHistory(empty, { txs: [5] }, () => { painted += 1; });
  assert.deepEqual(empty.history.txs, [5]);
  assert.equal(painted, 1);
  for (const source of [manage]) {
    assert.match(source, /if \(!state\.history\?\.txs\?\.length\) state\.history = wallet\.rememberedHistory\(address\);/);
    assert.match(source, /wallet\.readHistory\(address, \{ shown: Boolean\(state\.history\?\.txs\?\.length\), onFirst: \(first\) => showFirstHistory\(state, first, repaintIfHere\) \}\)/);
  }
});


if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
