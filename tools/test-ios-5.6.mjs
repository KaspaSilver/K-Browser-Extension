// K iOS 5.6 (c0c4ee64, 1b1327c7, f17b8a63, 01fb2214, 47463893 and its audits; K-Desktop 7be647d, 46afccf,
// f960e87, 65c3ef9, f8c8dd7): Any Amount requests, Claim Testnet Kaspa in Transact (faucet-tn10.kaspa.stream),
// a balance click copies the Chatting Address, Usernames for sale cheapest first, Settings > Account >
// Extended Public Key, Hide Empty Used Addresses, a username brings back an address K hid, Max follows the
// recipient, the mempool's "already spent" in plain words, imported contact photos shrunk, recovery words
// copied numbered. Receive > Kaspa's second question is in test-ios-4ae506da.mjs.
// Run: node tools/test-ios-5.6.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage } from "./mini-dom.mjs";

const root = new URL("..", import.meta.url);
installPage();
const read = (path) => readFileSync(new URL(path, root), "utf8");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const pr = await import("../shared/engine/payment-request.js");

await check("Any Amount: a link with no amount is a request whose payer picks it; Request Payment offers it, Send keeps its keypad", () => {
  const any = pr.makePaymentRequest({ address: "kaspa:qpzpfwcsqsxhxwup26r55fd0ghqlhyugz8cp6y3wxuddc02vcxtjg75pspnwz", amountSompi: 0n });
  assert.equal(pr.isAnyAmountRequest(any), true);
  assert.equal(pr.paymentRequestAmountLabel(any, "KAS"), "Any Amount");
  assert.doesNotMatch(pr.paymentRequestLinkTail(any), /amount=/);
  const back = pr.parsePaymentRequestLink(pr.paymentRequestUniversalLink(any));
  assert.ok(back, "read back as a request");
  assert.equal(back.amountSompi, 0n);
  const fixed = pr.makePaymentRequest({ address: any.address, amountSompi: 150_000_000n });
  assert.equal(pr.paymentRequestAmountLabel(fixed, "KAS"), "1.5 KAS");
  const req = read("src/request-payment.js");
  assert.match(req, /title: "Exact Amount", on: !state\.anyAmount/);
  assert.match(req, /title: "Any Amount", on: state\.anyAmount/);
  assert.match(req, /Whoever pays picks the amount\./);
  assert.match(req, /const requestedSompi = \(\) => \(state\.anyAmount \? 0n : amountSompi\(\)\);/);
  const send = read("src/send.js");
  assert.match(send, /const fixedRequest = \(\) => \(state\.request && !isAnyAmountRequest\(state\.request\) \? state\.request : null\);/);
  assert.match(send, /if \(fixedRequest\(\)\) return;/, "Max allowed on an Any Amount request");
  assert.match(send, /if \(isAnyAmountRequest\(request\)\) \{ amountField\.reset\(\); state\.amountText = ""; \}/);
});

await check("Claim Testnet Kaspa is Transact's last row on testnet, off for a day after a claim; the faucet is kaspa.stream's", async () => {
  const faucet = await import("../src/faucet.js");
  assert.equal(faucet.FAUCET_URL, "https://faucet-tn10.kaspa.stream");
  const address = "kaspatest:qtest";
  const free = faucet.faucetMenuItem(address);
  assert.equal(free.title, "Claim Testnet Kaspa");
  assert.equal(free.disabled, false);
  assert.equal(free.hint, "");
  assert.equal(free.startsGroup, true);
  localStorage.setItem(`kachat_tn10_faucet_claimed_${address}`, JSON.stringify(Date.now()));
  const locked = faucet.faucetMenuItem(address);
  assert.equal(locked.disabled, true);
  assert.match(locked.hint, /^Claimed\. You can claim again in \d+h \d+m\.$/);
  const popup = read("src/popup.js");
  assert.match(popup, /\.\.\.\(IS_TESTNET && main \? \[\{ \.\.\.faucetMenuItem\(main\), action: claimFaucet \}\] : \[\]\),/);
  assert.match(popup, /if \(IS_TESTNET && noteFaucetBalance\(s\.addresses\.main, s\.balances\.main\)\) toast\("Testnet Kaspa received\."\);/);
  assert.doesNotMatch(popup, /faucetCardHtml/);
  assert.doesNotMatch(read("src/settings.js"), /kaspanet\.io/);
});

await check("a click on the balance copies the Chatting Address, on the Wallet and every tab's toolbar", async () => {
  const ui = await import("../src/ui.js");
  let copied = null;
  globalThis.navigator.clipboard = { writeText: async (text) => { copied = text; } };
  await ui.copyChattingAddress("kaspa:qpzpfwcsqsxhxwup26r55fd0ghqlhyugz8cp6y3wxuddc02vcxtjg75pspnwz");
  assert.equal(copied, "kaspa:qpzpfwcsqsxhxwup26r55fd0ghqlhyugz8cp6y3wxuddc02vcxtjg75pspnwz");
  assert.match(document.body.textContent, /Chatting Address copied kaspa:qpzp\.\.\.pnwz/);
  assert.match(read("src/popup.js"), /balanceButton\.onclick = \(\) => copyChattingAddress\(main\);/);
  const dock = read("src/dock.js");
  assert.match(dock, /id="tab-balance" aria-label="Copy your Chatting Address"/);
  assert.match(dock, /balance\.onclick = \(\) => copyChattingAddress\(status\.chatting\);/);
});

await check("names for sale: cheapest first, then by name; See All turns the order round", () => {
  const live = read("src/kachat-live.js");
  const src = live.slice(live.indexOf("export function sortListingsCheapestFirst"), live.indexOf("/** See All's order"));
  const sort = new Function(`${src.replace("export ", "")}; return sortListingsCheapestFirst;`)();
  const sorted = sort([{ name: "b", price: 5n }, { name: "c", price: 1n }, { name: "a", price: 5n }]);
  assert.deepEqual(sorted.map((n) => n.name), ["c", "a", "b"]);
  assert.match(live, /this\.listings = sortListingsCheapestFirst\(await reg\.listings\(\)\);/);
  assert.match(live, /Price: Low to High/);
  assert.match(live, /Price: High to Low/);
});

await check("Extended Public Key: each kpub checked against the account's own address; never shown as text", async () => {
  const kaspa = await import("../shared/kaspa/kaspa.js");
  await kaspa.default({ module_or_path: readFileSync(new URL("../shared/kaspa/kaspa_bg.wasm", import.meta.url)) });
  const { deriveAccountKpubs, importMnemonicWithFamily } = await import("../shared/engine/wallet.js");
  const phrase = new kaspa.Mnemonic(new kaspa.Mnemonic("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about").phrase).phrase;
  const main = await importMnemonicWithFamily(kaspa, phrase, "", { family: "kaspaStandard", index: 0 });
  const kpubs = deriveAccountKpubs(kaspa, phrase, "", { chattingAddress: main.address, networkId: "mainnet" });
  assert.match(kpubs.chatting, /^kpub/);
  assert.match(kpubs.addresses, /^kpub/);
  assert.notEqual(kpubs.chatting, kpubs.addresses);
  // another address than the account's: no chatting kpub
  assert.equal(deriveAccountKpubs(kaspa, phrase, "", { chattingAddress: "kaspa:qother", networkId: "mainnet" }).chatting, null);
  const src = read("src/account-kpub.js");
  assert.match(src, /title: "Chatting Address", blurb: "The account other wallets open with your words\. It holds your Chatting Address\.", path: "m\/44'\/111111'\/0'"/);
  assert.match(src, /Quantum-protected addresses aren't in it: a kpub would show the keys they hide\./);
  assert.match(src, /errorCorrectionLevel: "L"/);
  assert.doesNotMatch(src, /\$\{esc\(kpubs\[page\]\)\}/, "no kpub as text");
  assert.match(read("src/settings.js"), /rowHtml\("account-kpub", ICONS\.eye, "Extended Public Key"\)/);
});

await check("Manage Addresses: Hide Empty Used Addresses; an address K hid comes back once it holds a username", () => {
  const manage = read("src/manage.js");
  assert.match(manage, /title: "Hide Empty Used Addresses", hint: "Takes every used address with nothing on it off this list\."/);
  for (const words of ["Couldn't reach the network. Try again in a moment.", "Still checking which addresses are used. Try again in a moment.", "No empty used addresses to hide.", "Some are still being checked."]) {
    assert.ok(manage.includes(words), words);
  }
  assert.match(manage, /back = await wallet\.releaseAutoHiddenNamed\(list\.accountId, named\);/);
  const wallet = read("src/wallet.js");
  assert.match(wallet, /export async function hideSpendingIndices\(accountId, indices\)/);
  assert.match(wallet, /filter\(\(i\) => Number\.isInteger\(i\) && i !== state\.activeIndex\)/, "never the primary");
  assert.match(wallet, /const released = state\.autoHidden\.filter\(\(i\) => named\.has\(i\)\);/, "only those K hid");
});

await check("the audits: Max follows the recipient; the mempool's already-spent in plain words; imported photos shrunk; words copied numbered", () => {
  const send = read("src/send.js");
  assert.match(send, /if \(state\.maxMode && !opts\.compound && found\.recipient\?\.address && found\.recipient\.address !== before\) fillMax\(\)/);
  assert.match(send, /An earlier payment from this address is still waiting for the network, so it can't pay again yet\./);
  const book = read("src/address-book.js");
  assert.match(book, /incomingPhotos\.set\(incoming, await importedPhoto\(incoming\.photo\)\);[\s\S]*const photo = incomingPhotos\.get\(incoming\) \|\| null;/, "shrunk before the merge");
  assert.match(book, /return await preparedPhoto\(new Blob\(\[bytes\], \{ type: "image\/jpeg" \}\)\);/);
  assert.match(read("src/settings.js"), /copySecret\(words\.map\(\(word, i\) => `\$\{i \+ 1\}\. \$\{word\}`\)\.join\("\\n"\)/);
});

await check("a raised ChangeNOW deposit is followed by its order; the amount it was made for is kept", () => {
  assert.match(read("src/slow-send-watch.js"), /follow: \(item, old, next\) => updateSwapHistory\(item\.owner,[\s\S]*swap\.kasSendTxId = next;/);
  assert.match(read("src/swaps.js"), /keepsAmount: true,/);
  assert.match(read("src/send.js"), /keepsAmount: swapDeposit \|\| opts\.keepsAmount === true \}\)/);
});

await check("the Wallet fits one screen; Settings ends with the version; testnet's node choice; requests name a Fresh Address", () => {
  const popup = read("src/popup.js");
  assert.match(popup, /body\.classList\.toggle\("no-price-line", body\.scrollHeight > body\.clientHeight \+ 1\);/);
  assert.match(read("src/settings.js"), /class="settings-version"/);
  assert.match(read("src/settings.js"), /DEFAULT_TRUSTED_NODE \? \[\[DEFAULT_TRUSTED_NODE, "Default \(Recommended\)"\], \["", "Automatic Scan"\]\]/);
  assert.match(read("src/request-payment.js"), /name: state\.destination === "fresh" \? "Fresh Address"/);
});

await check("version 5.6.1, as K iOS", () => {
  assert.equal(JSON.parse(read("public/manifest.json")).version, "5.6.1");
  assert.equal(JSON.parse(read("package.json")).version, "5.6.1");
});

console.log(`\n${passed} passed`);
if (failures.length) {
  console.error(`${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
