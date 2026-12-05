// K iOS 4b37172c (owner, 2026-12-05): no menu, choice or confirmation is a half sheet. One that grows
// from a button is the panel beside it (openActionPanel); one with nothing to grow from - a
// confirmation, a transaction row - is the panel in the middle (askInPanel, iOS panelQuestion), Cancel
// last. The wallet's part: a transaction's actions (Manage Addresses, Cold Storage), Portfolio's gear
// and Move to Portfolio, Buy/Sell History's Delete, Log Out, the sign-in screen's account pencil,
// Manage Name, the bell's Clear All and Delete, a contact's Delete, and kUSDT's address menus. Kept as
// sheets, as iOS keeps them: Delete Account's warning, the Buy flow's sheet, Send's "What are you
// sending?" and the Discover sheets' progress (content, not a choice).
// Run: node tools/test-ios-4b37172c-panels.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { installPage, stubModules, settle, makeEvent } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const page = installPage();
stubModules(root, {});
const { askInPanel, openActionPanel, cancelChoice } = await import("../src/action-panel.js");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
  for (const el of page.document.querySelectorAll(".action-layer")) el.remove();
  await settle();
}
const layer = () => page.document.querySelector(".action-layer");
const rows = () => [...page.document.querySelectorAll(".action-row")];
const clean = (el) => el.textContent.replace(/\s+/g, " ").trim();
const ICON = "<svg></svg>";

await check("askInPanel: the question in the middle, its title and note over the choices, Cancel last under a line", async () => {
  const ran = [];
  askInPanel({ title: "Delete this swap?", note: "Only your local history.\nNot the exchange.", choices: [{ title: "Delete", icon: ICON, tint: "danger", action: () => ran.push(layer()) }] });
  assert.ok(layer().className.includes("at-middle"));
  assert.equal(layer().firstElementChild.getAttribute("role"), "dialog");
  assert.equal(clean(page.document.querySelector(".action-panel-title")), "Delete this swap?");
  assert.equal(page.document.querySelector(".action-panel-note").textContent, "Only your local history.\nNot the exchange.");
  assert.deepEqual(rows().map(clean), ["Delete", "Cancel"]);
  assert.ok(rows()[0].className.includes("tint-danger"));
  assert.ok(rows()[1].className.includes("starts-group"), "a line over Cancel");
  rows()[0].click();
  await settle();
  assert.deepEqual(ran, [null], "the choice runs once the panel has gone");
  assert.equal(layer(), null);
});

await check("askInPanel: Cancel, a click outside and Escape answer nothing", async () => {
  let ran = 0;
  const ask = () => askInPanel({ title: "Log Out", choices: [{ title: "Log Out", icon: ICON, action: () => { ran += 1; } }] });
  ask();
  rows().at(-1).click();
  await settle();
  assert.equal(layer(), null);
  ask();
  layer().onclick({ target: layer() });
  assert.equal(layer(), null, "outside the panel");
  ask();
  const escape = Object.assign(makeEvent("keydown"), { key: "Escape" });
  for (const l of (page.document.listeners || []).filter((x) => x.type === "keydown")) l.fn(escape);
  await settle();
  assert.equal(layer(), null, "Escape");
  assert.equal(ran, 0);
  assert.equal(cancelChoice().title, "Cancel");
});

await check("askInPanel: a choice that can't be used says why and does nothing; cancel: false leaves the choices alone", async () => {
  let ran = 0;
  askInPanel({ title: "Move to Portfolio", choices: [{ title: "Savings", hint: "Already has this transaction.", icon: ICON, disabled: true, action: () => { ran += 1; } }, { title: "Trading", icon: ICON, action: () => { ran += 10; } }] });
  assert.deepEqual(rows().map(clean), ["SavingsAlready has this transaction.", "Trading", "Cancel"]);
  assert.equal(rows()[0].disabled, true);
  rows()[0].click();
  assert.ok(layer(), "still open");
  assert.equal(ran, 0);
  layer().remove();
  await settle();
  askInPanel({ title: "Move to Portfolio", note: "Create another portfolio first.", cancel: false, choices: [{ title: "OK", icon: ICON }] });
  assert.deepEqual(rows().map(clean), ["OK"]);
});

await check("openActionPanel: a question over the choices (Manage Name's renewal note); onClose before the choice runs", async () => {
  const button = page.document.createElement("button");
  page.document.body.appendChild(button);
  const order = [];
  const handle = openActionPanel(button, {
    label: "Manage Name", below: "auto", question: { title: "alice.kachat", note: "Renewal opens on Jan 1, 2027" },
    onClose: () => order.push("closed"),
    items: () => [{ title: "Transfer", icon: ICON, action: () => order.push("picked") }],
  });
  assert.equal(handle.isOpen(), true);
  assert.ok(!layer().className.includes("at-middle"), "beside its button");
  assert.equal(clean(page.document.querySelector(".action-panel-head")), "alice.kachatRenewal opens on Jan 1, 2027");
  assert.deepEqual(rows().map(clean), ["Transfer"], "no Cancel beside a button");
  rows()[0].click();
  await settle();
  assert.deepEqual(order, ["closed", "picked"]);
  assert.equal(handle.isOpen(), false);
});

await check("a transaction's actions (Manage Addresses, Cold Storage): the middle panel, its summary and ID as the note", () => {
  const manage = read("src/manage.js");
  assert.match(manage, /export function transactionPanelNote\(tx\) \{/);
  assert.match(manage, /return summary \? `\$\{summary\}\\n\$\{tx\.txid\}` : String\(tx\.txid\);/);
  for (const file of ["src/manage.js", "src/cold.js"]) {
    const source = read(file);
    assert.match(source, /askInPanel\(\{\n\s+title: "Transaction",\n\s+note: transactionPanelNote\(tx\),/, file);
    assert.match(source, /title: "Open in Explorer",?\s+hint: "Opens this transaction on the block explorer\."/, file);
  }
});

await check("Portfolio: the gear's Rename, Reorder and Delete beside it, Delete asking; Move to Portfolio in the middle", () => {
  const portfolio = read("src/portfolio.js");
  assert.match(portfolio, /showPortfolioActions\(gear\.dataset\.gear, gear\)/);
  assert.match(portfolio, /const opened = openActionPanel\(gear, \{\n\s+label: portfolio\.name, below: "auto",\n\s+onClose: \(\) => lift\(false\),/);
  assert.match(portfolio, /\{ title: `Delete '\$\{portfolio\.name\}'`, icon: SF\.trash\(18\), tint: "danger", action: \(\) => askInPanel\(\{\n\s+title: `Delete '\$\{portfolio\.name\}'\?`,/);
  assert.match(portfolio, /function showPortfolioEditor\(portfolioId, page\) \{/);
  assert.match(portfolio, /if \(page === "reorder"\) toReorder\(\); else toRename\(\);/);
  assert.doesNotMatch(portfolio, /pf-confirm-delete|id="pf-delete"/);
  const move = portfolio.slice(portfolio.indexOf("function showMoveSheet(id) {"), portfolio.indexOf("// Transaction editor"));
  assert.match(move, /title: "Move to Portfolio",\n\s+note: "Create another portfolio first, then you can move transactions into it\.",\n\s+cancel: false,/);
  assert.match(move, /hint: holding\.has\(p\.id\) \? "Already has this transaction\." : "Move this transaction here\.",/);
  assert.doesNotMatch(move, /showSheet/);
});

await check("Buy/Sell History's Delete, Log Out, the bell, a contact's Delete: asked in the middle", () => {
  assert.match(read("src/swaps.js"), /askInPanel\(\{\n\s+title: deleteSwapsTitle\(ids\.size\), note: DELETE_SWAPS_MESSAGE,/);
  assert.match(read("src/popup.js"), /function confirmLogOut\(\) \{\n\s+askInPanel\(\{\n\s+title: "Log Out",\n\s+note: "Signs out of this account\. Wallet data stays in this browser\.",/);
  const bell = read("src/bell.js");
  assert.match(bell, /askInPanel\(\{\n\s+title: "Clear All Notifications\?",/);
  assert.match(bell, /askInPanel\(\{\n\s+title: entry\.title,\n\s+choices: \[\{ title: "Delete",/);
  assert.match(read("src/address-book.js"), /\$\("#ab-delete"\)\.onclick = \(\) => askInPanel\(\{\n\s+title: `Delete \$\{entryName\(entry\)\} from your contacts\?`,/);
});

await check("the sign-in screen's pencil, kUSDT's ⋮ and Address Actions, Manage Name: the panel beside the button", () => {
  assert.match(read("src/onboarding.js"), /button\.onclick = \(\) => openActionPanel\(button, \{\n\s+label: account\.name, align: "end", below: "auto",/);
  const kusdt = read("src/kusdt-screens.js");
  assert.match(kusdt, /rowMenu\(card\.dataset\.open, event\.target\.closest\("\[data-menu\]"\)\)/);
  assert.match(kusdt, /\$\("#kusdt-page-options"\)\.onclick = \(event\) => openActionPanel\(event\.currentTarget, \{\n\s+label: "Address Actions", align: "end", below: true,/);
  const live = read("src/kachat-live.js");
  assert.match(live, /openActionPanel\(\$\("#kl-manage"\), \{\n\s+label: "Manage Name", below: "auto",\n\s+question: note \? \{ title: info\.display, note \} : null,/);
  assert.match(live, /items: \(\) => tiles\.filter\(\(t\) => !t\.disabled\)\.map/, "a panel has no greyed-out row");
  assert.doesNotMatch(read("src/kachat-ui.js"), /showTileSheet/);
  assert.doesNotMatch(read("src/styles.css"), /\.tile-sheet/);
});

await check("half sheets are left only for content: Delete Account's warning, Buy, What are you sending?, Discover's progress, an offer", () => {
  const left = {};
  for (const file of readdirSync(new URL("src/", root)).filter((f) => f.endsWith(".js") && f !== "ui.js")) {
    const count = (read(`src/${file}`).match(/showSheet\(/g) || []).length;
    if (count) left[file] = count;
  }
  assert.deepEqual(left, { "delete-account.js": 1, "manage.js": 1, "kusdt-screens.js": 2, "popup.js": 1, "kachat-live.js": 1, "buy-kaspa.js": 1 });
  assert.match(read("src/manage.js"), /actionsSheet = showSheet\(\{ title: "Discover Addresses"/);
  assert.match(read("src/kusdt-screens.js"), /actions = showSheet\(\{ title: `Discover \$\{SYMBOL\} Addresses`/);
  assert.match(read("src/kusdt-screens.js"), /headerHtml: '<div class="kusdt-sheet-question">What are you sending\?<\/div>'/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
