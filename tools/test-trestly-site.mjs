// K as the kUSDT wallet on Trestly's own site (K iOS TrestlyProvider / TrestlyApprovalSheet, owner
// 2026-11-30: "connect everything so that it works properly"): window.kusdt only on Trestly's
// origins, announced as Trestly's page looks for it; the worker answers accounts, network and
// balances (read in the offscreen page, kUSDT node-checked) and opens K's approval window for each
// trade, where the key is used only after Approve and the worker's claim.
// Run: node tools/test-trestly-site.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  TRESTLY_SITE_ORIGINS, isTrestlySiteOrigin, TRESTLY_SITE_METHODS, TRESTLY_TRADE_METHODS, TRESTLY_CODE,
  trestlyParams, switchNetworkAnswer, siteErrorAnswer, trestlyNetworkName,
} from "../src/trestly-site.js";
import { approvalAnswer, rejected } from "../src/site-rules.js";
import {
  trestlyApprovalTitle, trestlyApprovalRows, trestlyApprovalWarnings, trestlyApprovalNote, trestlyApprovalBlocked,
  trestlyTradeResult, TRESTLY_APPROVAL_TEXT,
} from "../src/trestly-approve.js";
import { kusdtDeployment } from "../shared/engine/kusdt.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const inpage = read("public/inpage.js");
const content = read("public/content.js");
const background = read("src/background.js");
const approve = read("src/approve.js");
const offscreen = read("src/offscreen.js");

/** Runs public/inpage.js in a fake page at `origin`: what it put on window, what it posted. */
function runInpage(origin) {
  const posted = [];
  const events = [];
  const handlers = {};
  const win = {
    location: { origin },
    postMessage: (message) => posted.push(message),
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    dispatchEvent: (event) => { events.push(event); for (const fn of handlers[event.type] || []) fn(event); return true; },
  };
  class Ev { constructor(type) { this.type = type; } }
  class CustomEv extends Ev { constructor(type, init) { super(type); this.detail = init?.detail; } }
  win.location.href = `${origin}/buy`;
  const history = { pushState() {}, replaceState() {} };
  class Storage { setItem() {} }
  const context = vm.createContext({ window: win, Event: Ev, CustomEvent: CustomEv, Error, Promise, JSON, Object, Map, Set, Date, String, Boolean, URL, console, history, Storage, globalThis: {} });
  vm.runInContext(inpage, context);
  return { win, posted, events, handlers };
}

await check("Trestly's origins are the deployments' sites, and only they", () => {
  assert.equal(TRESTLY_SITE_ORIGINS.mainnet, new URL(kusdtDeployment("mainnet").siteUrl).origin);
  assert.equal(TRESTLY_SITE_ORIGINS["testnet-10"], new URL(kusdtDeployment("testnet-10").siteUrl).origin);
  assert.equal(isTrestlySiteOrigin("https://trestly.io"), true);
  assert.equal(isTrestlySiteOrigin("https://testnet.trestly.io"), true);
  assert.equal(isTrestlySiteOrigin("https://trestly.io.evil.example"), false);
  assert.equal(isTrestlySiteOrigin("http://trestly.io"), false);
  assert.match(inpage, /const TRESTLY_ORIGINS = \["https:\/\/trestly\.io", "https:\/\/testnet\.trestly\.io"\];/);
});

await check("on trestly.io: window.kusdt named K with its logo and methods, announced, initialized, answered again on request", () => {
  const page = runInpage("https://trestly.io");
  const provider = page.win.kusdt;
  assert.ok(provider && typeof provider.request === "function");
  assert.equal(provider.info.name, "K");
  assert.equal(provider.info.rdns, "com.kachat.wallet");
  assert.match(provider.info.icon, /^data:image\/png;base64,/);
  assert.deepEqual([...provider.methods], [...TRESTLY_SITE_METHODS]);
  assert.deepEqual([...provider.info.methods], [...TRESTLY_SITE_METHODS]);
  const announced = page.events.filter((e) => e.type === "kusdt:announceProvider");
  assert.equal(announced.length, 1);
  assert.equal(announced[0].detail.provider, provider);
  assert.ok(page.events.some((e) => e.type === "kusdt#initialized"));
  page.win.dispatchEvent({ type: "kusdt:requestProvider" });
  assert.equal(page.events.filter((e) => e.type === "kusdt:announceProvider").length, 2);
  assert.ok(Object.isFrozen(provider));
});

await check("a request goes to the content script as { kusdt, method, params }; oversized or malformed ones are refused at once", async () => {
  const page = runInpage("https://trestly.io");
  page.win.kusdt.request({ method: "kusdt_getBalances" });
  page.win.kusdt.request({ method: "kusdt_swap", params: { side: "buy", amountIn: "100", minOut: "1" } });
  assert.equal(page.posted.length, 2);
  assert.equal(page.posted[0].kusdt, true);
  assert.equal(page.posted[0].method, "kusdt_getBalances");
  assert.equal(page.posted[0].params, null);
  assert.deepEqual(page.posted[1].params, { side: "buy", amountIn: "100", minOut: "1" });
  await assert.rejects(page.win.kusdt.request({ method: "x", params: { big: "a".repeat(5000) } }), (e) => e.code === -32602);
  await assert.rejects(page.win.kusdt.request(null), (e) => e.code === -32602);
  assert.equal(page.posted.length, 2);
});

await check("anywhere else: no window.kusdt, only window.kachat", () => {
  for (const origin of ["https://example.com", "https://trestly.io.evil.example", "http://localhost:5173"]) {
    const page = runInpage(origin);
    assert.equal(page.win.kusdt, undefined, origin);
    assert.ok(page.win.kachat, origin);
    assert.ok(!page.events.some((e) => String(e.type).startsWith("kusdt")), origin);
  }
});

await check("the content script relays window.kusdt calls as trestly-request with plain JSON params", () => {
  assert.match(content, /if \(data\.kusdt === true\) \{/);
  assert.match(content, /reply = api\.runtime\.sendMessage\(\{ type: "trestly-request", method: data\.method\.slice\(0, 64\), params \}\);/);
});

await check("the worker answers Trestly's origins only, checking the sender itself", () => {
  assert.match(background, /case "trestly-request": \{/);
  assert.match(background, /if \(!origin \|\| !isTrestlySiteOrigin\(origin\)\) \{ sendResponse\(trestlyError\(TRESTLY_CODE\.unauthorized, TRESTLY_TEXT\.notThisSite\)\); return false; \}/);
});

await check("accounts through K's Connect window; reads need a connection; trades open K's approval window; the rest is 4200", () => {
  const handler = background.slice(background.indexOf("async function handleTrestlyRequest"), background.indexOf("// The offscreen page (offscreen.html)"));
  assert.match(handler, /case "kaspa_requestAccounts":\n\s+if \(open\) return \{ result: \[connection\.address\] \};\n\s+return openApproval\(origin, "connect", \[\], windowId\);/);
  assert.match(handler, /case "kaspa_getAccounts":\n\s+return \{ result: open \? \[connection\.address\] : \[\] \};/);
  assert.match(handler, /case "kusdt_getBalances":\n\s+if \(!open\) return trestlyError\(TRESTLY_CODE\.unauthorized, TRESTLY_TEXT\.connectFirst\);\n\s+return trestlyBalances\(connection\.address\);/);
  assert.match(handler, /if \(TRESTLY_TRADE_METHODS\.includes\(method\)\) \{\n\s+if \(!open\) return trestlyError\(TRESTLY_CODE\.unauthorized, TRESTLY_TEXT\.connectFirst\);/);
  assert.match(handler, /return openApproval\(origin, "trestlyTrade", \[method, params\], windowId\);/);
  assert.match(handler, /return trestlyError\(TRESTLY_CODE\.unsupported, TRESTLY_TEXT\.unsupported\(method\)\);/);
  assert.deepEqual([...TRESTLY_TRADE_METHODS], ["kusdt_swap", "kusdt_addLiquidity", "kusdt_removeLiquidity"]);
  for (const method of ["kusdt_send", "kusdt_redeem", "kusdt_buyPermitContext", "kusdt_pairSwap"]) assert.ok(!TRESTLY_SITE_METHODS.includes(method), method);
});

await check("the network: K's own; a switch only to it, else 4200; params plain JSON of at most 4096 characters", () => {
  assert.equal(trestlyNetworkName(false), "mainnet");
  assert.equal(trestlyNetworkName(true), "testnet-10");
  assert.deepEqual(switchNetworkAnswer({ network: "mainnet" }, false), { result: "mainnet" });
  assert.equal(switchNetworkAnswer({ network: "testnet-10" }, false).error.code, TRESTLY_CODE.unsupported);
  assert.equal(switchNetworkAnswer({ network: "devnet" }, false).error.code, TRESTLY_CODE.invalid);
  assert.equal(switchNetworkAnswer(null, false).error.code, TRESTLY_CODE.invalid);
  assert.deepEqual(trestlyParams(undefined), { params: null });
  assert.deepEqual(trestlyParams({ a: "1" }), { params: { a: "1" } });
  assert.equal(trestlyParams({ big: "x".repeat(5000) }).error.code, TRESTLY_CODE.invalid);
});

await check("balances: read in the offscreen page - plain KAS, kUSDT only as the node shows it at its covenant", () => {
  assert.match(background, /const answer = await ext\.runtime\.sendMessage\(\{ type: "offscreen-trestly-balances", address, lastNode \}\);/);
  assert.match(background, /if \(!\/\^\\d\+\$\/\.test\(String\(kas \?\? ""\)\) \|\| !\/\^\\d\+\$\/\.test\(String\(kusdt \?\? ""\)\)\) return trestlyError/);
  assert.match(offscreen, /const kas = own\.filter\(\(u\) => !u\.covenantId\)\.reduce\(\(sum, u\) => sum \+ u\.amount, 0n\);/);
  assert.match(offscreen, /const result = await verifiedCoins\(\{/);
  assert.match(offscreen, /return \{ kas: kas\.toString\(\), kusdt: result\.units\.toString\(\) \};/);
  const imports = offscreen.split("\n").filter((l) => l.startsWith("import ")).join("\n");
  assert.doesNotMatch(imports, /vault|wallet\.js|kusdt\.js"|swap-kusdt/, "nothing secret in the offscreen page");
  assert.doesNotMatch(offscreen, /secretKeyFor|privateKeyHex/);
  // one offscreen page for both jobs: the clipboard clear doesn't close it under Trestly's reads
  assert.match(background, /if \(offscreenUsers > 0 \|\| offscreenIdleTimer\) return;/);
});

await check("a trade: the connected account must be the open one; the key only after Approve and the worker's claim", () => {
  const screen = approve.slice(approve.indexOf("async function showTrestlyTradeApproval"), approve.indexOf("// --- send Kaspa ---"));
  assert.match(approve, /if \(request\.kind === "trestlyTrade"\) return showTrestlyTradeApproval\(request, ctx\);/);
  assert.match(screen, /if \(view\.activeAccountId !== connection\.accountId\) \{/);
  assert.match(screen, /if \(kusdtAccount\(\) !== connection\.main\) \{/);
  assert.match(screen, /const target = \{ label: connection\.addressLabel, address: connection\.address, spendingIndex: connection\.spendingIndex \};/);
  // the wallet password first (audit 2026-12-05 K1), then the claim
  assert.match(screen, /beforeKey: async \(\) => \{[\s\S]*?if \(!\(await confirmSpend\(\{[\s\S]*?\}\)\) \|\| !onScreen\(\)\) return false;[\s\S]*?if \(!\(await ctx\.claim\(\)\)\) \{ claimTookOver = true; return false; \}\n\s+\/\/ from here, closing the window tells the site "it may have gone through"\n\s+ctx\.markSending\(true\);/);
  assert.match(screen, /<button id="ok" \$\{armed && !blocked \? "" : "disabled"\}>Approve<\/button>/, "armed late, never while blocked");
  assert.match(screen, /ctx\.armWhenSeen\(\(\) => \{ armed = true; paint\(\); \}, \(\) => \{ armed = false; paint\(\); \}\);/);
  assert.match(screen, /if \(error\?\.code === TRESTLY_CODE\.rejected\) \{ ctx\.reject\(\); return; \}/);
  assert.match(screen, /if \(error\?\.maybeSent\) \{\n\s+ctx\.fail\(/);
  const glue = read("src/swap-kusdt.js");
  assert.match(glue, /if \(\(await beforeKey\(\)\) !== true \|\| isClosed\(\)\) return false;\n\s+const hex = await secretKeyFor/);
});

await check("a site swap is recorded like K's own: the kUSDT history, the bell, Buy/Sell History", () => {
  assert.match(approve, /noteKusdtSwap\(\{ record, target, owner: connection\.main \}\);/);
  assert.match(approve, /recordSiteKusdtSwap\(record, connection\.address, connection\.main\);/);
  assert.match(read("src/swaps.js"), /export function recordSiteKusdtSwap\(record, address, main\) \{/);
});

await check("the trade's own error goes back to the site; Decline is 4001", () => {
  assert.deepEqual(approvalAnswer({}, { siteError: { code: -32002, message: "K is already working on a request." } }), { error: { code: -32002, message: "K is already working on a request." } });
  assert.equal(siteErrorAnswer({ message: "x\u0000y" }).error.code, TRESTLY_CODE.failed);
  assert.equal(siteErrorAnswer({ message: "x\u0000y" }).error.message, "x y");
  assert.equal(siteErrorAnswer(null), null);
  assert.deepEqual(approvalAnswer({ sending: false }, { error: true }), rejected());
});

await check("the approval: K iOS's rows for a swap, a deposit and a withdrawal", () => {
  const buy = { side: "buy", amountIn: "1000000000", quote: "260000", minOut: "257400", tokenValue: "150000000", feeAbout: "3000" };
  assert.equal(trestlyApprovalTitle("kusdt_swap", buy), "Buy kUSDT");
  assert.equal(trestlyApprovalTitle("kusdt_swap", { side: "sell" }), "Sell kUSDT");
  assert.equal(trestlyApprovalTitle("kusdt_addLiquidity", {}), "Add to the Pool");
  assert.equal(trestlyApprovalTitle("kusdt_removeLiquidity", {}), "Remove from the Pool");
  const rows = trestlyApprovalRows({ method: "kusdt_swap", prepared: buy }).map((r) => r.label);
  assert.deepEqual(rows, ["You Pay", "You Receive", "Minimum the Site Set", "Kept in Your Token"]);
  assert.deepEqual(trestlyApprovalRows({ method: "kusdt_swap", prepared: buy, seen: { quote: "270000" } }).map((r) => r.label),
    ["You Pay", "You Receive", "You Saw", "Minimum the Site Set", "Kept in Your Token"]);
  const add = trestlyApprovalRows({ method: "kusdt_addLiquidity", prepared: { kasIn: "100000000", tokensIn: "26000", askedKasIn: "200000000", askedTokensIn: "26000", quote: "12", positionValue: "150000000" } });
  assert.deepEqual(add.map((r) => r.label), ["You Add", "The Site Asked", "Pool Shares", "Kept in the Position"]);
  const remove = trestlyApprovalRows({ method: "kusdt_removeLiquidity", prepared: { shares: "12", kasOut: "100000000", tokensOut: "26000" } });
  assert.deepEqual(remove.map((r) => r.label), ["Pool Shares", "You Receive About"]);
  assert.equal(trestlyApprovalNote("kusdt_swap"), TRESTLY_APPROVAL_TEXT.noteSwap);
  assert.equal(trestlyApprovalNote("kusdt_addLiquidity"), TRESTLY_APPROVAL_TEXT.noteLiquidity);
});

await check("the approval's warnings, and Approve off while Trestly says it would be refused", () => {
  const w = trestlyApprovalWarnings({ paused: true, belowMinimum: true, offRatio: true, unread: true, feeShare: true });
  assert.deepEqual(w, [TRESTLY_APPROVAL_TEXT.paused, TRESTLY_APPROVAL_TEXT.belowMinimum, TRESTLY_APPROVAL_TEXT.offRatio, TRESTLY_APPROVAL_TEXT.unread, TRESTLY_APPROVAL_TEXT.feeShare]);
  const breaker = trestlyApprovalWarnings({ breaker: JSON.stringify({ maxKasOut: "100000000", fit: "0" }) });
  assert.match(breaker[0], /circuit breaker lets sells take out at most/);
  assert.equal(breaker[1], TRESTLY_APPROVAL_TEXT.noSellFits);
  assert.equal(trestlyApprovalBlocked({ blocked: true }), true);
  assert.equal(trestlyApprovalBlocked({}), false);
  assert.deepEqual(trestlyTradeResult({ txid: "a".repeat(64), amountOut: "5", confirmed: true }), { txid: "a".repeat(64), amountOut: "5", confirmed: true });
});

await check("approvals open in K's toolbar popup over the site's window, a window only where the popup can't be opened (owner 2026-11-30)", () => {
  assert.match(background, /await ext\.action\.setPopup\(\{ popup: `\$\{POPUP_PAGE\}\?view=approve&id=\$\{encodeURIComponent\(entry\.id\)\}` \}\);\n\s+await ext\.action\.openPopup\(Number\.isInteger\(windowId\) \? \{ windowId \} : \{\}\);/);
  assert.match(background, /entry\.inPopup = await openInToolbarPopup\(entry, windowId\);\n\s+if \(entry\.inPopup\) \{/);
  assert.match(background, /\} else \{\n\s+try \{\n\s+const win = await ext\.windows\.create\(\{/, "the window only as the fallback");
  // the popup is K's own again: once the request's page is up, when it's answered, and on a restart
  // (through the popup chain, audit 2026-12-05 K5: the page up lets the next request have it)
  assert.match(background, /entry\.port = port;\n\s+entry\.popupLoaded\?\.\(\);/);
  assert.match(background, /approvals\.delete\(id\);\n\s+if \(entry\.inPopup\) entry\.popupLoaded\?\.\(\);/);
  assert.match(background, /opened\(true\);\n[\s\S]*?setTimeout\(resolve, POPUP_LOAD_MS\);\n\s+\}\);\n\s+await resetActionPopupNow\(\);/);
  assert.match(background, /\/\/ a worker that restarted holds no requests: the popup is K's own again\nresetActionPopup\(\);/);
  // the site's own window, from the browser's record of the sender
  assert.match(background, /handleTrestlyRequest\(method, message\.params \?\? null, origin, sender\?\.tab\?\.windowId \?\? null\)/);
  // closing the popup (a click elsewhere) is a rejection, or "may have been sent" once sending
  assert.match(approve, /ext\.runtime\.connect\(\{ name: `approval:\$\{id\}` \}\);/);
  assert.match(background, /port\.onDisconnect\.addListener\(\(\) => \{\n\s+if \(entry\.port === port\) settle\(entry, entry\.sending \? maybeSent\(\) : rejected\(\)\);/);
  assert.match(background, /setTimeout\(\(\) => \{ if \(!entry\.port && !entry\.done\) settle\(entry, rejected\(\)\); \}, POPUP_LOAD_MS\);/);
});

await check("Trestly's connect picks the address: the Chatting Address or a regular one, never a quantum one; it's kept, derived again and checked (owner 2026-11-30)", () => {
  const connect = approve.slice(approve.indexOf("async function showConnect"), approve.indexOf("async function ethereumAddressOf"));
  assert.match(connect, /const picksAddress = isTrestlySiteOrigin\(request\.origin\);/);
  // as K iOS's Open Trestly: the Chatting Address, addresses holding kUSDT, regular ones holding
  // KAS (hidden too, never quantum: kusdtFromChoices), and a Fresh Address - each with KAS and kUSDT
  assert.match(connect, /const list = await kusdtFromChoices\(\)\.catch\(\(\) => null\);/);
  assert.match(connect, /try \{ fresh = kusdt\(\)\.freshReceive\?\.\(\{ hold: true \}\) \|\| null; \} catch \{ fresh = null; \}/);
  assert.match(connect, /next\.push\(\{ index: fresh\.index, label: "Fresh Address", address: fresh\.address, kasSompi: 0n, units: 0n, fresh: true \}\);/);
  assert.match(connect, /if \(pickedChoice\?\.fresh && pickedChoice\.address === identity\.address\) await wallet\.revealFreshReceiveSlot\(pickedIndex, \{ accountId: chosen \}\);/);
  assert.match(connect, /c\.kasSompi == null \? "-- KAS" : `\$\{wallet\.formatKas\(c\.kasSompi, 8\)\} KAS`/);
  assert.match(connect, /c\.units == null \? "-- kUSDT" : formatKusdt\(BigInt\(c\.units\)\)/);
  assert.match(read("src/swap-kusdt.js"), /if \(r\.quantum \|\| isQuantumIndex\(r\.index\) \|\| !\(r\.balanceSompi > 0n\) \|\| list\.some\(\(c\) => c\.address === r\.address\)\) continue;/);
  assert.match(connect, /\? await wallet\.spendingIdentityFor\(chosen, pickedIndex\)\n\s+: await wallet\.identityFor\(chosen\);/, "derived from the words, not the cache");
  assert.match(connect, /\.\.\.\(picksAddress && Number\.isInteger\(pickedIndex\) \? \{ spendingIndex: pickedIndex \} : \{\}\),/);
  // a picked address doesn't follow Change Chatting Address, and must still derive to itself
  assert.match(approve, /if \(Number\.isInteger\(entry\.spendingIndex\)\) continue;/);
  assert.match(approve, /if \(!own \|\| own\.address !== connection\.address\) \{ toast\(/);
  assert.match(read("src/wallet.js"), /if \(!Number\.isInteger\(index\) \|\| index < 0 \|\| isQuantumIndex\(index\)\) throw new Error\("Only a regular address can be connected here\."\);/);
});

await check("the offscreen page is built, with both its jobs", () => {
  assert.match(read("vite.config.mjs"), /offscreen: here\("offscreen\.html"\),/);
  assert.match(read("offscreen.html"), /<script type="module" src="\.\/src\/offscreen\.js"><\/script>/);
  assert.match(offscreen, /if \(message\?\.type === "offscreen-clear-clipboard"\) \{/);
  assert.match(offscreen, /if \(message\?\.type === "offscreen-trestly-balances"\) \{/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
