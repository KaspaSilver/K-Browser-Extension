// Address cards in Manage Addresses (K iOS 824a30bb ManagedAddressCard, K-Desktop d1d0d07 /
// 0dc7311): each address on a card like the Total Balance card, with Copy, Send, Receive and Rename
// (not the Chatting Address) and Tap to View History; the ⋮ keeps Send to Chatting Address and Hide;
// Address Visibility and Discover at the top right; the floating + asks Regular or Quantum-Protected
// (Manage kUSDT went with Trestly, K iOS cf8b57dd);
// history pages show the full address and have no Send / Receive unless a notification opened
// them. Use Their Username fills in the bare name. Source checks only.
// Run: node tools/test-address-cards.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
function check(name, fn) {
  try { fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const manage = read("src/manage.js");

// the card itself, evaluated
const cardSource = manage.slice(manage.indexOf("export function quantumTagHtml"), manage.indexOf("// SF Symbols these screens use"));
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const SF = { ellipsisV: "<svg/>" };
// eslint-disable-next-line no-new-func
const { quantumTagHtml, managedAddressCardHtml } = new Function("esc", "SF", `${cardSource.replace(/export /g, "")}; return { quantumTagHtml, managedAddressCardHtml };`)(esc, SF);

check("the quantum tag: green until a quantum address spends, orange when it spent with funds on it, gray otherwise", () => {
  assert.match(quantumTagHtml({ quantum: true }), /class="quantum-tag safe">Quantum Protected</);
  assert.match(quantumTagHtml({ quantum: true, spent: true, funded: true }), /class="quantum-tag warn">Not Quantum Protected</);
  assert.match(quantumTagHtml({ quantum: true, spent: true }), /class="quantum-tag plain">Not Quantum Protected</);
  assert.match(quantumTagHtml(), /class="quantum-tag plain">Not Quantum Protected</, "a regular address, the Chatting Address too");
});

check("the card: name and ⋮, the tag on its own line (K iOS ad71d70b), the balance, its worth, Used / Unused / Checking, the buttons, Tap to View History", () => {
  const html = managedAddressCardHtml({
    attrs: 'data-open="3"', name: "Savings", tagHtml: quantumTagHtml(), menuAttr: 'data-menu="3"',
    amountHtml: "1.00000000 KAS", worth: "$0.05", used: false,
    buttons: [{ action: "copy", icon: "copy", title: "Copy" }, { action: "send", icon: "send", title: "Send", disabled: true }],
  });
  assert.match(html, /<div class="managed-card" data-open="3" role="button" tabindex="0">/);
  assert.match(html, /<span class="ac-name">Savings<\/span><button type="button" class="icon plain ac-menu"/);
  assert.match(html, /<div class="ac-tag-row"><span class="quantum-tag plain">Not Quantum Protected<\/span><\/div>\s*<div class="ac-amount">/);
  assert.match(html, /data-menu="3" aria-label="More for Savings"/);
  assert.match(html, /<div class="ac-amount">1\.00000000 KAS<\/div>/);
  assert.match(html, /<div class="ac-worth">\$0\.05<\/div>/);
  assert.match(html, /<span class="ac-usage unused">Unused<\/span>/);
  assert.match(html, /data-card-action="send" disabled>/);
  assert.match(html, /Tap to View History/);
  assert.doesNotMatch(html, /kaspa:/, "the address itself isn't on the card");
  assert.match(managedAddressCardHtml({ attrs: "", name: "x", amountHtml: "", used: null, buttons: [] }), /ac-usage checking">Checking/);
  assert.doesNotMatch(managedAddressCardHtml({ attrs: "", name: "x", amountHtml: "", buttons: [] }), /data-menu/, "no ⋮ without a menu");
});

check("Manage Addresses: Copy / Send / Receive / Rename on a spending card, no Rename on the Chatting Address; the ⋮ keeps Send to Chatting Address and Hide", () => {
  assert.match(manage, /\{ action: "copy", icon: "copy", title: "Copy" \},\n\s+\{ action: "send", icon: "send", title: "Send", disabled: !\(row\.balanceSompi > 0n\) \},\n\s+\{ action: "receive", icon: "receive", title: "Receive" \},\n\s+\{ action: "rename", icon: "rename", title: "Rename" \},/);
  const chatting = manage.slice(manage.indexOf("const chattingCard = state.chatting ? managedAddressCardHtml({"), manage.indexOf('}) : "";', manage.indexOf("const chattingCard")));
  assert.doesNotMatch(chatting, /rename/);
  // its ⋮ has only its Received switch (K iOS b2d6775c; tools/test-ios-bell-received.mjs)
  assert.match(chatting, /menuAttr: "data-chatting-menu",/);
  const menu = manage.slice(manage.indexOf("const rowActions = (row, anchor) => {"), manage.indexOf("/** A card's own buttons"));
  // in the panel beside the ⋮ (K iOS e36493c5)
  assert.match(menu, /showMenuPanel\(anchor, \{/);
  assert.match(menu, /label: "Send to Chatting Address"/);
  assert.match(menu, /label: "Hide Address"/);
  assert.doesNotMatch(menu, /Rename Address|Copy Address|Show QR Code/);
});

check("Manage Addresses: Discover and Address Visibility at the top right; the + asks Regular or Quantum-Protected", () => {
  assert.match(manage, /id="discover" aria-label="Discover Addresses"/);
  assert.match(manage, /id="visibility" aria-label="Address Visibility"/);
  assert.match(manage, /id="new-address" aria-label="New Address"/);
  // Receive hands out quantum-protected addresses since K iOS cf8b57dd; no kUSDT words left
  assert.match(manage, /label: "Regular Address", subtitle: "A standard Kaspa address\."/);
  assert.match(manage, /label: "Quantum-Protected Address", subtitle: "Like Receive gives you\. Keeps its key hidden until it spends\."/);
  assert.doesNotMatch(manage, /kUSDT included|kUSDT can.t|refuseHidingKusdtListed/);
  assert.doesNotMatch(manage, /title: "Address Actions",\n\s+cancel: false,\n\s+rows: state\.discovery/);
});

check("an address's page: the full address on its card; Send / Receive only when a notification opened it", () => {
  assert.match(read("src/ui.js"), /\$\{address \? `<div class="bal-card-address mono selectable">\$\{esc\(address\)\}<\/div>` : ""\}/);
  assert.match(manage, /function showSpendingAddress\(\{ row, onBack, showsSendReceive = false \}\)/);
  assert.match(manage, /if \(row\) showSpendingAddress\(\{ row, onBack, showsSendReceive: true \}\);/, "a notification's page keeps them");
  assert.match(manage, /showManageAddress\(\{ address: state\.chatting\.address, onBack: back, onChangeIdentity, showsSendReceive: false \}\);/);
  assert.match(manage, /const showsSendReceive = opts\.showsSendReceive !== false;/);
});

check("Use Their Username fills in the bare name", () => {
  const book = read("src/address-book.js");
  assert.match(book, /return String\(r\.domain \|\| ""\)\.trim\(\)\.replace\(\/\\\.kachat\$\/i, ""\) \|\| null;/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
