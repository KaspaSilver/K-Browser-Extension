// The 2026-12-13 audit's fixes (AUDIT_2026-12-13.md). Run where it can be, read from the source where
// it can't (the popup's wiring). Nothing reaches a network.
// Run: node tools/test-audit-2026-12-13.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, { "src/account-backup.js": { keepRest: true, backupBannerHtml: () => "" } });
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const { claimDecision } = await import("../src/site-rules.js");
const { isTrestlySiteForNetwork, TRESTLY_ANY_NETWORK_METHODS } = await import("../src/trestly-site.js");
const dock = await import("../src/dock.js");
const { render } = await import("../src/ui.js");

await check("H1: Back from a Notifications row draws Notifications, and the Wallet tab isn't left on that screen", () => {
  const drawn = [];
  dock.showsDock("manage-chat");
  dock.registerTab("profile", () => { drawn.push("wallet"); render("<div></div>", "home"); });
  dock.registerTab("notifications", () => { drawn.push("notifications"); render("<div></div>", "notifications"); });
  dock.enableDock(true);
  render("<div></div>", "notifications");
  // a row opens a Wallet-tab screen, which files itself as the Wallet's place
  render("<div></div>", "manage-chat");
  dock.remember(() => { drawn.push("manage-chat"); render("<div></div>", "manage-chat"); });
  assert.equal(dock.currentTab(), "profile");
  // the old Back: the same screen again, for ever
  dock.returnToTab();
  assert.equal(drawn.at(-1), "manage-chat");
  // the fix (popup.js openBell's back)
  dock.resetTab("profile");
  dock.selectTab("notifications");
  assert.equal(drawn.at(-1), "notifications");
  assert.equal(dock.currentTab(), "notifications");
  dock.selectTab("profile");
  assert.equal(drawn.at(-1), "wallet", "the Wallet opens on its own first screen");
  assert.match(read("src/popup.js"), /const back = \(\) => \{ dock\.resetTab\("profile"\); openBell\(\); \};/);
});

await check("H2: Delete refuses an account another window removed; it never resets the wallet over it", () => {
  const src = read("src/onboarding.js");
  const fn = src.slice(src.indexOf("export async function deleteAccount"));
  assert.ok(fn.indexOf('if (!view.accounts.some((a) => a.id === accountId)) throw new Error(ACCOUNT_GONE);') < fn.indexOf("vault.resetWallet()"));
});

await check("M1: a vault storage that fails to open is an error with Try Again, never an empty wallet", () => {
  const store = read("src/vault-store.js");
  assert.match(store, /async function idbUsable\(\) \{\n\s+return typeof indexedDB !== "undefined";\n\}/);
  assert.match(read("src/popup.js"), /boot\(\)\.catch\(\(error\) => \{[\s\S]*K couldn't open your wallet's storage\.[\s\S]*id="boot-retry">Try Again/);
});

await check("M2-M4, L1-L9: the Delete total, Receive's hand-out, Notifications' height and the Lows", () => {
  assert.match(read("src/delete-account.js"), /const card = document\.querySelector\("\[data-delete-total\]"\);\n\s+total\?\.then\(\(sompi\) => paintTotal\(card, sompi\)/);
  assert.match(read("src/delete-account.js"), /const value = card\?\.isConnected \?/);
  const receive = read("src/receive-screen.js");
  assert.match(receive, /if \(handing\?\.seq === state\.pageSeq\) return handing\.promise;/);
  assert.match(receive, /if \(result\.status === "notNow" && onPage\(page, pageSeq\) && state\.fresh === picked\) scheduleReveal\(\);/);
  assert.match(read("src/styles.css"), /body\.dock-on #app\[data-screen="notifications"\] > \.bell-page \{ flex: 1; min-height: 0; overflow-y: auto; \}/);
  assert.doesNotMatch(read("src/price-core.js"), /sevenDay|SevenDay/, "L1");
  assert.match(read("src/theme.js"), /addEventListener\?\.\("storage", \(event\) => \{ if \(event\.key === THEME_KEY\) applyTheme\(\); \}\)/, "L2");
  assert.match(read("src/bell.js"), /pageListenerOff\?\.\(\);/, "L3");
  assert.match(read("src/popup.js"), /noteBackupContext\(mine\);\n\s+if \(remindBackup/, "L4");
  assert.ok(read("src/vault.js").indexOf("await removeVault();") < read("src/vault.js").indexOf("await clearSession();\n  const all"), "L5");
  assert.match(read("src/popup.js"), /if \(\(await vault\.readAccounts\(\)\)\.accounts\.length > 1\) await setLoggedOut\(true\);\n\s+await deleteAccount/, "L6");
  assert.match(read("src/popup.js"), /if \(!held \|\| stale\(\) \|\| s\.addresses\?\.main !== main\) return;/, "L7");
  assert.match(read("src/account-scope.js"), /`kachat-swap-agreements-v2:\$\{key\}`/, "L8");
  assert.match(read("src/ui.js"), /if \(!form\.isConnected \|\| app\.dataset\.screen !== "gate"\) return;/, "L9");
});

await check("S2, S4: a request asked on another network, or for another account or address, is expired at its claim", () => {
  const entry = { kind: "sendKaspa", done: false };
  assert.deepEqual(claimDecision({ entry, unlocked: true, loggedOut: false }), { ok: true });
  assert.deepEqual(claimDecision({ entry, unlocked: true, loggedOut: false, sameNetwork: false }), { ok: false, reason: "expired" });
  assert.deepEqual(claimDecision({ entry, unlocked: true, loggedOut: false, sameConnection: false }), { ok: false, reason: "disconnected" });
  assert.deepEqual(claimDecision({ entry: { kind: "connect" }, unlocked: true, loggedOut: false, sameConnection: false }), { ok: true }, "a Connect isn't connected yet");
  const bg = read("src/background.js");
  assert.match(bg, /entry\.testnet = await onTestnet\(\);\n\s+entry\.connectedAs = connectedAs\(\(await connections\(\)\)\[origin\]\);/);
  // the approval window isn't reloaded by a network switch elsewhere
  const popup = read("src/popup.js");
  assert.ok(popup.indexOf("if (isApproval) return;\n  // The network was switched") > 0);
});

await check("S1, S3: a Trestly trade's Chatting Address key is checked against its address; a changed signer answers the site", () => {
  assert.match(read("src/kusdt.js"), /wallet\.privateKeyHex\(\{ kind: "main" \}, \{ fromAddress: holding\.address \}\)/);
  assert.match(read("src/approve.js"), /ctx\.fail\(\{ code: 4001, message: SIGNER_CHANGED_MESSAGE \}, \{ keepOpen: true \}\);/);
});

await check("K1, K4, W1 (engine, K-Desktop 1c3fac8): claims merge by id, removed ones stay gone; the commit is capped at the quoted rate; a kUSDT trade is held before it's sent", async () => {
  const { mergeRegistrations } = await import("../shared/engine/kachat-names/actions.js");
  const stored = [{ id: "Y", name: "y", salt: "y", createdAt: 1, updatedAt: 1 }, { id: "X", name: "x", salt: "x", createdAt: 2, updatedAt: 2 }];
  // this window holds only Y: X (another window's claim, with its salt) stays
  const merged = mergeRegistrations(stored, [{ id: "Y", name: "y", salt: "y", createdAt: 1, updatedAt: 3, commitTxId: "t" }]);
  assert.deepEqual(merged.map((r) => r.id), ["Y", "X"]);
  assert.equal(merged[0].commitTxId, "t");
  assert.equal(merged[1].salt, "x");
  // one another window removed never comes back from this window's copy
  assert.deepEqual(mergeRegistrations([], stored, { X: Date.now() }).map((r) => r.id), ["Y"]);
  // the extension uses the engine's merge and its "storage" reload (localStorage is shared by the popup and the tab)
  const names = read("src/kachat-names.js");
  assert.match(names, /storage: localStorageAdapter, wallet: walletHooks/);
  assert.doesNotMatch(names, /claimsStorageAdapter|mergeClaimsText/);
  assert.match(read("shared/engine/kachat-names/actions.js"), /globalThis\.addEventListener\?\.\("storage"/);
  assert.match(read("src/kachat-live.js"), /maxPrice: q\.price, feeTier: tier, maxFeerate: q\.feerate, wallet: payer \}\)/);
  const trade = read("shared/engine/kusdt-trade.js");
  assert.ok(trade.indexOf("hold(address, coinsBefore);") < trade.indexOf('await call("execute", request)'));
});

await check("K2: a resent claim's commit gets the first send's held coins; every other read leaves them out", async () => {
  const tx = await import("../shared/engine/transactions.js");
  const { KachatNamesActions } = await import("../shared/engine/kachat-names/actions.js");
  const coin = (id) => ({ outpoint: { transactionId: id.repeat(64), index: 0 }, amount: 100_000_000n });
  const listed = [coin("a"), coin("b")];
  // as the extension holds a send's coins (wallet.js pushHolds): on the just-spent list, until its own time
  const until = Date.now() + 300_000;
  tx.noteSpentOutpoints([`${"a".repeat(64)}:0`], until - tx.JUST_SPENT_HOLD_MS);
  assert.equal(tx.hasReservedOutpoints(), false);
  // the extension's getUtxosWithCovenants, as wallet.js answers it
  const engine = { getUtxosWithCovenants: async (_, { includeJustSpent = false } = {}) => (includeJustSpent ? listed : tx.excludeJustSpentUtxos(listed)) };
  const walletUtxos = KachatNamesActions.prototype._walletUtxos;
  assert.deepEqual((await walletUtxos.call({ engine }, "kaspa:x")).map((u) => u.outpoint.transactionId[0]), ["b"]);
  assert.deepEqual((await walletUtxos.call({ engine }, "kaspa:x", { includingHeld: true })).map((u) => u.outpoint.transactionId[0]), ["a", "b"]);
  assert.equal(tx.coinsInUseReason([`${"a".repeat(64)}:0`]), "held");
  tx.clearJustSpentOutpoints();
  const w = read("src/wallet.js");
  assert.match(w, /for \(const \[key, hold\] of Object\.entries\(spentCoins\)\) noteSpentOutpoints\(\[key\], hold\.until - JUST_SPENT_HOLD_MS\);/);
  assert.doesNotMatch(w, /setReservedOutpoints/);
  assert.match(w, /async getUtxosWithCovenants\(addresses, \{ includeJustSpent = false \} = \{\}\)/);
  assert.match(w, /return includeJustSpent \? out : excludeJustSpentUtxos\(out\);/);
  // a trade that can't read its coins still waits while a hold is live
  assert.match(read("src/swap-kusdt.js"), /anyReserved: \(\) => wallet\.heldOutpointKeys\(\)\.size > 0,/);
});

await check("K3, K5: Set as Primary never saves over a profile it couldn't read; a left account's names go", () => {
  const live = read("src/kachat-live.js");
  assert.match(live, /if \(!profile && readFailed\) throw new Error\(PRIMARY_PROFILE_UNREAD\);/);
  assert.match(live, /readFailed = String\(error\?\.message \|\| ""\) !== "not found";/);
  assert.match(live, /if \(kachatBoundAddress\(\) === bound\) this\.mine = mine;/);
  assert.match(read("src/popup.js"), /liveHub\.forgetAccount\(\);/);
});

await check("W1, W2, W4, W5: kUSDT's Swap Sending line, a payout given back, Trestly per network, Fund from another address", () => {
  const swaps = read("src/swaps.js");
  assert.match(swaps, /sendingLine \?\?= noteSendingSwap\(\{ owner, summary: sendingSummary \}\);/);
  assert.equal((swaps.match(/clearSendingSwap\(owner, sendingLine\);/g) || []).length, 2, "cleared on either answer");
  assert.match(swaps, /if \(IS_TESTNET\) \{ failSwap\(SWAP_GUARD_TEXT\.mainnetOnly\); return; \}/);
  assert.match(swaps, /if \(reservedPayout && !made && !gone\(\) && !state\.payoutOverride\) \{/);
  assert.equal(isTrestlySiteForNetwork("https://trestly.io", false), true);
  assert.equal(isTrestlySiteForNetwork("https://testnet.trestly.io", false), false);
  assert.equal(isTrestlySiteForNetwork("https://testnet.trestly.io", true), true);
  assert.ok(TRESTLY_ANY_NETWORK_METHODS.includes("kaspa_getNetwork") && !TRESTLY_ANY_NETWORK_METHODS.includes("kusdt_swap"));
  assert.match(read("src/kusdt-screens.js"), /chooseFrom: f\.spendingIndex == null,/);
  assert.match(read("src/send.js"), /choosingFrom: opts\.source\?\.kind === "spending" \|\| opts\.chooseFrom === true,/);
});

await check("money: folded change counted once; the scan's hidden list fresh; Generate's recycle in one write", () => {
  const send = read("src/send.js");
  assert.match(send, /return folded > 0 \? Math\.max\(state\.base\.policyKas, \(Number\(state\.base\.sdkBaseKas\) \|\| 0\) \+ folded\) : state\.base\.policyKas;/);
  // 2.05 KAS, 2.0 sent, 0.05 folded: the least fee is the 0.05 not sent, not 0.0002 + 0.05
  const least = (policy, floor, folded) => (folded > 0 ? Math.max(policy, floor + folded) : policy);
  assert.ok(2.0 + least(0.0002, 0.000002, 0.049998) <= 2.05 + 1e-12);
  const wallet = read("src/wallet.js");
  assert.match(wallet, /await withSpendingLock\(account\.id, async \(\) => \{\n\s+const now = await spendingState\(account\.id\);\n\s+const hidden = new Set\(now\.hidden\);/);
  assert.match(wallet, /const taken = await withSpendingLock\(account\.id, async \(\) => \{/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
