// Kaspa another wallet left on the same words (K iOS 79dc29e8, 38e3570e; K-Desktop 43b3973): the six chains' addresses, the
// search, the signed moves, the words, and one whole move through the real src/wallet.js, engine and SDK against a pretend
// node (fake-node.mjs). A public test phrase, made-up coins. Run: node tools/test-other-wallet.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installPage, stubModules } from "./mini-dom.mjs";
import { createFakeNode } from "./fake-node.mjs";

const root = new URL("..", import.meta.url);
installPage();
// only the extension's storage is wanted here: with a `window`, the SDK's generator takes this for a browser and stops
delete globalThis.window; delete globalThis.document;
const kaspa = await import("../shared/kaspa/kaspa.js");
await kaspa.default({ module_or_path: readFileSync(new URL("../shared/kaspa/kaspa_bg.wasm", import.meta.url)) });
const node = createFakeNode(kaspa);
const mnemonic = [...Array(23).fill("abandon"), "art"].join(" ");
const account = { id: "acc", name: "A", mnemonic, passphrase: "", family: "kaspaStandard", identityIndex: 0 };
stubModules(root, {
  "src/vault.js": { activeAccountSecrets: async () => account, accountSecretsById: async () => account, readAccounts: async () => ({ activeAccountId: "acc", accounts: [account] }), hasVault: async () => true },
  "shared/engine/rpc.js": { keepRest: true, createRpc: async () => node, disconnectRpc: async () => {}, knownPublicNodes: () => [] },
  "shared/engine/wasm-loader.js": { loadKaspaModule: async () => kaspa },
});
// the REST API: it answers for every address, and knows a use of none (a node says what they hold)
let asked = 0;
globalThis.fetch = async (url, options) => {
  if (String(url).endsWith("/addresses/active")) { const { addresses } = JSON.parse(options.body); asked = Math.max(asked, addresses.length); return new Response(JSON.stringify(addresses.map((address) => ({ address, active: false })))); }
  return String(url).includes("transactions-count") ? new Response('{"total":0}') : new Response("[]", { status: 404 });
};

const E = await import("../src/other-wallet.js");
const wallet = await import("../src/wallet.js");
const { deriveIdentityAddressRange } = await import("../shared/engine/wallet.js");
const { SEND_OUTCOME_UNKNOWN } = await import("../shared/engine/transactions.js");
let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`ok - ${name}`); } catch (error) { failures.push(`${name}: ${error?.stack || error}`); }
}
const KAS = 100_000_000n;
const keys = E.otherWalletKeys(kaspa, { mnemonic });
const at = (chain, index) => keys.addressAt(chain, index);
let made = 0;
const coin = (address, sompi, extra = {}) => {
  const entry = { address, outpoint: { transactionId: (0xabc000 + (made += 1)).toString(16).padStart(64, "0"), index: 0 }, amount: sompi, scriptPublicKey: kaspa.payToAddressScript(address), blockDaaScore: 1000n, isCoinbase: false };
  return { address, sompi, entry, isCovenant: false, ...extra };
};
/** A network: `held` coins, `history` addresses. */
const network = (held, history = [], asked = new Set()) => ({
  asked, pause: () => {},
  activity: async (addresses) => { for (const a of addresses) asked.add(a); return { used: new Set(addresses.filter((a) => history.includes(a))), isFromMemory: false }; },
  coins: async (addresses) => held.filter((one) => addresses.includes(one.address)),
});

await check("each chain's addresses are the paths other wallets use", async () => {
  const master = new kaspa.XPrv(new kaspa.Mnemonic(mnemonic).toSeed(""));
  const paths = { receive: (i) => `m/44'/111111'/0'/0/${i}`, change: (i) => `m/44'/111111'/0'/1/${i}`, legacyReceive: (i) => `m/44'/972/0'/0'/${i}'`, legacyChange: (i) => `m/44'/972/0'/1'/${i}'` };
  for (const [chain, path] of Object.entries(paths)) for (const i of [0, 1, 29]) {
    const key = master.derivePath(path(i)).toPrivateKey();
    assert.equal(at(chain, i), key.toAddress("mainnet").toString(), `${chain} ${i}`);
    assert.equal(keys.privateKeyHexAt(chain, i), key.toString());
  }
  assert.equal(at("ecdsaChange", 2), master.derivePath(paths.change(2)).toPrivateKey().toAddressECDSA("mainnet").toString());
  // the ones K itself opens
  assert.deepEqual((await deriveIdentityAddressRange(kaspa, mnemonic, "", { family: "kaspaStandard", count: 3 })).map((one) => one.address), [0, 1, 2].map((i) => at("receive", i)));
  assert.deepEqual((await deriveIdentityAddressRange(kaspa, mnemonic, "", { family: "kaspaLegacy972", count: 2 })).map((one) => one.address), [0, 1].map((i) => at("legacyReceive", i)));
  assert.throws(() => keys.addressAt("receive", E.OTHER_WALLET_LIMIT));
});

await check("change is found, and this browser's own accounts are left out", async () => {
  const held = [coin(at("receive", 0), 5n * KAS), coin(at("change", 0), 90n * KAS), coin(at("receive", 1), 3n * KAS), coin(at("receive", 1), KAS)];
  const found = await E.findOtherWalletFunds(keys, { ...network(held), isKnown: (a) => a === at("receive", 0) });
  assert.deepEqual(found.places.map(({ chain, index, sompi }) => [chain, index, sompi]), [["receive", 1, 4n * KAS], ["change", 0, 90n * KAS]]);
  assert.equal(E.sumPlaces(E.movablePlaces(found)), 94n * KAS);
  assert.deepEqual(E.fundsWithout(found, at("receive", 1)).places.map((p) => p.chain), ["change"]);
});

await check("a chain ends after 30 unused in a row, by history or by coins; receive goes 100 deep", async () => {
  // #25 is known only by its history, #50 only by its coins, #81 is past the gap
  const net = network([coin(at("change", 50), 2n * KAS), coin(at("change", 81), 9n * KAS)], [at("change", 25)]);
  const found = await E.findOtherWalletFunds(keys, net);
  assert.deepEqual(found.places.map((p) => [p.chain, p.index]), [["change", 50]]);
  assert.ok(net.asked.has(at("change", 80)) && !net.asked.has(at("change", 81)));
  assert.ok(net.asked.has(at("receive", 99)) && !net.asked.has(at("receive", 100)));
  assert.ok(net.asked.has(at("legacyChange", 29)) && !net.asked.has(at("legacyChange", 30)));
  const few = { addressAt: (chain, index) => `${chain}:${index}` };
  const always = { ...network([]), activity: async (addresses) => ({ used: new Set(addresses), isFromMemory: false }) };
  assert.deepEqual(await E.findOtherWalletFunds(few, always), { places: [], isPartial: false, missedECDSA: false }, "a server that says every one is used still ends");
});

await check("no answer is never 'nothing'; a remembered answer needs a node", async () => {
  const net = network([coin(at("change", 0), KAS)]);
  const down = async () => { throw new Error("offline"); };
  assert.equal(await E.findOtherWalletFunds(keys, { ...net, activity: async () => null, coins: down }), null);
  assert.equal(await E.findOtherWalletFunds(keys, { ...net, activity: async () => ({ used: new Set([at("change", 0)]), isFromMemory: false }), coins: down }), null, "used, but nobody says what it holds");
  assert.equal(await E.findOtherWalletFunds(keys, { ...net, activity: async () => ({ used: new Set(), isFromMemory: true }), coins: down }), null);
  assert.equal((await E.findOtherWalletFunds(keys, { ...net, activity: async () => null })).isPartial, true, "a node alone finds it, as part of an answer");
  const isEcdsa = (addresses) => addresses.some((a) => a.includes(":qyp"));
  const found = await E.findOtherWalletFunds(keys, { ...net, activity: async (a) => (isEcdsa(a) ? null : { used: new Set(), isFromMemory: false }), coins: async (a) => { if (isEcdsa(a)) throw new Error("no"); return net.coins(a); } });
  assert.equal(found.places.length, 1); assert.equal(found.missedECDSA, true);
  assert.equal(await E.findOtherWalletFunds(keys, { ...net, still: () => false }), null, "another account meanwhile");
});

await check("covenant coins aren't Kaspa to move, a speck isn't worth saying, ECDSA is only explained", async () => {
  const found = await E.findOtherWalletFunds(keys, network([coin(at("change", 0), 4n * KAS, { isCovenant: true }), coin(at("change", 1), 5_000_000n)]));
  assert.deepEqual(found.places.map((p) => p.sompi), [5_000_000n]);
  assert.equal(E.hasOtherWalletFunds(found), false);
  const ecdsa = await E.findOtherWalletFunds(keys, network([coin(at("ecdsaReceive", 0), 7n * KAS)]));
  assert.deepEqual(E.movablePlaces(ecdsa), []);
  assert.equal(E.otherWalletEcdsaText(ecdsa), "These words also hold 7 KAS on ECDSA addresses, a kind K can't use. To bring it here, send it from the wallet you used before to an address in K.");
});

await check("what was found is kept as text; part of an answer keeps the rest", () => {
  const a = { chain: "change", index: 0, address: "kaspa:a", sompi: 2n * KAS }, b = { chain: "ecdsaReceive", index: 1, address: "kaspa:b", sompi: KAS };
  assert.deepEqual(E.readFunds(E.fundsText({ places: [a, b] })), { places: [a, b] });
  assert.equal(E.readFunds("{broken"), null);
  assert.deepEqual(E.mergedFunds({ places: [a, b] }, { places: [], isPartial: true }).places, [a, b]);
  assert.deepEqual(E.mergedFunds({ places: [a, b] }, { places: [], missedECDSA: true }).places, [b]);
  assert.equal(E.mergedFunds({ places: [a, b] }, { places: [] }), null);
});

const place = (chain, index, sompi) => ({ chain, index, address: at(chain, index), sompi });
const signersOf = (coins, places) => Object.fromEntries(places.filter((p) => coins.some((c) => c.address === p.address)).map((p) => [p.address, { privateKey: keys.privateKeyHexAt(p.chain, p.index) }]));

await check("many coins go in several transactions, the largest first; specks stay; a busy network costs more", () => {
  const places = [place("change", 0, 0n), place("legacyChange", 1, 0n)];
  const coins = [...Array(100)].map((_, i) => coin(places[i % 2].address, BigInt(i + 1) * KAS / 10n));
  const speck = coin(places[0].address, 100_000n);
  const signers = signersOf(coins, places);
  const to = at("receive", 77);
  const moves = E.buildOtherWalletMoves(kaspa, { coins: [speck, ...coins], to, signers });
  assert.deepEqual(moves.map((move) => move.coins.length), [80, 20]);
  assert.equal(new Set(moves.flatMap((move) => move.spends)).size, 100);
  assert.ok(!moves.flatMap((move) => move.spends).includes(`${speck.entry.outpoint.transactionId}:0`));
  assert.equal(moves[0].transaction.outputs.length, 1, "no change: everything goes");
  const busy = E.buildOtherWalletMoves(kaspa, { coins, to, signers, feeRate: 300 });
  assert.ok(busy[0].feeSompi > moves[0].feeSompi && busy[0].feeSompi < moves[0].feeSompi * 4n);
  assert.equal(E.moveFee(1000n, 1e9, 100_000n), 10_000n, "never more than a tenth of what moves");
});

/** other-wallet-screen.js's deps, on the pretend node. */
function deps(over = {}) {
  const seen = { own: [], used: [], notes: [] };
  const state = { account: "acc" };
  return { seen, state, deps: {
    account: async () => state.account,
    find: () => E.findOtherWalletFunds(keys, { activity: (a) => wallet.everUsedAddresses(a, "acc"), coins: (a) => wallet.coinsOn(a), pause: () => {}, isKnown: (a) => a === at("receive", 0) }),
    note: (funds) => seen.notes.push(funds), found: () => null, coins: (a, o) => wallet.coinsOn(a, o), feeRate: async () => 0,
    freshAddress: () => wallet.freshSelfSendAddress(), usedFreshAddress: (a) => seen.used.push(a), submit: (move) => wallet.submitOtherWalletMove(move), markOwn: (id) => seen.own.push(id),
    build: async ({ places, coins, to, feeRate }) => E.buildOtherWalletMoves(kaspa, { coins, to, feeRate, signers: signersOf(coins, places) }), ...over,
  } };
}

await check("a whole move: found, reviewed, sent, and there's nothing left to move", async () => {
  node.fund(at("receive", 0), 3n * KAS); // this account's own
  node.fund(at("change", 0), 90n * KAS); node.fund(at("change", 4), KAS, { count: 2 }); node.fund(at("legacyReceive", 1), 5n * KAS);
  const app = deps();
  const plan = await E.planOtherWalletMove(app.deps);
  assert.equal(plan.amount + plan.fee, 97n * KAS);
  assert.equal(plan.from.reduce((sum, row) => sum + row.sompi, 0n), 97n * KAS);
  assert.deepEqual(plan.from.map((row) => row.name).sort(), ["Change Address #0", "Change Address #4", "Receive Address #1"]);
  assert.deepEqual(plan.notes, ["Moving it ties these addresses to each other on chain, where anyone can see it."]);
  const id = await plan.send();
  assert.equal(node.pool.size, 1); assert.ok(node.pool.has(id));
  node.mine();
  assert.equal(node.balance(plan.to), plan.amount, "it landed on this account's fresh address");
  assert.equal(node.balance(at("change", 0)) + node.balance(at("change", 4)) + node.balance(at("legacyReceive", 1)), 0n);
  assert.equal(node.balance(at("receive", 0)), 3n * KAS, "the Chatting Address isn't touched");
  assert.deepEqual([app.seen.own, app.seen.used, app.seen.notes.at(-1)], [[id], [plan.to], { places: [] }]);
  await assert.rejects(E.planOtherWalletMove(app.deps), (error) => error.code === "nothingToMove");
  assert.ok(asked > 0 && asked <= 100, "at most 100 addresses a request (K iOS 9eb1c52b)");
});

await check("nothing is sent when the coins changed, or another account is open", async () => {
  node.fund(at("change", 0), 8n * KAS);
  const app = deps();
  const plan = await E.planOtherWalletMove(app.deps);
  app.state.account = "other";
  await assert.rejects(plan.send(), (error) => error.code === "signedOut" && error.sent === 0);
  app.state.account = "acc";
  const gone = await E.planOtherWalletMove({ ...app.deps });
  app.deps.coins = async () => [];
  const late = await E.planOtherWalletMove({ ...deps().deps, coins: async (a, o) => (o?.spendable ? wallet.coinsOn(a, o) : []) });
  await assert.rejects(late.send(), (error) => error.code === "changed");
  assert.equal(node.pool.size, 0);
  assert.ok(gone.amount > 0n);
});

await check("no word from a node after it's sent: the next Fresh Address is another", async () => {
  const app = deps({ submit: async () => { throw Object.assign(new Error("maybe"), { code: SEND_OUTCOME_UNKNOWN }); } });
  const plan = await E.planOtherWalletMove(app.deps);
  await assert.rejects(plan.send());
  assert.deepEqual(app.seen.used, [plan.to]);
});

if (failures.length) { console.error(`\n${failures.length} failed:\n${failures.join("\n\n")}`); process.exit(1); }
console.log(`\n${passed} passed`);
