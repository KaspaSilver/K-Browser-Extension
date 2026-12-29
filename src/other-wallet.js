// The Kaspa another wallet left on these words' other addresses (K iOS 79dc29e8 OtherWalletFunds, 38e3570e; K-Desktop
// 43b3973 engine/other-wallet.js, ui/other-wallet.js). K opens one address of m/44'/111111'/0'/0; Kaspium and others spread
// one seed over many of them and put every send's change on m/44'/111111'/0'/1, which K never looked at, so an import showed
// part of the balance or none of it. K finds that Kaspa and offers to move it in, only ever by hand. It's never part of the
// account: nothing watches those addresses, and none is offered as the Chatting Address.
// Desktop's own file can't be shared (it needs its vaults' code), so its rules are written here on the shared engine.
// No page and no network: other-wallet-screen.js hands in how to ask.

import { NETWORK_ID, KAS_UNIT } from "./net.js";
import { masterFromPhrase, sourceFamilyImportSearchDepth } from "../shared/engine/wallet.js";
import { buildMultiSendTx, planMultiSend, MAX_SEND_INPUT_LIMIT, SEND_OUTCOME_UNKNOWN } from "../shared/engine/transactions.js";

/** receive, change: the standard paths. The legacy two: KDX's older m/44'/972/0'/<chain>'/<i>'. The ECDSA two: Kaspium's
 *  ECDSA wallets, the standard paths with the other kind of address, which K can't sign for, only say so. */
export const OTHER_WALLET_CHAINS = Object.freeze(["receive", "change", "legacyReceive", "legacyChange", "ecdsaReceive", "ecdsaChange"]);
export const isEcdsaChain = (chain) => chain === "ecdsaReceive" || chain === "ecdsaChange";
export const isChangeChain = (chain) => chain === "change" || chain === "legacyChange" || chain === "ecdsaChange";
const isLegacyChain = (chain) => chain === "legacyReceive" || chain === "legacyChange";
// 972 isn't hardened, its chains and indexes are
const PARENTS = { receive: "m/44'/111111'/0'/0", change: "m/44'/111111'/0'/1", legacyReceive: "m/44'/972/0'/0'", legacyChange: "m/44'/972/0'/1'" };
const parentOf = (chain) => (chain === "ecdsaReceive" ? "receive" : chain === "ecdsaChange" ? "change" : chain);

/** Kaspium stops after 30 unused addresses in a row, so nothing of its can sit past that. */
export const OTHER_WALLET_GAP = 30;
/** However a server answers, a chain ends here. */
export const OTHER_WALLET_LIMIT = 1_000;
/** This or less isn't worth asking about: anyone can send a speck to an old address. */
export const OTHER_WALLET_LEAST_SOMPI = 5_000_000n;

const lower = (value) => String(value || "").toLowerCase();
export const sumPlaces = (places) => (places || []).reduce((total, place) => total + BigInt(place.sompi), 0n);
/** What K can move in; empty when it isn't worth it. */
export function movablePlaces(funds) {
  const found = (funds?.places || []).filter((place) => !isEcdsaChain(place.chain));
  return sumPlaces(found) > OTHER_WALLET_LEAST_SOMPI ? found : [];
}
/** What only the other wallet can move; empty when it isn't worth saying. */
export function ecdsaPlaces(funds) {
  const found = (funds?.places || []).filter((place) => isEcdsaChain(place.chain));
  return sumPlaces(found) > OTHER_WALLET_LEAST_SOMPI ? found : [];
}
/** Whether there's anything to say about. */
export const hasOtherWalletFunds = (funds) => Boolean(funds && (movablePlaces(funds).length || ecdsaPlaces(funds).length));
/** Less one address: the one an import is opening, whose balance is shown already. */
export const fundsWithout = (funds, address) => (funds && address ? { ...funds, places: funds.places.filter((place) => lower(place.address) !== lower(address)) } : funds);

// --- the search ---------------------------------------------------------------------------------

/** Each chain's parent key, for one search or one move: `free()` when it's over. */
export function otherWalletKeys(kaspa, { mnemonic, passphrase = "" }) {
  const master = masterFromPhrase(kaspa, mnemonic, passphrase, "nfkd");
  let nodes = {};
  try { for (const [name, path] of Object.entries(PARENTS)) nodes[name] = master.derivePath(path); } finally { master.free?.(); }
  const keyAt = (chain, index) => {
    const node = nodes[parentOf(chain)];
    if (!node || !Number.isInteger(index) || index < 0 || index >= OTHER_WALLET_LIMIT) throw new Error("No such address.");
    const child = node.deriveChild(index, isLegacyChain(chain));
    try { return child.toPrivateKey(); } finally { child.free?.(); }
  };
  return {
    addressAt(chain, index) {
      const key = keyAt(chain, index);
      try { return String((isEcdsaChain(chain) ? key.toAddressECDSA(NETWORK_ID) : key.toAddress(NETWORK_ID)).toString()); } finally { key.free?.(); }
    },
    privateKeyHexAt(chain, index) {
      const key = keyAt(chain, index);
      try { return key.toString(); } finally { key.free?.(); }
    },
    free() { for (const node of Object.values(nodes)) node.free?.(); nodes = {}; },
  };
}

/**
 * Looks along every chain another wallet could have used, each until 30 addresses in a row were never used. "Used" is what
 * the REST history or a node says: the history alone missed coins.
 *   activity(addresses) -> `{ used: Set, isFromMemory }` (wallet.everUsedAddresses), or null when it couldn't be asked.
 *   `isFromMemory`: some "never used" are from an earlier look, so a node has to say what landed since
 *   coins(addresses) -> [{ address, sompi, isCovenant }], throwing when no node answers
 *   isKnown(address): an account in this browser, whose Kaspa is its own
 *   still(): false stops it (another account, a newer search)
 * `{ places: [{ chain, index, address, sompi }], isPartial, missedECDSA }`, or null when it couldn't be checked, which is
 * never "nothing". `isPartial`: the server that knows which were used didn't answer, only a node, which can't see one that's
 * empty now, so there may be more than this. `missedECDSA`: nobody could say about those.
 */
export async function findOtherWalletFunds(keys, { activity, coins, isKnown = () => false, still = () => true, pause = () => new Promise((resolve) => { setTimeout(resolve, 0); }) }) {
  const usedOf = async (window) => {
    const addresses = window.map((one) => one.address);
    if (!addresses.length) return { used: new Set(), isWhole: true };
    const [history, held] = await Promise.all([
      Promise.resolve(activity(addresses)).catch(() => null),
      Promise.resolve(coins(addresses)).catch(() => null),
    ]);
    if (!held && (!history || history.isFromMemory)) return null;
    return { used: new Set([...(history ? history.used : []), ...(held || []).map((coin) => coin.address)].map(lower)), isWhole: Boolean(history) };
  };
  const walks = Object.fromEntries(OTHER_WALLET_CHAINS.map((chain) => [chain, { next: 0, lastUsed: -1, isOver: false }]));
  const used = [];
  let isPartial = false;
  let missedECDSA = false;
  for (;;) {
    const window = [];
    for (const chain of OTHER_WALLET_CHAINS) {
      const walk = walks[chain];
      if (walk.isOver) continue;
      // K's own import looks this deep on the receive chain, whatever the gaps
      const first = chain === "receive" ? sourceFamilyImportSearchDepth("kaspaStandard") : OTHER_WALLET_GAP;
      const end = Math.min(OTHER_WALLET_LIMIT, Math.max(first, walk.lastUsed + 1 + OTHER_WALLET_GAP));
      if (walk.next >= end) { walk.isOver = true; continue; }
      for (let index = walk.next; index < end; index += 1) window.push({ chain, index, address: keys.addressAt(chain, index) });
      walk.next = end;
      await pause();
      if (!still()) return null;
    }
    if (!window.length) break;
    // apart: a server that doesn't know ECDSA addresses mustn't lose the rest
    const [plain, ecdsa] = await Promise.all([usedOf(window.filter((one) => !isEcdsaChain(one.chain))), usedOf(window.filter((one) => isEcdsaChain(one.chain)))]);
    if (!plain || !still()) return null;
    if (!plain.isWhole || ecdsa?.isWhole === false) isPartial = true;
    if (!ecdsa) {
      missedECDSA = true;
      for (const chain of OTHER_WALLET_CHAINS) if (isEcdsaChain(chain)) walks[chain].isOver = true;
    }
    for (const one of window) {
      if (!(isEcdsaChain(one.chain) ? ecdsa : plain)?.used.has(lower(one.address))) continue;
      used.push(one);
      // each chain's window is in order: the last one seen is the highest
      walks[one.chain].lastUsed = one.index;
    }
  }
  const others = used.filter((one) => !isKnown(one.address));
  if (!others.length) return isPartial ? null : { places: [], isPartial, missedECDSA };
  let held;
  try { held = await coins(others.map((one) => one.address)); } catch { return null; }
  if (!still()) return null;
  const sums = new Map();
  // a coin a covenant holds (kUSDT, a username) isn't Kaspa to move
  for (const coin of held) if (!coin.isCovenant) sums.set(lower(coin.address), (sums.get(lower(coin.address)) ?? 0n) + BigInt(coin.sompi));
  const places = others.map((one) => ({ ...one, sompi: sums.get(lower(one.address)) ?? 0n })).filter((place) => place.sompi > 0n);
  return isPartial && !places.length ? null : { places, isPartial, missedECDSA };
}

// --- the transactions ---------------------------------------------------------------------------

const MOST_FEE_SOMPI = 100_000_000n;
/** What a move that shouldn't wait pays: its least fee at the node's rate (`feeRate`, sompi a gram; 0: the least), never more
 *  than 1 KAS or a tenth of what moves (K-Desktop vaultPriced). */
export function moveFee(least, feeRate, moving) {
  if (!Number.isFinite(feeRate) || !(feeRate > 0)) return least;
  const most = MOST_FEE_SOMPI < moving / 10n ? MOST_FEE_SOMPI : moving / 10n;
  // the least fee is 100 sompi a gram
  const picked = BigInt(Math.trunc(Math.min((Number(least) / 100) * feeRate, Number(most))));
  return picked > least ? picked : least;
}

/**
 * Everything those addresses can spend to `to`, signed, in as many transactions as it takes, the largest coins first.
 * `coins`: `[{ address, sompi, entry }]`, free to spend; `signers`: `{ [address]: { privateKey } }`; `feeRate`: sompi a gram,
 * 0 for the least. A coin that costs more to spend than it holds stays, and so does a last batch that can't pay its own way.
 * `[{ transaction, txId, amount, feeSompi, spends, coins }]`.
 */
export function buildOtherWalletMoves(kaspa, { coins, to, signers, feeRate = 0 }) {
  // an input weighs about 1,118 grams
  const coinCost = BigInt(Math.trunc(1_200 * Math.max(Number(feeRate) || 0, 100)));
  const nameOf = (coin) => `${coin.entry?.outpoint?.transactionId}:${coin.entry?.outpoint?.index}`;
  const sorted = coins.filter((coin) => coin.sompi > coinCost)
    .sort((a, b) => (a.sompi === b.sompi ? (nameOf(a) < nameOf(b) ? 1 : -1) : a.sompi < b.sompi ? 1 : -1));
  const moves = [];
  for (let start = 0; start < sorted.length; start += MAX_SEND_INPUT_LIMIT) {
    const batch = new Map();
    for (const coin of sorted.slice(start, start + MAX_SEND_INPUT_LIMIT)) batch.set(coin.address, [...(batch.get(coin.address) || []), coin.entry]);
    const sources = [...batch].map(([address, entries]) => ({ address, isQuantum: false, isChatting: false, entries }));
    const send = (extraFeeSompi) => planMultiSend({ kaspa, sources, amountSompi: null, recipientAddress: to, extraFeeSompi });
    let plan;
    // too little to pay its own way: it stays, and so does all that's smaller
    try { plan = send(0n); } catch { break; }
    const paid = plan.feeSompi;
    const priced = moveFee(paid, Number(feeRate), plan.amount + paid);
    if (priced > paid) { try { plan = send(priced - paid); } catch { /* the least, then */ } }
    const transaction = buildMultiSendTx(kaspa, plan, { recipientAddress: to, signers });
    moves.push({ transaction, txId: String(transaction.id).toLowerCase(), amount: plan.amount, feeSompi: plan.feeSompi, spends: plan.spentOutpoints, coins: plan.coins });
  }
  return moves;
}

// --- the words ----------------------------------------------------------------------------------

/** "1234.5 KAS", every digit it has. */
export function otherWalletAmount(sompi) {
  const value = BigInt(sompi ?? 0);
  const fraction = String(value % 100_000_000n).padStart(8, "0").replace(/0+$/, "");
  return `${value / 100_000_000n}${fraction ? `.${fraction}` : ""} ${KAS_UNIT}`;
}
export const OTHER_WALLET_TITLE = "Kaspa on Other Addresses";
const onAddresses = (places) => `${otherWalletAmount(sumPlaces(places))} on ${places.length === 1 ? "1 other address" : `${places.length} other addresses`}, likely from the wallet you used before.`;
export const otherWalletFoundText = (funds) => `Your words also hold ${onAddresses(movablePlaces(funds))}`;
export const otherWalletImportText = (funds) => `These words also hold ${onAddresses(movablePlaces(funds))} You can move it to this account after you import.`;
export const otherWalletEcdsaText = (funds) => `These words also hold ${otherWalletAmount(sumPlaces(ecdsaPlaces(funds)))} on ECDSA addresses, a kind K can't use. To bring it here, send it from the wallet you used before to an address in K.`;
export const OTHER_WALLET_FAILURES = Object.freeze({
  signedOut: "The account changed, so nothing was sent.",
  nothingToMove: "There's no Kaspa left to move on those addresses.",
  noAddress: "Couldn't get a fresh address. Try again in a moment.",
  changed: "The Kaspa on those addresses changed. Nothing was sent. Try again to see what's there now.",
  offline: "Couldn't reach the network. Try again in a moment.",
});

// --- what was found, kept with the account ------------------------------------------------------

export function readFunds(text) {
  try {
    const places = JSON.parse(text).places
      .map((place) => ({ chain: String(place.chain), index: Number(place.index), address: String(place.address), sompi: BigInt(place.sompi) }))
      .filter((place) => OTHER_WALLET_CHAINS.includes(place.chain) && Number.isInteger(place.index) && place.sompi > 0n);
    return places.length ? { places } : null;
  } catch { return null; }
}
export const fundsText = (funds) => JSON.stringify({ places: funds.places.map((place) => ({ ...place, sompi: String(place.sompi) })) });
/** What a look found, over what an earlier one did: only part of an answer keeps the rest. Null for nothing. */
export function mergedFunds(earlier, funds) {
  let places = funds.places;
  if (funds.isPartial || funds.missedECDSA) {
    const seen = new Set(places.map((place) => place.address));
    places = [...places, ...(earlier?.places || []).filter((place) => !seen.has(place.address) && (funds.isPartial || isEcdsaChain(place.chain)))];
  }
  return places.length ? { places } : null;
}

// --- the move -----------------------------------------------------------------------------------

const MOST_ROWS = 12;
/** The Review's From rows: each address with what leaves it, a long list's tail as one row. */
export function otherWalletParties(places, leaving) {
  const shown = places.length > MOST_ROWS ? places.slice(0, MOST_ROWS - 1) : places;
  const rest = places.slice(shown.length);
  const rows = shown.map((place) => ({ name: `${isChangeChain(place.chain) ? "Change" : "Receive"} Address #${place.index}`, address: place.address, sompi: leaving.get(place.address) ?? 0n }));
  if (rest.length) rows.push({ name: `${rest.length} more addresses`, address: null, sompi: rest.reduce((total, place) => total + (leaving.get(place.address) ?? 0n), 0n) });
  return rows;
}

const fail = (code) => Object.assign(new Error(OTHER_WALLET_FAILURES[code]), { code });

/**
 * Everything on those addresses to a fresh quantum-protected address of this account: its Review, and `send()`. Looked for
 * again each time: the other wallet may have moved it since. Signed here, so no key outlives this.
 * deps: `account()` -> the open account's id or null, `find(owner)`, `note(funds, owner)`, `found(owner)`,
 * `coins(addresses, { spendable })` (wallet.coinsOn), `feeRate()`, `freshAddress()` -> { address, accountId },
 * `usedFreshAddress(address, owner)`, `build({ owner, places, coins, to, feeRate })` (buildOtherWalletMoves), `submit(move)`
 * -> txid, `markOwn(txId, owner)`.
 * -> `{ to, from: [{ name, address, sompi }], amount, fee, notes: [], count, send(onProgress) }`; `send` -> the last txid.
 */
export async function planOtherWalletMove(deps) {
  const owner = await deps.account();
  if (!owner) throw fail("signedOut");
  const sameOwner = async () => { if ((await deps.account()) !== owner) throw fail("signedOut"); };
  const found = await deps.find(owner);
  await sameOwner();
  if (!found) throw fail("offline");
  deps.note(found, owner);
  const places = movablePlaces(found);
  if (!places.length) throw fail("nothingToMove");
  const addresses = places.map((place) => place.address);
  const [coins, feeRate] = await Promise.all([deps.coins(addresses, { spendable: true }), deps.feeRate()]).catch(() => { throw fail("offline"); });
  await sameOwner();
  if (!coins.length) throw fail("nothingToMove");
  let home = null;
  try { home = await deps.freshAddress(); } catch { home = null; }
  await sameOwner();
  if (!home?.address || home.accountId !== owner) throw fail("noAddress");
  const to = home.address;
  const moves = await deps.build({ owner, places, coins, to, feeRate });
  await sameOwner();
  if (!moves.length) throw fail("nothingToMove");

  const leaving = new Map();
  const outpoints = new Set();
  for (const move of moves) {
    for (const spend of move.spends) outpoints.add(lower(spend));
    for (const coin of move.coins) leaving.set(coin.address, (leaving.get(coin.address) ?? 0n) + BigInt(coin.entry.amount ?? coin.entry.entry?.amount ?? 0));
  }
  const moved = [...leaving.values()].reduce((total, sompi) => total + sompi, 0n);
  const all = sumPlaces(places);
  const notes = [];
  if (leaving.size > 1) notes.push("Moving it ties these addresses to each other on chain, where anyone can see it.");
  if (all > moved) notes.push(`${otherWalletAmount(all - moved)} stays where it is: it costs more to move than it's worth, or can't be spent yet.`);
  return {
    to, from: otherWalletParties(places.filter((place) => leaving.has(place.address)), leaving), notes, count: moves.length,
    amount: moves.reduce((total, move) => total + move.amount, 0n), fee: moves.reduce((total, move) => total + move.feeSompi, 0n),
    /** Throws with `sent`: how many went out before the one that didn't. */
    async send() {
      let sent = 0;
      let last = "";
      try {
        await sameOwner();
        // the coins of now: the other wallet may have spent some while this was read
        let now;
        try { now = new Set((await deps.coins(addresses, { spendable: false })).map((coin) => lower(`${coin.entry.outpoint.transactionId}:${coin.entry.outpoint.index}`))); } catch { throw fail("offline"); }
        if ([...outpoints].some((spend) => !now.has(spend))) throw fail("changed");
        for (const move of moves) {
          await sameOwner();
          // the account's own Kaspa coming in: never "Received"
          deps.markOwn(move.txId, owner);
          try { last = lower((await deps.submit(move)) || move.txId); } catch (error) {
            // it may have landed: the next Fresh Address is another
            if (error?.code === SEND_OUTCOME_UNKNOWN) deps.usedFreshAddress(to, owner);
            throw error;
          }
          sent += 1;
          if (sent === 1) deps.usedFreshAddress(to, owner);
        }
      } catch (error) {
        if (error && typeof error === "object") error.sent = sent;
        throw error;
      }
      // what was found before and isn't in this move stays on the card
      const moving = new Set(addresses);
      deps.note({ places: (deps.found(owner) || found).places.filter((place) => !moving.has(place.address)) }, owner);
      return last;
    },
  };
}
