// K iOS 5.6.1's smaller wallet changes (f4e704f4, 0cfb9cd4, 03fbc59c, 38e3570e; K-Desktop 43b3973): the one-line network fee,
// "What is this?", Buy/Sell History's clock, Address Actions on Manage kUSDT, the links and the version. Kaspa another wallet
// left behind is in test-other-wallet.mjs, a landed try in test-slow-sends.mjs. Run: node tools/test-ios-5.6.1.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules, settle } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
stubModules(root, { "src/wallet.js": {} });
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const { createNetworkCongestion, createFeeSection } = await import("../src/network-busy.js");
const { feeControlsHtml } = await import("../src/send-pieces.js");

await check("busy needs a second look, unknown isn't busy, and a node is asked every 20 seconds at most", async () => {
  let answers = [true, false], asked = 0, clock = 100_000;
  const c = createNetworkCongestion({ secondLookMs: 0, now: () => clock, read: async () => { asked += 1; const a = answers.shift(); if (a === "down") throw new Error("offline"); return a; } });
  const both = await Promise.all([c.refresh(), c.refresh()]);
  assert.deepEqual([both, asked], [[false, false], 2], "a jump of one second isn't busy; one look for both askers");
  await c.refresh(); assert.equal(asked, 2);
  clock += 20_001; answers = [true, true];
  assert.equal(await c.refresh(), true); assert.equal(c.isBusy, true);
  clock += 20_001; answers = ["down", false];
  assert.equal(await c.refresh(), true, "no answer keeps what was known");
  assert.equal(await c.refresh(), false, "and is asked again at once");
});

await check("one line on a quiet network; Advanced, a speed or a busy network opens it for good", async () => {
  const quiet = { isBusy: false, refresh: async () => false };
  const section = () => createFeeSection({ onOpen: () => { opened += 1; }, isShown: () => shown, busy: quiet, againMs: 0 });
  let opened = 0, shown = false;
  const one = section();
  assert.equal(one.isShort({ tier: "normal" }), true);
  const button = {}; one.bind({ querySelector: (q) => (q === "#fee-advanced" ? button : null) });
  button.onclick(); assert.equal(opened, 1); assert.equal(one.isShort({ tier: "normal" }), false);
  const two = section(); assert.equal(two.isShort({ tier: "fast" }), false); assert.equal(two.isShort({ tier: "normal" }), false, "stays open");
  assert.equal(section().isShort({ custom: true }), false);
  // it turns busy while the line is up
  shown = true;
  const three = createFeeSection({ onOpen: () => { opened += 1; }, isShown: () => shown, busy: { isBusy: false, refresh: async () => true } });
  assert.equal(three.isShort(), true);
  three.bind({ querySelector: (q) => (q === "#fee-advanced" ? {} : null) });
  await settle(5);
  assert.equal(opened, 2); assert.equal(three.isShort(), false);
});

await check("the short card: UTXO Selection stays, the fee and Advanced, no speeds and no Edit", () => {
  const given = { tier: "normal", feeText: "0.0003 KAS", editPill: true };
  const short = feeControlsHtml({ ...given, short: true });
  assert.match(short, /UTXO Selection/); assert.match(short, /0\.0003 KAS/); assert.match(short, /id="fee-advanced">Advanced</);
  assert.doesNotMatch(short, /data-tier|fee-edit"/);
  assert.match(feeControlsHtml(given), /data-tier="normal"/);
  assert.match(feeControlsHtml({ ...given, short: true, estimating: true }), /spinner/);
  assert.doesNotMatch(read("src/raise-fee.js"), /short:/, "Raise the Fee keeps its speeds");
});

await check("What is this? on every Chatting Address QR page, and only there", async () => {
  const { WHAT_IS_THIS_HTML } = await import("../src/ui.js");
  assert.match(WHAT_IS_THIS_HTML, /data-what-chatting[\s\S]*What is this\?/);
  assert.match(read("src/ui.js"), /privacy === RECEIVE_NOTES\.chatting \? WHAT_IS_THIS_HTML : ""/);
  assert.match(read("src/receive-screen.js"), /page\.privacy === RECEIVE_NOTES\.chatting \? WHAT_IS_THIS_HTML : ""/);
  // the page went dark on 2026-12-03 and kept black text until now
  assert.doesNotMatch(read("src/styles.css"), /data-screen="qr"\][^{]*\{[^}]*color: #000/);
  const text = read("src/chatting-explainer.js");
  for (const part of ["What Is the Chatting Address?", "about 0.002 ${KAS_UNIT} for a text", "It covers hundreds of messages."]) assert.ok(text.includes(part), part);
});

await check("Wallet: the history clock only with a trade; Manage kUSDT's Address Actions", () => {
  assert.match(read("src/popup.js"), /const hasTrades = Boolean\(main\) && savedHistoryCount\(main\) > 0;/);
  const kusdt = read("src/kusdt-screens.js");
  for (const title of ["Regular Address", "Hide Empty Used Addresses", "Address Visibility"]) assert.ok(kusdt.includes(`title: "${title}"`), title);
  assert.match(kusdt, /can't be sent to or received on a quantum-protected address\./);
});

await check("Usernames Guide, the website and privacy links, the version", () => {
  const settings = read("src/settings.js");
  assert.match(settings, /<span>Usernames Guide<\/span>/);
  assert.match(settings, /href="https:\/\/www\.kdigitalfreedom\.app\/privacy\/"/);
  for (const file of ["src/settings.js", "README.md", "STORE_LISTING.md"]) assert.doesNotMatch(read(file), /home\.kachat\.app/, file);
  for (const file of ["public/manifest.json", "package.json", "package-lock.json"]) assert.equal(JSON.parse(read(file)).version, "5.6.1", file);
});

if (failures.length) { console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`); process.exit(1); }
console.log(`\n${passed} passed`);
process.exit(0);
