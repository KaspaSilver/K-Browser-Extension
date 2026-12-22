// K iOS 7d3fc478 and 7612c310 (K-Desktop 2a0f4f7, 0792cb3): kUSDT, Trestly and the debit card buy are
// back as they were (0ca6a29 reverted), with Receive handing out regular addresses again; the Wallet's
// squares keep K's green with the name beside the icon; and the 2026-12-07-2 through 2026-12-08-6
// audits' wallet findings the extension has: the swap payout never quantum, fresh addresses held and
// checked on chain, kUSDT holders never handed out, addresses given out by hand recorded, slots K hid
// by itself back once paid, kUSDT's fresh address checked and handed out after a second, K's panel for
// the two Hide All questions. The time-frame cycle is tools/test-ios-7d3fc478-cycle.mjs.
// Run: node tools/test-ios-7d3fc478.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";
import { releaseFundedWaiting, FRESH_SLOT_PURPOSE } from "../src/receive-waiting.js";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, {});
const { squareHtml } = await import("../src/wallet-home.js");
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const wallet = read("src/wallet.js");
const kusdtJs = read("src/kusdt.js");
const screens = read("src/kusdt-screens.js");
const manage = read("src/manage.js");
const swaps = read("src/swaps.js");
const popup = read("src/popup.js");

await check("kUSDT, Trestly and the debit card buy are back; Receive hands out regular addresses", () => {
  for (const file of ["src/kusdt.js", "src/kusdt-screens.js", "src/trestly-approve.js", "src/buy-kaspa.js", "src/swap-kusdt.js", "shared/engine/kusdt.js", "shared/kusdt/kusdt_wasm_bg.wasm"]) {
    assert.ok(existsSync(new URL(file, root)), file);
  }
  assert.match(popup, /assetsRowHtml/);
  assert.match(wallet, /if \(state\.receiveIndex != null && !isQuantumIndex\(state\.receiveIndex\)/);
  assert.match(read("src/receive-screen.js"), /kaspaAndKusdt/);
});

await check("a square: icon, its name beside it and the arrow on top; the figure under them with the badge beside it", () => {
  const html = squareHtml({ id: "domains", title: "Your Usernames", icon: "<svg></svg>", detail: "3", badge: '<span class="nav-row-expired">1 Expired</span>' });
  const top = html.match(/<span class="wallet-square-top">(.*?)<\/span><\/span>\s*<span class="wallet-square-bottom">/s)?.[1] || "";
  assert.match(top, /wallet-square-icon/);
  assert.match(top, /<span class="wallet-square-title">Your Usernames<\/span>/);
  assert.match(top, /wallet-square-arrow/, "the arrow always");
  assert.doesNotMatch(top, /1 Expired/, "never beside the name (audit 2026-12-08-3 L29)");
  assert.match(html, /<span class="wallet-square-bottom"><span class="wallet-square-detail">3<\/span><span class="nav-row-expired">1 Expired<\/span><\/span>/);
  assert.match(html, /wallet-square-ghost/);
  assert.match(squareHtml({ id: "x", title: "Portfolio", icon: "", detail: "" }), /<span class="wallet-square-detail">&nbsp;<\/span>/, "its line kept");
  const css = read("src/wallet-home.css");
  assert.match(css, /\.wallet-square-title \{[^}]*font-weight: 650;[^}]*color: var\(--text\)/s);
  assert.match(css, /color-mix\(in srgb, var\(--kaspa\) 30%, transparent\)/, "K's green");
});

await check("Choose an Address never pays a swap to a quantum-protected address (audit 2026-12-07-2 L22)", () => {
  assert.match(swaps, /mountOwnAddressList\(el, \{\n\s+selectedAddress: state\.payoutOverride\?\.address \|\| null,\n\s+excludeQuantum: true,/);
  assert.match(swaps, /if \(state\.payoutOverride\?\.index != null && wallet\.isQuantumIndex\(state\.payoutOverride\.index\)\) state\.payoutOverride = null;/);
});

await check("Receive and Generate hold their slot while it's checked, and past the end check it on chain (2026-12-08 M2, -2 L16, -3 L15)", () => {
  assert.equal(FRESH_SLOT_PURPOSE.generate, "generate");
  assert.match(wallet, /async function lowestUnusedRegularIndex\(account, \{ purpose = null, recycledOnly = false \} = \{\}\)/);
  assert.match(wallet, /if \(purpose\) freshSlotHolds\.hold\(account\.id, purpose, index\);\n\s+let used = await knownUsedState\(address\);/);
  assert.match(wallet, /return \(await verifiedFreshRegularSlot\(account, \{ skip: \[\.\.\.\(kusdtHeld \|\| \[\]\)\], purpose \}\)\)\.index;/);
  assert.match(wallet, /lowestUnusedRegularIndex\(account, \{ purpose: FRESH_SLOT_PURPOSE\.generate \}\)/);
  assert.match(wallet, /return await claimNextRegularSlot\(account, \{ index, purpose: FRESH_SLOT_PURPOSE\.generate \}\);/);
  assert.match(wallet, /freshSlotHolds\.release\(account\.id, FRESH_SLOT_PURPOSE\.generate\);/);
});

await check("a slot that may hold kUSDT is never handed out; nothing is recycled while kUSDT isn't known (2026-12-08 M3, -4 L27)", () => {
  assert.match(kusdtJs, /wallet\.setKusdtHoldingIndices\(kusdtPossibleIndices\);/);
  assert.match(kusdtJs, /if \(held == null \|\| !instance\.lastRefreshed\) return null;/);
  assert.match(kusdtJs, /indexOfHoldingId\(row\.holdingId\)/, "slots its activity names too");
  assert.match(wallet, /i === 0 \? unseenFirst && !kusdtHeld\?\.has\(0\) : kusdtHeld != null && i !== state\.activeIndex && !kusdtHeld\.has\(i\)/);
  // and while kUSDT isn't known yet (audit 2026-12-13 money L3)
  assert.match(wallet, /kusdtHeldNow != null && !kusdtHeldNow\.has\(state\.receiveIndex\)/, "Receive's pointer moves on");
});

await check("an address given out by hand is never handed out again as fresh (2026-12-08-3 M14, -6 L21)", () => {
  assert.match(wallet, /export async function noteIndexHandedOut\(accountId, index\)/);
  assert.match(manage, /noteGivenOut\(index\);/, "a spending address's QR");
  assert.match(manage, /if \(action === "copy"\) \{ copyText\(row\.address\); noteGivenOut\(row\.index\); \}/);
  assert.match(read("src/request-payment.js"), /wallet\.noteIndexHandedOut\(state\.accountId, state\.chosen\.index\)/);
  assert.match(screens, /wallet\.noteIndexHandedOutHere\(h\.spendingIndex\)/);
  // a quantum one: a request's Fresh Address and Generate record it; recycling skips it
  assert.match(wallet, /claimFreshQuantumSlot\(account, \{ handedOut: true \}\)/);
  assert.match(wallet, /claimFreshQuantumSlot\(account, \{ shown: true, handedOut: true \}\)/);
  assert.match(wallet, /&& i !== state\.receiveIndex && !state\.receiveHandedOut\.includes\(i\)\);/);
  // build 182's quantum Receive pointer is retired
  assert.match(wallet, /if \(state\.receiveIndex != null && isQuantumIndex\(state\.receiveIndex\)\) await noteIndexHandedOut\(account\.id, state\.receiveIndex\);/);
});

await check("a slot K hid by itself comes back once it holds Kaspa; a hide by hand or Hide All forgets it (2026-12-08-4 L26)", () => {
  // the same release as a waiting receive address, from live figures only
  const out = releaseFundedWaiting([3, 5, 6], [2, 3, 5, 6], (i) => ({ 3: 0n, 5: 10n, 6: null })[i]);
  assert.deepEqual(out.released, [5]);
  assert.deepEqual(out.waiting, [3, 6]);
  assert.deepEqual(out.hidden, [2, 3, 6]);
  assert.match(wallet, /autoHidden: indexList\(raw\.autoHidden\)/);
  assert.match(wallet, /const auto = releaseFundedWaiting\(state\.autoHidden, next\.hidden, kasOf\);/);
  assert.match(wallet, /autoHidden: state\.autoHidden\.filter\(\(i\) => i !== Number\(index\)\)/);
  assert.match(wallet, /receiveWaiting: \[\], autoHidden: \[\] \}\);/);
  assert.match(wallet, /hidden: \[\.\.\.hidden\], autoHidden: \[\.\.\.state\.autoHidden, \.\.\.covered\] \}\);/, "Address Visibility past the end");
  // from the list as it is when written, under the lock (audit 2026-12-13 money M2)
  assert.match(wallet, /hidden: \[\.\.\.hidden\], autoHidden: \[\.\.\.now\.autoHidden, \.\.\.covered\] \}\);\n\s+\}\);/, "Discover");
  assert.match(wallet, /autoHidden: \[\.\.\.now\.autoHidden, \.\.\.covered\],/, "a swap's payout");
});

await check("Receive kUSDT: its fresh address is checked on chain and handed out after a second (2026-12-08 L16, -2 L13, -2 L14)", () => {
  assert.match(wallet, /export async function checkFreshRegularSlot\(accountId, index\)/);
  assert.match(screens, /used = await wallet\.checkFreshRegularSlot\(accountId, shown\);/);
  assert.match(screens, /R\.fresh = w\.freshReceive\(\{ hold: true \}\);/);
  assert.match(screens, /R\.timer = setTimeout\(\(\) => \{ R\.timer = null; if \(here\(\) && R\.useFresh\) handOut\(\); \}, RECEIVE_REVEAL_MS\);/);
  assert.match(screens, /const done = \(\) => \{\n\s+R\.closed = true;\n\s+stopTimer\(\);/);
  assert.match(read("src/approve.js"), /wallet\.checkFreshRegularSlot\(kusdtAccountId\(\), fresh\.index\)/, "Open Trestly's too");
  // Generate: the checked, held pick, past kUSDT's
  assert.match(screens, /const index = await wallet\.generateRegularSpendingAddress\(\);/);
  assert.doesNotMatch(screens, /w\.generateFresh\(\)/);
});

await check("the two Hide All questions and the kUSDT notice are K's panel (2026-12-08-5 L40)", () => {
  assert.match(screens, /\$\("#kusdt-hide-all"\)\.onclick = \(\) => askInPanel\(/);
  assert.match(manage, /\$\("#hide-all"\)\.onclick = \(\) => askInPanel\(/);
  assert.match(manage, /askInPanel\(\{ title: KUSDT_LISTED_ALERT_TITLE, note: KUSDT_LISTED_HIDE_MESSAGE, choices: \[\{ title: "OK" \}\], cancel: false \}\);/);
});

await check("kUSDT Discover rings for a new coin on an address already read (shared/ from K-Desktop 0792cb3)", () => {
  const shared = read("shared/ui/kusdt-wallet.js");
  assert.match(shared, /const firstLook = store\.seenOutpoints\(\) == null;/);
  assert.match(shared, /await announce\(previous, owner\);/);
});

if (failures.length) {
  console.error(failures.join("\n\n"));
  console.error(`\n${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
