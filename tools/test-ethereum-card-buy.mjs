// K's Ethereum address for Trestly's card buy (K iOS bc0e6ba9 EthereumAccount / EIP712 /
// PermitRequest / CardBuyEthereumProvider; owner 2026-11-30: port it): the key from the account's
// words at m/44'/60'/0'/0/0, EIP-55, EIP-712, the one permit K signs, and how trestly.io reaches it.
// Run: node tools/test-ethereum-card-buy.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import {
  ethereumPrivateKey, addressOfKey, checksumAddress, typedDataDigest, signDigest, parsePermit, permitCapUnits, usdcText,
  toHex, fromHex, USDC_CONTRACT, PERMIT_TEXT, isEthAddress,
} from "../src/ethereum.js";
import { claimDecision } from "../src/site-rules.js";

const root = new URL("..", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}

const WORDS = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const OWNER = "0x9858EfFD232B4033E47d90003D41EC34EcaEda94";
const SPENDER = "0x1111111111111111111111111111111111111111";
const NOW = 1_800_000_000_000;
const permitTyped = (patch = {}) => ({
  types: {
    EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
    Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }],
  },
  primaryType: "Permit",
  domain: { name: "USD Coin", version: "2", chainId: 1, verifyingContract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
  message: { owner: OWNER, spender: SPENDER, value: "52280000", nonce: "0", deadline: String(NOW / 1000 + 3600) },
  ...patch,
});

await check("the account's words give MetaMask's address (BIP-39 test words, m/44'/60'/0'/0/0), with a passphrase another", () => {
  const key = ethereumPrivateKey(WORDS);
  assert.equal(addressOfKey(key), OWNER);
  const other = ethereumPrivateKey(WORDS, "TREZOR");
  assert.notEqual(addressOfKey(other), OWNER);
  assert.equal(addressOfKey(ethereumPrivateKey(`  ${WORDS.replace(/ /g, "   ")} `)), OWNER, "spacing doesn't matter");
});

await check("derivation zeroes what it used: the master HMAC output, the chain codes, the words' bytes", () => {
  const src = read("src/ethereum.js");
  const derive = src.slice(src.indexOf("export function derivePrivateKey"), src.indexOf("/** The Ethereum key of an account's words"));
  assert.match(derive, /let chain = I\.slice\(32\);\n\s+I\.fill\(0\);/);
  assert.match(derive, /data\.fill\(0\);\n\s+chain\.fill\(0\);/);
  assert.match(derive, /\} finally \{\n\s+chain\.fill\(0\);/);
  assert.match(src, /try \{ return pbkdf2\(sha512, phrase, salt, \{ c: 2048, dkLen: 64 \}\); \} finally \{ phrase\.fill\(0\); salt\.fill\(0\); \}/);
  assert.match(src, /try \{ return derivePrivateKey\(seed\); \} finally \{ seed\.fill\(0\); \}/);
});

await check("EIP-55 and EIP-712's own example (Mail) hash as the spec says", () => {
  assert.equal(checksumAddress(fromHex("5aaeb6053f3e94c9b9a09f33669435e7ef1beaed")), "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
  const mail = {
    types: {
      EIP712Domain: [{ name: "name", type: "string" }, { name: "version", type: "string" }, { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" }],
      Person: [{ name: "name", type: "string" }, { name: "wallet", type: "address" }],
      Mail: [{ name: "from", type: "Person" }, { name: "to", type: "Person" }, { name: "contents", type: "string" }],
    },
    primaryType: "Mail",
    domain: { name: "Ether Mail", version: "1", chainId: 1, verifyingContract: "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC" },
    message: { from: { name: "Cow", wallet: "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826" }, to: { name: "Bob", wallet: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB" }, contents: "Hello, Bob!" },
  };
  assert.equal(toHex(typedDataDigest(mail)), "be609aee343fb3c4b28e1df9e632fca64fcfaede20f02e86244efddf30957bd2");
});

await check("a signature is r ‖ s ‖ v (27/28), low-s, and recovers to K's address", () => {
  const key = ethereumPrivateKey(WORDS);
  const digest = typedDataDigest(permitTyped());
  const sig = fromHex(signDigest(digest, key));
  assert.equal(sig.length, 65);
  assert.ok(sig[64] === 27 || sig[64] === 28);
  const s = BigInt(`0x${toHex(sig.slice(32, 64))}`);
  assert.ok(s <= secp256k1.Point.Fn.ORDER / 2n, "low s");
  const recovered = new Uint8Array(65);
  recovered[0] = sig[64] - 27;
  recovered.set(sig.slice(0, 64), 1);
  const point = secp256k1.recoverPublicKey(recovered, digest, { prehash: false });
  const uncompressed = secp256k1.Point.fromBytes(point).toBytes(false);
  assert.equal(checksumAddress(keccak_256(uncompressed.slice(1)).slice(12)), OWNER);
});

await check("the permit: exactly a USDC permit on Ethereum from K's address, within a day, up to 1,000,000 USDC", () => {
  const ok = parsePermit([OWNER, permitTyped()], OWNER, NOW);
  assert.equal(ok.valueUnits, 52_280_000n);
  assert.equal(ok.spender, SPENDER);
  assert.equal(usdcText(ok.valueUnits), "52.28 USDC");
  assert.equal(parsePermit([OWNER.toLowerCase(), JSON.stringify(permitTyped())], OWNER, NOW).valueUnits, 52_280_000n, "typed data as text");
  const refused = (params, words) => assert.throws(() => parsePermit(params, OWNER, NOW), (e) => e.message === words);
  refused([OWNER], PERMIT_TEXT.expectedParams);
  refused([SPENDER, permitTyped()], PERMIT_TEXT.notOwn);
  refused([OWNER, "{not json"], PERMIT_TEXT.notJson);
  refused([OWNER, permitTyped({ primaryType: "Mail" })], PERMIT_TEXT.onlyPermit);
  refused([OWNER, permitTyped({ types: { ...permitTyped().types, Extra: [] } })], PERMIT_TEXT.onlyPermit);
  refused([OWNER, permitTyped({ types: { ...permitTyped().types, Permit: permitTyped().types.Permit.slice(0, 4) } })], PERMIT_TEXT.notStandard);
  refused([OWNER, permitTyped({ domain: { ...permitTyped().domain, chainId: 56 } })], PERMIT_TEXT.notUsdc);
  refused([OWNER, permitTyped({ domain: { ...permitTyped().domain, verifyingContract: SPENDER } })], PERMIT_TEXT.notUsdc);
  refused([OWNER, permitTyped({ message: { ...permitTyped().message, owner: SPENDER } })], PERMIT_TEXT.malformed);
  refused([OWNER, permitTyped({ message: { ...permitTyped().message, value: "0" } })], PERMIT_TEXT.malformed);
  refused([OWNER, permitTyped({ message: { ...permitTyped().message, value: "1000000000001" } })], PERMIT_TEXT.malformed);
  refused([OWNER, permitTyped({ message: { ...permitTyped().message, spender: "0x12" } })], PERMIT_TEXT.malformed);
  refused([OWNER, permitTyped({ message: { ...permitTyped().message, deadline: String(NOW / 1000 - 1) } })], PERMIT_TEXT.withinDay);
  refused([OWNER, permitTyped({ message: { ...permitTyped().message, deadline: String(NOW / 1000 + 86_401) } })], PERMIT_TEXT.withinDay);
  assert.equal(USDC_CONTRACT, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48");
});

await check("never more than the order: its dollars plus 1% and a dollar; nonsense isn't a cap", () => {
  assert.equal(permitCapUnits(50), 51_500_000n);
  assert.equal(permitCapUnits("50.00"), 51_500_000n);
  for (const bad of [0, -1, Infinity, NaN, "x", 2_000_000, null]) assert.equal(permitCapUnits(bad), null, String(bad));
});

/** public/inpage.js in a fake page at `origin`. */
function runInpage(origin) {
  const posted = [];
  const events = [];
  const handlers = {};
  const win = {
    location: { origin, href: `${origin}/buy?session=abcdef123` },
    postMessage: (message) => posted.push(message),
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); },
    dispatchEvent: (event) => { events.push(event); for (const fn of handlers[event.type] || []) fn(event); return true; },
  };
  class Ev { constructor(type) { this.type = type; } }
  class CustomEv extends Ev { constructor(type, init) { super(type); this.detail = init?.detail; } }
  const history = { pushState() {}, replaceState() {} };
  class Storage { setItem() {} }
  vm.runInContext(read("public/inpage.js"), vm.createContext({ window: win, Event: Ev, CustomEvent: CustomEv, Error, Promise, JSON, Object, Map, Set, Date, String, Boolean, URL, console, history, Storage, globalThis: {} }));
  return { win, posted, events, handlers, history, Storage };
}

await check("on trestly.io: K announced by EIP-6963 (never window.ethereum), its requests and the order's session go to the content script", () => {
  const page = runInpage("https://trestly.io");
  const announced = page.events.filter((e) => e.type === "eip6963:announceProvider");
  assert.equal(announced.length, 1);
  assert.equal(announced[0].detail.info.name, "K");
  assert.equal(announced[0].detail.info.rdns, "com.kachat.wallet");
  assert.equal(page.win.ethereum, undefined);
  page.win.dispatchEvent({ type: "eip6963:requestProvider" });
  assert.equal(page.events.filter((e) => e.type === "eip6963:announceProvider").length, 2);
  // the session in the address, reported as paid
  assert.equal(JSON.stringify(page.posted.find((m) => m.method === "k_session")?.params), JSON.stringify({ session: "abcdef123", paid: true }));
  announced[0].detail.provider.request({ method: "eth_requestAccounts" });
  const asked = page.posted.find((m) => m.method === "eth_requestAccounts");
  assert.equal(asked.eth, true);
  // the page saving its order reports its session too
  new page.Storage().setItem("kusdt.web.buy.last", JSON.stringify({ session: "order_42xyz" }));
  assert.ok(page.posted.some((m) => m.method === "k_session" && m.params.session === "order_42xyz" && m.params.paid === false));
});

await check("not on testnet.trestly.io or anywhere else", () => {
  for (const origin of ["https://testnet.trestly.io", "https://example.com"]) {
    const page = runInpage(origin);
    assert.ok(!page.events.some((e) => e.type === "eip6963:announceProvider"), origin);
  }
});

await check("the worker: trestly.io on mainnet only; accounts through K's Connect; the chain; the permit checked, capped, then K's popup; the rest 4200", () => {
  const bg = read("src/background.js");
  const handler = bg.slice(bg.indexOf("async function handleTrestlyEthRequest"), bg.indexOf("// The offscreen page (offscreen.html)"));
  assert.match(handler, /if \(origin !== ETH_ORIGIN\) return trestlyError/);
  assert.match(bg, /const ETH_ORIGIN = "https:\/\/trestly\.io";/);
  assert.match(handler, /if \(await onTestnet\(\)\) return trestlyError/);
  assert.match(handler, /case "eth_requestAccounts":\n\s+if \(ethAddress\) return \{ result: \[ethAddress\] \};\n\s+return openApproval\(origin, "ethConnect", \[\], windowId\);/);
  assert.match(handler, /case "eth_chainId":\n\s+return \{ result: `0x\$\{ETH_CHAIN_ID\.toString\(16\)\}` \};/);
  assert.match(handler, /if \(smallUint\(asked\) !== BigInt\(ETH_CHAIN_ID\)\) return trestlyError\(ETH_CODE\.unknownChain/);
  assert.match(handler, /try \{ permit = parsePermit\(params, ethAddress\); \}/);
  assert.match(handler, /if \(cap != null && permit\.valueUnits > cap\) return trestlyError\(ETH_CODE\.invalid, PERMIT_TEXT\.moreThanOrder\);/);
  assert.match(handler, /const signed = await openApproval\(origin, "ethPermit", \[ethAddress, params\[1\]\], windowId\);/);
  assert.match(handler, /default:\n\s+return trestlyError\(ETH_CODE\.unsupported, "K signs only the bridge's USDC permit here\."\);/);
  assert.doesNotMatch(handler, /eth_sendTransaction|personal_sign|eth_sign"/);
  // an order whose kUSDT Trestly says goes elsewhere is refused; the cap comes from its amount
  assert.match(bg, /const mismatch = Boolean\(answer\.kaspaAddress\) && String\(answer\.kaspaAddress\)\.toLowerCase\(\) !== String\(kaspaAddress\)\.toLowerCase\(\);/);
  assert.match(handler, /if \(order\?\.mismatch\) return trestlyError\(ETH_CODE\.invalid, PERMIT_TEXT\.otherAddress\);/);
  assert.match(handler, /const cap = permitCapUnits\(order\?\.dollars \?\? null\);/);
  // the page's reports are written one at a time; a paid order isn't replaced by an unpaid one
  assert.match(bg, /cardSessionsChain = cardSessionsChain\.then\(async \(\) => \{/);
  // ...but the permit is capped by the order the page reported last (K iOS bf7867f7, audit 2026-12-07 M12)
  assert.match(bg, /\} else if \(current\?\.paid && !paid\) \{\n(\s+\/\/.*\n)?\s+if \(current\.page === session\) return;\n\s+all\[tabId\] = \{ \.\.\.current, page: session \};/);
  assert.match(bg, /const session = sessions\[tabId\]\?\.page;/);
  assert.match(handler, /if \(signed\?\.result != null\) await forgetCardPage\(tabId\);/);
});

await check("the content script reads the order same-origin, on trestly.io only", () => {
  const content = read("public/content.js");
  assert.match(content, /message\?\.type === "trestly-order" && origin === "https:\/\/trestly\.io"/);
  assert.match(content, /fetch\(`\/buy-api\/order\?session=\$\{encodeURIComponent\(message\.session\)\}`, \{ credentials: "omit", cache: "no-store" \}\)/);
  assert.match(content, /reply = api\.runtime\.sendMessage\(\{ type: "trestly-eth-request", method: data\.method\.slice\(0, 64\), params \}\);/);
});

await check("K's popup: Connect says what it's for and saves the address; the permit is signed only on Approve, after the claim, with the connected account's own key", () => {
  const approve = read("src/approve.js");
  assert.match(approve, /if \(request\.kind === "ethConnect"\) return showConnect\(request, ctx\);/);
  assert.match(approve, /if \(ethereum\) ethAddress = await ethereumAddressOf\(chosen\);/);
  assert.match(approve, /try \{ return addressOfKey\(key\); \} finally \{ key\.fill\(0\); \}/);
  const screen = approve.slice(approve.indexOf("async function showEthPermitApproval"), approve.indexOf("// --- send Kaspa ---"));
  assert.match(screen, /<h2 class="center-text">Approve the Bridge<\/h2>/);
  assert.match(screen, /if \(!\(await ctx\.claim\(\)\)\) return;\n\s+let key = null;/);
  assert.match(screen, /const fresh = parsePermit\(\[ethAddress, typed\], ethAddress\);/, "checked again at Approve");
  assert.match(screen, /if \(addressOfKey\(key\)\.toLowerCase\(\) !== String\(ethAddress\)\.toLowerCase\(\)\) throw/);
  assert.match(screen, /ctx\.respond\(signDigest\(fresh\.digest, key\)\);/);
  assert.match(screen, /\} finally \{\n\s+key\?\.fill\(0\);/);
  assert.match(screen, /<button id="ok" \$\{armed && !busy \? "" : "disabled"\}>/, "armed late");
  // connecting the Ethereum address needs no connection yet; signing does
  assert.deepEqual(claimDecision({ entry: { kind: "ethConnect" }, unlocked: true, loggedOut: false, connected: false }), { ok: true });
  assert.equal(claimDecision({ entry: { kind: "ethPermit" }, unlocked: true, loggedOut: false, connected: false }).reason, "disconnected");
  assert.equal(isEthAddress(OWNER), true);
});

if (failures.length) {
  console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`);
  process.exit(1);
}
console.log(`\n${passed} passed`);
