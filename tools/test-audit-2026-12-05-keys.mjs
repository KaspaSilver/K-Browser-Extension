// Audit 2026-12-05, keys and website requests (K1, K3-K9): the wallet password before a trade or
// permit a site asked for, Sign Message pinned to the shown address, the cross-site Connect
// cooldown, the toolbar popup taking turns, Disconnect on both networks, the clipboard cleared at
// 30 s, the passphrase migration's write inside the vault lock, and Delete Account's txid notes.
// Pure functions where there are some, else the source. Run: node tools/test-audit-2026-12-05-keys.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  openCooldownLeft, cooldownLeft, REJECT_COOLDOWN_MS, UNASKED_KINDS, signerMatches, SIGNER_CHANGED_MESSAGE,
} from "../src/site-rules.js";
import { accountDataKeys } from "../src/account-scope.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const approve = read("src/approve.js");
const background = read("src/background.js");
const vault = read("src/vault.js");
const between = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

check("K1: a trade a site asked for asks the wallet password before the key; Cancel declines", () => {
  const screen = between(approve, "async function showTrestlyTradeApproval", "// --- the card buy's USDC permit");
  assert.match(approve, /import \{ confirmSpend \} from "\.\/spend-auth\.js";/);
  // the password, then the claim, then "sending", all before swap-kusdt.js fetches the key
  const beforeKey = screen.slice(screen.indexOf("beforeKey: async () => {"));
  const password = beforeKey.indexOf("await confirmSpend(");
  const claim = beforeKey.indexOf("await ctx.claim()");
  const sending = beforeKey.indexOf("ctx.markSending(true)");
  assert.ok(password > 0 && password < claim && claim < sending, "password, claim, then sending");
  assert.match(beforeKey, /\}\)\) \|\| !onScreen\(\)\) return false;/, "Cancel: beforeKey false, nothing signed");
  // the Approve click only answers; the "signing" screen comes after the password
  assert.doesNotMatch(between(screen, '$("#ok").onclick = () => {', "resolve(true);"), /render\(/);
  // false from beforeKey: no key fetched, the trade is declined (rejected -> ctx.reject)
  assert.match(read("src/swap-kusdt.js"), /if \(\(await beforeKey\(\)\) !== true \|\| isClosed\(\)\) return false;\n\s+const hex = await secretKeyFor/);
  assert.match(screen, /if \(error\?\.code === TRESTLY_CODE\.rejected\) \{ ctx\.reject\(\); return; \}/);
});

check("K1: K's own Swap still asks no password (no beforeKey)", () => {
  assert.match(read("src/swap-kusdt.js"), /return runTrestlyTrade\(\{ method: "kusdt_swap", params, target, native: true, askApproval, isClosed \}\);/);
});

check("K1: the USDC permit asks the wallet password before it's signed; Cancel declines", () => {
  const screen = between(approve, "async function showEthPermitApproval", "// --- send Kaspa ---");
  const password = screen.indexOf("await confirmSpend(");
  const claim = screen.indexOf("await ctx.claim()");
  const sign = screen.indexOf("signDigest(");
  assert.ok(password > 0 && password < claim && claim < sign, "password, claim, then the signature");
  assert.match(screen, /\}\)\)\) \{ ctx\.reject\(\); return; \}/);
});

check("K3: Sign Message signs only for the address shown and connected", () => {
  const A = "kaspa:qaaa";
  assert.equal(signerMatches({ shown: A, derived: A, connected: A }), true);
  assert.equal(signerMatches({ shown: A, derived: A.toUpperCase(), connected: A }), true);
  assert.equal(signerMatches({ shown: A, derived: "kaspa:qbbb", connected: A }), false, "the chatting address changed");
  assert.equal(signerMatches({ shown: A, derived: A, connected: "kaspa:qbbb" }), false, "the connection moved");
  assert.equal(signerMatches({ shown: A, derived: A, connected: null }), false, "disconnected / another account");
  assert.equal(signerMatches({ shown: "", derived: "", connected: "" }), false);
  assert.match(SIGNER_CHANGED_MESSAGE, /Nothing was signed/);
  const screen = between(approve, "async function showSignApproval", "\n}\n");
  const guard = screen.indexOf("signerMatches(");
  assert.ok(guard > 0 && guard < screen.indexOf("wallet.signMessage("), "checked before signing");
  assert.match(screen, /wallet\.identityFor\(connection\.accountId\)/);
});

check("K4: after any site's rejection, a Connect from another origin waits too; other kinds keep their own", () => {
  const now = 1_000_000;
  assert.deepEqual([...UNASKED_KINDS], ["connect", "ethConnect"]);
  assert.equal(openCooldownLeft({ kind: "connect", originRejectedAt: null, anyRejectedAt: now - 1000, now }), REJECT_COOLDOWN_MS - 1000);
  assert.equal(openCooldownLeft({ kind: "ethConnect", originRejectedAt: null, anyRejectedAt: now - 1000, now }), REJECT_COOLDOWN_MS - 1000);
  assert.equal(openCooldownLeft({ kind: "connect", originRejectedAt: null, anyRejectedAt: now - REJECT_COOLDOWN_MS, now }), 0);
  assert.equal(openCooldownLeft({ kind: "sendKaspa", originRejectedAt: null, anyRejectedAt: now - 1000, now }), 0);
  assert.equal(openCooldownLeft({ kind: "sendKaspa", originRejectedAt: now - 1000, anyRejectedAt: null, now }), cooldownLeft(now - 1000, now));
  assert.match(background, /if \(openCooldownLeft\(\{ kind, originRejectedAt: lastRejected\.get\(origin\), anyRejectedAt: lastRejectedAnySite, now: Date\.now\(\) \}\) > 0\) \{/);
  assert.match(background, /lastRejected\.set\(origin, Date\.now\(\)\);\n\s+lastRejectedAnySite = Date\.now\(\);/);
});

check("K5: setPopup and openPopup take turns; the next request waits for this one's page", () => {
  const open = between(background, "function openInToolbarPopup", "\n}\n");
  assert.match(open, /popupChain = popupChain\.then\(async \(\) => \{/);
  assert.ok(open.indexOf("setPopup(") < open.indexOf("openPopup(") && open.indexOf("openPopup(") < open.indexOf("entry.popupLoaded = resolve"));
  assert.match(background, /function resetActionPopup\(\) \{\n\s+popupChain = popupChain\.then\(resetActionPopupNow\)/);
  assert.match(background, /entry\.port = port;\n\s+entry\.popupLoaded\?\.\(\);/);
  // nothing outside the chain sets the popup page
  assert.equal((background.match(/ext\.action\.setPopup\(/g) || []).length, 1);
  assert.equal((background.match(/ext\.action\?\.setPopup\?\.\(/g) || []).length, 1);
  assert.ok(background.indexOf("ext.action?.setPopup?.(") < background.indexOf("let popupChain"), "only inside resetActionPopupNow");
});

check("K6: Disconnect removes the site on mainnet and testnet", () => {
  assert.match(between(approve, "export async function removeConnection", "\n}\n"), /for \(const \[key\] of NETWORK_CONNECTIONS\)/);
  assert.match(approve, /const NETWORK_CONNECTIONS = \[\["kachat\.connections", "kaspa"\], \["kachat\.connections\.testnet", "kaspatest"\]\];/);
  assert.match(read("src/settings.js"), /await removeConnection\(button\.dataset\.origin\);/);
  const disconnect = between(background, 'case "disconnect": {', "return { result: true };");
  assert.match(disconnect, /for \(const key of Object\.keys\(CONNECTION_KEYS\)\)/);
  assert.match(background, /const CONNECTION_KEYS = \{ "kachat\.connections": "mainnet", "kachat\.connections\.testnet": "testnet" \};/);
});

check("K7: the clipboard is cleared at 30 s by a timer, the alarm kept as the fallback", () => {
  const clip = between(background, 'case "clear-clipboard-soon": {', "return false;\n    }");
  assert.match(clip, /ext\.alarms\.create\(CLIPBOARD_ALARM, \{ when: Date\.now\(\) \+ 30_000 \}\);/);
  assert.match(clip, /clearTimeout\(clipboardTimer\);\n\s+clipboardTimer = setTimeout\(\(\) => \{[\s\S]*?clearClipboard\(\);\n\s+\}, 30_000\);/);
  assert.match(background, /if \(alarm\.name === CLIPBOARD_ALARM\) clearClipboard\(\);/);
});

check("K8: the passphrase migration writes the vault only inside the vault lock, read again there", () => {
  const readPayload = between(vault, "async function readPayload", "\n}\n");
  assert.match(readPayload, /if \(locked \|\| !needsPassphraseMigration\(payload\)\) return migratePassphrases\(payload\);/);
  assert.match(readPayload, /return withVaultLock\(\(\) => readPayload\(\{ locked: true \}\)\);/);
  // every caller already inside the lock says so (Web Locks aren't reentrant: no deadlock)
  for (const fn of ["renameAccount", "addAccount", "setIdentityIndex", "switchAccount", "removeAccount", "changePassword"]) {
    const body = between(vault, `export async function ${fn}`, "\n}\n");
    assert.match(body, /withVaultLock\(/, fn);
    assert.doesNotMatch(body, /readPayload\(\)/, `${fn} reads with { locked: true }`);
    assert.doesNotMatch(body, /readAccounts\(\)/, `${fn} doesn't take the lock again`);
  }
  // writePayload still refuses a seal for a vault re-sealed since
  assert.match(vault, /if \(\(await readVault\(\)\)\?\.kdf\?\.salt !== vault\.kdf\.salt\) \{/);
});

check("K9: Delete Account removes the portfolio's txid notes on both networks", () => {
  const { local } = accountDataKeys({ accountId: "A1" });
  assert.ok(local.includes("kachat.portfolioTxidNotes.A1"));
  assert.ok(local.includes("kachat.portfolioTxidNotes.A1.testnet"));
  // the key portfolio-core.js writes (netKey adds ".testnet")
  assert.match(read("src/portfolio-core.js"), /const txidNotesKey = \(accountId\) => netKey\(`kachat\.portfolioTxidNotes\.\$\{accountId\}`\);/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
