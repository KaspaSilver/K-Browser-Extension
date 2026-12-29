// The wallet as the popup sees it: Kaspa WASM, the account's addresses, the node connection,
// balances and the KAS price. Built on the desktop app's engine (shared/engine, copied from KaChat-Desktop), so an address
// derived here is byte-for-byte the one KaChat on iOS, Android and desktop derives from the same
// recovery phrase:
//   main address      m/44'/111111'/0'/0/{identityIndex}  (or the account's legacy family)
//   spending address  m/44'/111111'/1'/0/{index}
// The main address is what KaChat calls the chatting address - your identity, where .kachat names
// live. Spending addresses are the fresh-address chain KaChat receives payments on.

import { loadKaspaModule } from "../shared/engine/wasm-loader.js";
import {
  generateMnemonicPhrase,
  importMnemonicWithFamily,
  deriveSpendingWallet,
  deriveSpendingAddressRange,
  deriveIdentityAddressRange,
  sourceFamilySupportsIndexScan,
} from "../shared/engine/wallet.js";
import { IMPORT_WALLET_TYPES, rankImportCandidates } from "./import-search.js";
import {
  QUANTUM_INDEX_BASE, QUANTUM_SCAN_FLOOR, KIP22_SIGNATURE_SCRIPT_SIZE, isQuantumIndex, chainLocalIndex, spendingIndexTitle,
  spendingStateFromRecord, spendingRecordFromState, revealedSpendingIndices, nextFreshQuantumIndex,
  QUANTUM_SCAN_LIMIT, FRESH_QUANTUM_PROBE_LIMIT, QUANTUM_CHANGE_UNAVAILABLE,
} from "../shared/engine/quantum.js";
import { createRpc, probeRpc, disconnectRpc, getNodeRegistrySnapshot, forgetEndpoint, markBadNode, knownPublicNodes } from "../shared/engine/rpc.js";
import { getEndpoint } from "../shared/engine/endpoints.js";
import { getBalance, sendKaspa, sendMaxKaspa, estimateSendFeeDetail, estimateOnchainFeeDetail, estimateMaxSend, submitConfirmingAcceptance, SEND_OUTCOME_UNKNOWN, noteSpentOutpoints, releaseSpentOutpoints, planMultiSend, multiSendLeaving, buildMultiSendTx, checkFeeAgainstReview, JUST_SPENT_HOLD_MS, markUnknownOutcome, submittedTransactionSnapshot, noteSubmittedTransaction, isTransactionKnown, unknownOutcomeLead, sendEmptiesSource, sanitizeUtxoEntries, excludeJustSpentUtxos, outpointKeysFrom, excludeCovenantUtxos, isCovenantUtxo, excludeReservedUtxos, totalUtxoSompi, heldOutpointKeys as engineHeldOutpointKeys } from "../shared/engine/transactions.js";
import { slowSendOutputAddress, slowSendFailure, buildRaisedSlowSend } from "../shared/engine/slow-sends.js";
import { isRpcConnectionError } from "../shared/engine/rpc.js";
import { checkedUtxoAnswer } from "../shared/engine/amounts.js";
import { calculateMass, calculateFee, fetchQuotedFeeRateSompiPerGram } from "../shared/ui/kspt.js";
import { looksLikeName, resolveEverywhere, primaryResolution, notFoundMessage, ownsAnyName } from "./names.js";
import { fetchKasPrice, peekKasPrice } from "../shared/engine/prices.js";
import { transactionBelongsInHistory, hasSavedHandshakeNote } from "../shared/engine/sync.js";
import { coinAddressFinder } from "../shared/engine/coin-address.js";
import { createAddressActivityMemory } from "../shared/ui/addresses-ever-used.js";
import { importAddressesWithHistory, likeliestImportFirst } from "../shared/ui/account-import.js";
import { setKnsPendingStorage, listPendingKnsTransfers, resumeKnsTransfer } from "../shared/engine/kns-reveal-recovery.js";
import { getLocal, setLocal, removeLocal, getSession, setSession, localArea } from "./browser.js";
import { reencodeAddress, toActiveNetworkAddress } from "../shared/engine/network.js";
import { IS_TESTNET, NETWORK as ACTIVE_NETWORK, NETWORK_ID, ADDRESS_PREFIX, KAS_UNIT, netKey, MAINNET_REST, TESTNET_REST, isValidKaspaAddress, networkOfAddress } from "./net.js";
import { addressShapeOk, lowercasedKaspaAddress } from "./address-rules.js";
import { activeAccountSecrets, accountSecretsById, ACCOUNT_IDS_KEY } from "./vault.js";
import { sompiFromUserText } from "./amounts.js";
import { sourceChangedError, SOURCE_CHANGED } from "./send-guards.js";
import { shownAccount, SWITCHED_ELSEWHERE, activityKey } from "./account-scope.js";
import {
  HELD_COINS_MESSAGE, liveHolds, mergeHolds, holdSpentCoins, heldKeys, heldCountAt, nextHoldExpiry, withoutHeldCoins,
  heldCoinsError, maxCoinKeys, watchedSend, recordBuiltInputs, transactionInputKeys, submittingAsLost, liveUnknownCoins,
  noteUnknownCoins, SPENT_COIN_HOLD_MS, sendSpentNothing, asConnectionLoss,
} from "./send-coins.js";
import { logInfo, logWarn } from "./log.js";
import { plainUtxo } from "./utxo-shape.js";
import { freshRegularIndex, firstVerifiedFreshIndex, FRESH_SLOT_UNCHECKED_MESSAGE, FRESH_SLOT_ALL_USED_MESSAGE } from "../shared/ui/kusdt-wallet.js";
import {
  indexList, reservedReceiveIndices, FRESH_SLOT_PURPOSE, createFreshSlotHolds, revealReceivePatch, releaseFundedWaiting,
} from "./receive-waiting.js";
import { CHANGE_MODE, spendingChangeMode, quantumEndPatch, showSlotPatch, replaceSpendingPatch, emptyUsedTidyTargets } from "./spending-replace.js";

let kaspaPromise = null;

// A .kas transfer (none start since K 5.4) was a commit then a reveal; its recovery record (audit
// EXT-005) lives in the extension's own storage, so an unfinished one can still be revealed.
setKnsPendingStorage({
  getItem: (key) => getLocal(key),
  setItem: (key, value) => setLocal(key, value),
  removeItem: (key) => removeLocal(key),
});
let rpc = null;
let rpcPromise = null;

/** Kaspa WASM, loaded once per page. ~12 MB; the browser caches the compiled module. */
export function kaspa() {
  if (!kaspaPromise) kaspaPromise = loadKaspaModule().catch((error) => { kaspaPromise = null; throw error; });
  return kaspaPromise;
}

/** A new 12- or 24-word phrase, from the Kaspa SDK's own BIP39 generator. */
export async function newRecoveryPhrase(wordCount = 24) {
  return generateMnemonicPhrase(await kaspa(), wordCount === 12 ? 12 : 24);
}

/**
 * The main address a phrase + passphrase open, for the passphrase screen's live preview (iOS
 * `previewChattingAddress`). Nothing is stored. Null when it cannot be derived.
 */
export async function previewMainAddress(phrase, passphrase = "", family = "kaspaStandard", index = 0) {
  try {
    // NFKD, as the account will be stored and as iOS derives it (audit EXT-010)
    const derived = await importMnemonicWithFamily(await kaspa(), phrase, String(passphrase || "").normalize("NFKD"), { family, index });
    return derived.address;
  } catch {
    return null;
  }
}

/**
 * Checks a phrase the user typed (word list and checksum) without keeping anything. Returns the
 * normalized phrase, or throws with a message the import screen can show.
 */
export async function validateRecoveryPhrase(phrase) {
  const clean = String(phrase || "").trim().toLowerCase().replace(/\s+/g, " ");
  const words = clean ? clean.split(" ") : [];
  if (![12, 15, 18, 21, 24].includes(words.length)) {
    throw new Error("You need 12 or 24 words.");
  }
  const k = await kaspa();
  // The SDK checks every word against the BIP39 list and the checksum.
  let valid = false;
  try {
    valid = typeof k.Mnemonic.validate === "function" ? Boolean(k.Mnemonic.validate(clean)) : Boolean(new k.Mnemonic(clean));
  } catch {
    valid = false;
  }
  // KaPay iOS ImportWalletView's wording
  if (!valid) throw new Error("These words are invalid. Double-check the words - the last word encodes a checksum, so one wrong word fails validation.");
  return clean;
}

// --- Addresses ---------------------------------------------------------------------------

// Per network (iOS keeps spending state and the address cache apart): the same key derives
// kaspatest: addresses on testnet.
function spendingStateKey(accountId) { return netKey(`kachat.spending.${accountId}`); }
function addressCacheKey(accountId) { return netKey(`kachat.addresses.${accountId}`); }

/**
 * The account's spending-address bookkeeping - the desktop app's (engine/quantum.js
 * spendingStateFromRecord): `activeIndex` is the primary (a public index on either chain),
 * `maxIndex` the legacy chain's highest revealed index, `qMaxIndex` the quantum-safe chain's
 * (-1 before its first slot; public index QUANTUM_INDEX_BASE + n is its slot n, iOS bba1b1e),
 * `hidden` and `labels` keyed by public index, `qSpent` the quantum addresses that have spent.
 */
export async function spendingState(accountId) {
  const raw = (await getLocal(spendingStateKey(accountId))) || {};
  return noteKnownState(accountId, stateFromStoredRecord(raw));
}

/** The stored record as a state: spendingStateFromRecord's, plus what only Receive keeps. */
function stateFromStoredRecord(raw) {
  // Which index the Receive QR is handing out (iOS receiveAddressIndex) - separate from the
  // primary, which is where payments are SENT from.
  const receiveIndex = Number.isInteger(raw.receiveIndex) && raw.receiveIndex >= 0 ? raw.receiveIndex : null;
  // Receive > Kaspa's quantum-resistant pointer (K iOS 4ae506da quantumReceiveIndex): its own, never the
  // retired one above
  const quantumReceiveIndex = Number.isInteger(raw.quantumReceiveIndex) && isQuantumIndex(raw.quantumReceiveIndex) ? raw.quantumReceiveIndex : null;
  // The fresh receive addresses waiting off the list for their first payment, and every one ever
  // handed out to wait (K iOS 09c9e601 / e0ecf6ec receiveWaiting, receiveHandedOut): kept in the
  // account's spending record, so they go with the account. `tidied`: the one-time tidy ran (K 46bde0ad).
  return { ...spendingStateFromRecord(raw), receiveIndex, quantumReceiveIndex, receiveWaiting: indexList(raw.receiveWaiting), receiveHandedOut: indexList(raw.receiveHandedOut), autoHidden: indexList(raw.autoHidden), tidied: raw.tidied === true, firstHidden: raw.firstHidden === true, madeHere: raw.madeHere === true };
}

// The last spending state read or written per account, for the hand-outs that must answer at once
// (kUSDT's Receive works out its fresh slot synchronously: reservedFreshIndices).
const knownStates = new Map();
function noteKnownState(accountId, state) {
  if (accountId) knownStates.set(accountId, state);
  return state;
}

// The password before a send that asks for it (KaChat-Desktop Build 228): what a website asks for, and
// a .kas transfer. K's own Send, Max and Compound don't ask (owner, 2026-11-13; KaPay iOS 5848fb0,
// 774e2b5), passing askPassword: false. Asked here, before anything is built or a node is touched.
// The page registers the prompt (spend-auth.js); with none registered nothing that asks is sent.
// Cancelling is "nothing sent" (`SEND_CANCELLED`): callers just stop, no error shown.
export const SEND_CANCELLED = "SEND_CANCELLED";
// The caller's own check after the password said no (an approval window whose request the
// background no longer holds): nothing was built or sent, and the caller already says why.
export const SEND_ABORTED = "SEND_ABORTED";
let spendAuthorizer = null;
export function setSpendAuthorizer(fn) { spendAuthorizer = typeof fn === "function" ? fn : null; }
async function confirmSpend(details) {
  if (!spendAuthorizer) throw new Error("Open K to confirm this send with your password.");
  if (await spendAuthorizer(details)) return;
  const error = new Error("Nothing was sent.");
  error.code = SEND_CANCELLED;
  throw error;
}
const sompiText = (sompi) => (sompi == null ? "" : `${formatKas(sompi, 8)} ${IS_TESTNET ? "TKAS" : "KAS"}`);

/** Used, as far as anyone can tell: on-chain history (REST), or - when that server's history has
 *  gaps (testnet's REST answered "0 transactions" for an address holding 50 TKAS) - a balance now.
 *  true / false, or null when neither can be read. */
async function addressUsedOrFunded(address) {
  const used = await addressUsed(address);
  if (used === true) return true;
  let funded = null;
  try { funded = ((await balancesFor([address]))[address] ?? 0n) > 0n; } catch { funded = null; }
  if (funded) return true;
  return used;
}

/** As addressUsedOrFunded, but a node that says it holds nothing counts as unused when the server can't say. */
async function freshState(address) {
  const used = await addressUsed(address);
  if (used === true) return true;
  let holds = null;
  try { holds = ((await balancesFor([address]))[address] ?? 0n) > 0n; } catch { holds = null; }
  return holds ?? used;
}

// Writes go to the account a send, sweep or probe started on, even if another one is active when it
// answers (iOS IOS-107/109) - and an account removed meanwhile gets nothing (no orphaned records).
async function accountStillExists(accountId) {
  const ids = await getLocal(ACCOUNT_IDS_KEY);
  return !Array.isArray(ids) || ids.includes(accountId);
}

// Every window writes an account's spending state in turn, through one Web Lock (audit 2026-11-13),
// and the chains' ends never move back: a patch worked out from an older read (another window
// revealed a change address meanwhile) can't drop the newer addresses out of the list.
function withSpendingLock(accountId, fn) {
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request(`kapay-spending-${accountId}`, fn) : fn();
}

export async function saveSpendingState(accountId, patch) {
  return withSpendingLock(accountId, () => writeSpendingState(accountId, patch));
}

async function writeSpendingState(accountId, patch, { quantumEndBack = null } = {}) {
  if (!(await accountStillExists(accountId))) return spendingState(accountId);
  const previous = (await getLocal(spendingStateKey(accountId))) || {};
  const current = await spendingState(accountId);
  const next = { ...current, ...patch };
  next.maxIndex = Math.max(Number(next.maxIndex) || 0, Number(current.maxIndex) || 0);
  next.qMaxIndex = Math.max(Number(next.qMaxIndex) || 0, Number(current.qMaxIndex) || 0);
  // a revealed index widens its own chain's bound only: a quantum one never the legacy chain
  for (const index of [next.receiveIndex, next.quantumReceiveIndex, next.activeIndex]) {
    if (!Number.isInteger(index)) continue;
    if (isQuantumIndex(index)) next.qMaxIndex = Math.max(next.qMaxIndex, chainLocalIndex(index));
    else next.maxIndex = Math.max(next.maxIndex, index);
  }
  const record = {
    ...spendingRecordFromState(next, previous),
    receiveIndex: Number.isInteger(next.receiveIndex) ? next.receiveIndex : null,
    quantumReceiveIndex: Number.isInteger(next.quantumReceiveIndex) && isQuantumIndex(next.quantumReceiveIndex) ? next.quantumReceiveIndex : null,
    receiveWaiting: indexList(next.receiveWaiting),
    // handed out stays handed out: unpaid, it still reads unused on chain (K e0ecf6ec)
    receiveHandedOut: indexList([...current.receiveHandedOut, ...indexList(next.receiveHandedOut)]),
    // slots K hid by itself as a chain's end passed them, never by the person: back on the list once
    // they hold Kaspa, as waiting ones are (K audit 2026-12-08-4 L26); only ever hidden ones
    autoHidden: ((hidden) => indexList(next.autoHidden).filter((i) => hidden.has(i)))(new Set(indexList(next.hidden))),
    tidied: current.tidied || next.tidied === true,
    // Address #1 was taken off the list once (hideFirstAddressOnce); the account was made in this browser
    firstHidden: current.firstHidden || next.firstHidden === true,
    madeHere: current.madeHere || next.madeHere === true,
  };
  // The one way back (releaseUnusedChangeSlot): the quantum end only grows (spendingRecordFromState),
  // except for a change slot whose send paid it nothing - one step, from the end it was claimed at,
  // and never under the primary or Receive.
  if (Number.isInteger(quantumEndBack) && quantumEndBack >= -1 && quantumEndBack === current.qMaxIndex - 1 && record.qMaxIndex === current.qMaxIndex) {
    const slot = QUANTUM_INDEX_BASE + current.qMaxIndex;
    if (next.activeIndex !== slot && next.receiveIndex !== slot && next.quantumReceiveIndex !== slot) record.qMaxIndex = quantumEndBack;
  }
  await setLocal(spendingStateKey(accountId), record);
  return noteKnownState(accountId, stateFromStoredRecord(record));
}

/** The patch that reveals `index` on its own chain. */
function boundPatchFor(index, state) {
  return isQuantumIndex(index) ? { qMaxIndex: Math.max(state.qMaxIndex, chainLocalIndex(index)) } : { maxIndex: Math.max(state.maxIndex, index) };
}

/**
 * The next fresh quantum-safe slot, checked on chain first (iOS da2c8e2 verifiedFreshQuantumIndex,
 * IOS-101): this browser's end of the chain can sit below slots used elsewhere (another device, a
 * restore that hasn't looked far enough). While the REST server says the slot has history it is
 * skipped - the end raised past it, the slot watched but hidden until it holds Kaspa (K 46bde0ad
 * raiseQuantumChainEndHidden) - up to 20 times; a check that can't be answered takes the slot as is,
 * so an unreachable server never blocks a send. -> `{ index, address }`
 */
async function verifiedFreshQuantumSlot(account) {
  let state = await spendingState(account.id);
  let index = nextFreshQuantumIndex(state.qMaxIndex);
  let address = (await spendingAddressRange(index, 1, account))[index];
  for (let i = 0; i < FRESH_QUANTUM_PROBE_LIMIT && address; i += 1) {
    if ((await addressUsedOrFunded(address)) !== true) break;
    const used = index;
    state = await withSpendingLock(account.id, async () => writeSpendingState(account.id, quantumEndPatch(await spendingState(account.id), used)));
    index = nextFreshQuantumIndex(state.qMaxIndex);
    address = (await spendingAddressRange(index, 1, account))[index];
  }
  return { index, address };
}

/**
 * A fresh quantum-safe slot, probed and recorded in one step: the chain's end moves past it and the
 * address is cached before anyone else may probe. A send's change, a payment request's Fresh Address
 * and Generate New Address each claim theirs this way, one at a time across KaPay's windows, so two
 * of them can never get the same address (KaPay iOS 0e05064 claimFreshChangeSlot: a send's change
 * slot is held until it is recorded, and a request made meanwhile takes the next one). It is watched
 * but hidden until it holds Kaspa or its send is settled (K 46bde0ad, owner 2026-12-01: only an
 * address you add yourself is listed); `shown`: listed at once (Generate New Address).
 */
async function claimFreshQuantumSlot(account, { shown = false, handedOut = false } = {}) {
  const claim = async () => {
    const { index, address } = await verifiedFreshQuantumSlot(account);
    if (!address) return { index, address };
    // `handedOut`: given to someone (a request's Fresh Address, Generate), never handed out again as
    // new, even once hidden or Hide All forgot it waiting (K audit 2026-12-08-6 L21); a send's change isn't
    await withSpendingLock(account.id, async () => {
      const now = await spendingState(account.id);
      const patch = quantumEndPatch(now, index, { shown });
      if (handedOut) patch.receiveHandedOut = [...now.receiveHandedOut, index];
      return writeSpendingState(account.id, patch);
    });
    await cacheSpendingAddress(account.id, index, address);
    return { index, address };
  };
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request(`kapay-fresh-slot-${account.id}`, claim) : claim();
}

/**
 * Gives back the fresh quantum slot a send claimed for its change when the built transaction paid
 * it nothing (K iOS 9e6d97bf changeLanded, the engine's transactionsPayAddress, K-Desktop a52324d):
 * the change folded into the fee, so the slot goes back to fresh and no empty quantum address is
 * listed. Only while it is still the chain's end, so nothing claimed after it (under the same two
 * locks a claim takes, in the same order), and never the primary's or Receive's. True when given back.
 */
async function releaseUnusedChangeSlot(accountId, fresh) {
  const local = Number.isInteger(fresh?.index) && isQuantumIndex(fresh.index) ? chainLocalIndex(fresh.index) : -1;
  if (local < 0) return false;
  const release = () => withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    if (state.qMaxIndex !== local || state.activeIndex === fresh.index || state.receiveIndex === fresh.index || state.quantumReceiveIndex === fresh.index) return false;
    // the hidden, waiting marks it was claimed with go too
    const after = await writeSpendingState(accountId, showSlotPatch(state, fresh.index), { quantumEndBack: local - 1 });
    if (after.qMaxIndex !== local - 1) return false;
    const cached = await cachedAddresses(accountId);
    if (cached?.spending && fresh.index in cached.spending) {
      const spending = { ...cached.spending };
      delete spending[fresh.index];
      await setLocal(addressCacheKey(accountId), { ...cached, spending });
    }
    return true;
  });
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request(`kapay-fresh-slot-${accountId}`, release) : release();
}

/** A quantum-safe address that has spent: its key is on chain for good (the shield comes off). */
async function markQuantumSpent(accountId, address) {
  const lowered = String(address || "").toLowerCase();
  const state = await spendingState(accountId);
  if (!lowered || state.qSpent.includes(lowered)) return;
  await saveSpendingState(accountId, { qSpent: [...state.qSpent, lowered] });
}

/** Addresses already derived for an account (public data), so the popup paints instantly. */
export async function cachedAddresses(accountId) {
  return (await getLocal(addressCacheKey(accountId))) || null;
}

/**
 * Derives the active account's main address and its revealed spending addresses. Needs the
 * wallet unlocked (reads the phrase from the vault for the moment it takes).
 */
export async function deriveAddresses() {
  const account = await activeAccountSecrets();
  const k = await kaspa();
  const main = await importMnemonicWithFamily(k, account.mnemonic, account.passphrase, {
    family: account.family,
    index: account.identityIndex,
  });
  const state = await spendingState(account.id);
  // both chains: legacy 0...maxIndex, then the quantum-safe slots (iOS allSpendingAddresses)
  const spending = await spendingAddressesAt(revealedSpendingIndices(state), account);
  const result = { accountId: account.id, main: main.address, spending, derivedAt: Date.now() };
  await setLocal(addressCacheKey(account.id), result);
  return result;
}

// --- Network -----------------------------------------------------------------------------

/**
 * A connected node, reusing the open one while it still answers. The engine picks the node the
 * same way the desktop app does: the user's own node if one is set, otherwise the Kaspa public
 * node resolver.
 */
// Every connection step goes to the console (right-click the popup > Inspect > Console), which
// is where to look when the dot stays yellow.
const logConnection = logInfo;
const LAST_NODE_KEY = netKey("kachat.lastNode");

export async function connection(log = logConnection) {
  if (rpc && await probeRpc(rpc)) return rpc;
  if (!rpcPromise) {
    rpcPromise = (async () => {
      if (rpc) { await disconnectRpc(rpc); rpc = null; }
      const k = await kaspa();
      // Fast path: the node that answered last time, straight away. The public resolver scan
      // behind createRpc can spend 15-20 seconds on one unresponsive seed server before it
      // moves on, which every popup open would otherwise wait out. A user-set node is left to
      // createRpc, which connects to it strictly.
      if (!getEndpoint("trustedNode")) {
        // Kept in extension storage too: it is written straight to disk, where the engine's
        // localStorage registry can be lost when the browser is closed abruptly.
        const lastGood = (await getLocal(LAST_NODE_KEY)) || getNodeRegistrySnapshot().lastGoodEndpoint;
        if (lastGood) {
          try {
            rpc = await connectDirect(k, lastGood);
            log("Reconnected to the last node:", lastGood);
            return rpc;
          } catch (error) {
            log(`Last node ${lastGood} did not answer (${error?.message || error}); scanning for another.`);
          }
        }
      }
      rpc = getEndpoint("trustedNode") ? await createRpc(k, log) : await raceForNode(k, log);
      if (!getEndpoint("trustedNode") && rpc?.url) await setLocal(LAST_NODE_KEY, rpc.url);
      return rpc;
    })().finally(() => { rpcPromise = null; });
  }
  return rpcPromise;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * No remembered node: the public resolver scan, and - if it has not answered within three
 * seconds - the known public nodes tried directly alongside it. First to connect wins; a late
 * second connection is closed. The resolver alone can sit 20 seconds on one dead seed server.
 */
async function raceForNode(k, log) {
  let settled = false;
  const viaResolver = createRpc(k, log);
  const viaKnownNodes = (async () => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    // shuffled, without a node that answered the impossible this session (DSK-046)
    const nodes = knownPublicNodes();
    for (const url of nodes) {
      if (settled) break;
      try {
        const client = await connectDirect(k, url);
        log("Connected directly to a known public node:", url);
        return client;
      } catch { /* next */ }
    }
    throw new Error("No known public node answered.");
  })();
  const attempts = [viaResolver, viaKnownNodes];
  let winner;
  try {
    winner = await Promise.any(attempts);
  } catch {
    throw new Error("Can't reach a Kaspa node right now.");
  }
  settled = true;
  for (const attempt of attempts) attempt.then((client) => { if (client && client !== winner) disconnectRpc(client); }, () => {});
  return winner;
}

/** One node, once, fast: connect, confirm it is synced, or give up within a few seconds. */
async function connectDirect(k, url, timeoutMs = 5000) {
  const client = new k.RpcClient({ url, encoding: k.Encoding?.Borsh, networkId: NETWORK_ID });
  try {
    await withTimeout(
      client.connect({ blockAsyncConnect: true, strategy: k.ConnectStrategy?.Fallback ?? 1, timeoutDuration: timeoutMs }),
      timeoutMs + 1000,
      "Connecting",
    );
    const info = await withTimeout(client.getServerInfo(), 5000, "Node check");
    if (info?.isSynced === false) throw new Error("node is not synced");
    // A node of the other network answers too; only the running network's will do.
    const net = String(info?.networkId ?? "").toLowerCase();
    if (net && (IS_TESTNET ? !net.includes("testnet") : net.includes("testnet"))) throw new Error(`node is on ${info.networkId}`);
    return client;
  } catch (error) {
    try { await client.disconnect(); } catch { /* already closed */ }
    throw error;
  }
}

export function connectedNodeUrl() {
  return rpc?.url || "";
}

/** Answered in under this long: a good connection; slower is yellow on Settings' dot. */
export const SLOW_NODE_MS = 1000;
/**
 * How good the connection is now (Settings' status dot, owner 2026-12-10): one server-info round trip
 * to the node in use, timed. `{ state, latencyMs, url }`: "good" answered fast and synced, "slow"
 * answered slowly or isn't synced, "bad" no node answered. Never throws.
 */
export async function connectionHealth() {
  let node = null;
  try { node = await connection(); } catch { node = null; }
  if (!node) return { state: "bad", latencyMs: null, url: "" };
  const started = globalThis.performance?.now?.() ?? Date.now();
  try {
    const info = await withTimeout(node.getServerInfo(), 5000, "Connection check");
    const latencyMs = Math.round((globalThis.performance?.now?.() ?? Date.now()) - started);
    const state = info?.isSynced === false || latencyMs >= SLOW_NODE_MS ? "slow" : "good";
    return { state, latencyMs, url: node.url || "" };
  } catch {
    return { state: "bad", latencyMs: null, url: node.url || "" };
  }
}

// A hung server never answers a close (KaPay iOS 2da5f4b: Log Out and Delete don't wait on one): at
// most a few seconds. The connection is dropped from here at once, and the close carries on.
const DISCONNECT_WAIT_MS = 4000;
export async function disconnect() {
  const current = rpc;
  rpc = null;
  let timer;
  await Promise.race([disconnectRpc(current), new Promise((resolve) => { timer = setTimeout(resolve, DISCONNECT_WAIT_MS); })]);
  clearTimeout(timer);
}

/**
 * Balances for the main address and every visible spending address, in sompi (BigInt), plus
 * the total. One node round trip per address, all in parallel.
 */
export async function balances(addresses, hiddenIndexes = []) {
  const k = await kaspa();
  const hidden = new Set(hiddenIndexes);
  const spendingEntries = Object.entries(addresses.spending || {}).filter(([index]) => !hidden.has(Number(index)));
  // through withRpc: a node answering an above-supply coin is dropped and another asked (EXT-024)
  const [main, ...spending] = await withRpc((node) => Promise.all([
    getBalance(k, node, addresses.main),
    ...spendingEntries.map(([, address]) => getBalance(k, node, address)),
  ]));
  const bySpendingIndex = {};
  spendingEntries.forEach(([index], i) => { bySpendingIndex[index] = spending[i].totalSompi; });
  const total = spending.reduce((sum, b) => sum + b.totalSompi, main.totalSompi);
  return { main: main.totalSompi, spending: bySpendingIndex, total };
}

// The last balances read, per account and network (iOS balanceCacheKey, cachedSpendingAddressList):
// a failed read isn't an empty address, so the Wallet tab, the top bar and Manage Addresses keep
// these until a read works (KaPay iOS 2da5f4b). Gone with the account (account-scope.js).
const BALANCES_PREFIX = "kachat.balances.";
const balancesKey = (accountId) => netKey(`${BALANCES_PREFIX}${accountId}`);

/** The last balances known: { main, spending: { index: sompi }, total }, or null. `main` and
 *  `total` are null until the chatting address has been read. */
export async function cachedBalances(accountId) {
  let saved = null;
  try { saved = await getLocal(balancesKey(accountId)); } catch { saved = null; }
  if (!saved) return null;
  try {
    const spending = Object.fromEntries(Object.entries(saved.spending || {}).map(([index, sompi]) => [index, BigInt(sompi)]));
    const main = saved.main == null ? null : BigInt(saved.main);
    return { main, spending, total: main == null ? null : Object.values(spending).reduce((sum, sompi) => sum + sompi, main) };
  } catch {
    return null;
  }
}

/** Keeps a read for next time: `main` and/or `spending` ({ index: sompi }, the whole revealed list).
 *  Bookkeeping: a storage failure changes nothing on screen. */
export async function noteBalances(accountId, { main = undefined, spending = undefined } = {}) {
  try {
    const saved = (await getLocal(balancesKey(accountId))) || {};
    if (main !== undefined) saved.main = String(main);
    if (spending !== undefined) saved.spending = Object.fromEntries(Object.entries(spending).map(([index, sompi]) => [index, String(sompi)]));
    if (await accountStillExists(accountId)) await setLocal(balancesKey(accountId), saved);
  } catch (error) {
    logWarn("[KaPay] couldn't keep the balances:", error);
  }
}

/** The Kaspa REST API for the running network. */
export function restApiUrl() { return restBase(); }

// --- Price -------------------------------------------------------------------------------

export function cachedPrice(currency = "usd") {
  return peekKasPrice(currency);
}

export async function price(currency = "usd", { force = false } = {}) {
  try {
    return await fetchKasPrice({ currency, force });
  } catch {
    return peekKasPrice(currency);
  }
}

// --- Formatting --------------------------------------------------------------------------

const SOMPI_PER_KAS = 100_000_000n;

/** "1,234.5678 KAS"-style text from sompi, trimmed to `decimals` places (floor, never rounds up). */
export function formatKas(sompi, decimals = 4) {
  const value = BigInt(sompi || 0n);
  const whole = value / SOMPI_PER_KAS;
  const fraction = (value % SOMPI_PER_KAS).toString().padStart(8, "0").slice(0, decimals).replace(/0+$/, "");
  const wholeText = whole.toLocaleString("en-US");
  return fraction ? `${wholeText}.${fraction}` : wholeText;
}

export function formatFiat(sompi, priceEntry) {
  if (!priceEntry?.price) return "";
  const kasValue = Number(BigInt(sompi || 0n)) / 1e8;
  const currency = String(priceEntry.currency || "usd").toUpperCase();
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(kasValue * priceEntry.price);
  } catch {
    return `${(kasValue * priceEntry.price).toFixed(2)} ${currency}`;
  }
}

export function shortAddress(address) {
  const text = String(address || "");
  if (text.length <= 22) return text;
  return `${text.slice(0, 12)}…${text.slice(-6)}`;
}


// =========================================================================================
// Phase 2: sending and address management
// =========================================================================================
//
// A "source" names which of the account's addresses a transaction spends from:
//   { kind: "main" }                  the chatting (identity) address
//   { kind: "spending", index: n }    spending address #n
// Keys are derived from the vault for the moment they are needed and handed to the engine as
// hex; nothing about them is kept afterwards.

const NETWORK = NETWORK_ID;
export { SOURCE_CHANGED };

/**
 * The source's key, from the vault. `reviewed` ({ address, accountId }, either optional) is what
 * the screen showed: the active account is whatever the vault says NOW, and another KaPay window
 * can switch it (or change the chatting address) between the review and the swipe - so a key
 * whose address isn't the reviewed one is refused before anything is built (SOURCE_CHANGED).
 */
async function sourceWallet(source, reviewed = null) {
  // `accountId` pins a specific account (a website's connected account); otherwise the active one.
  const account = source?.accountId ? await accountSecretsById(source.accountId) : await activeAccountSecrets();
  const k = await kaspa();
  let from;
  if (source?.kind === "spending") {
    const derived = deriveSpendingWallet(k, account.mnemonic, source.index, account.passphrase);
    // a quantum-safe address (KIP-22) spends with its redeem script pushed after each signature
    from = { accountId: account.id, address: derived.address, privateKeyHex: derived.privateKeyHex, redeemScript: derived.redeemScript || null, quantum: Boolean(derived.quantum) };
  } else {
    const derived = await importMnemonicWithFamily(k, account.mnemonic, account.passphrase, {
      family: account.family,
      index: account.identityIndex,
    });
    from = { accountId: account.id, address: derived.address, privateKeyHex: derived.privateKeyHex };
  }
  const changed = sourceChangedError(reviewed, from);
  if (changed) throw changed;
  return from;
}

/** The node call wrapper the engine expects: one reconnect-and-retry on a dropped socket. */
async function withRpc(fn) {
  try {
    return await fn(await connection());
  } catch (error) {
    if (error?.badNode) {
      // Up but answering the impossible (DSK-046, KaChat-Desktop e6b0b71): out of the races, the
      // remembered nodes and the last-node fast path, then once more on another node. A node the
      // user set is theirs - its answer is refused, never swapped.
      if (getEndpoint("trustedNode")) throw error;
      const endpoint = rpc?.url || "";
      logConnection(`${error.message} from ${endpoint || "the node"}; switching nodes...`);
      if (endpoint) {
        forgetEndpoint(endpoint);
        markBadNode(endpoint);
        if ((await getLocal(LAST_NODE_KEY)) === endpoint) await removeLocal(LAST_NODE_KEY);
      }
      await disconnect();
      return fn(await connection());
    }
    if (!/not connected|closed|timed out|timeout|network/i.test(String(error?.message || error))) throw error;
    await disconnect();
    return fn(await connection());
  }
}

// --- Coins a send just spent (KaPay iOS 0799cec recordSpend / unreservedUtxos) ------------------
//
// The node lists a spent coin until its spend is in a block, so a send's inputs stay out of the next
// send, Max and fee for ten minutes (send-coins.js, KaPay iOS 5848fb0), but not after "Not confirmed" (KaPay iOS
// 2da5f4b: a resend picks the same coins, so at most one of the two can land). They're kept in
// storage.session too: the popup closes when it loses focus, and a send started again from it (or
// from the full tab) a moment later must still leave them out. They go on the engine's just-spent list
// (noteSpentOutpoints), as K-Desktop's do, which every build and estimate leaves out, each until its
// own time; it gets the live holds before each send, estimate and Max. Not the engine's reserved list
// (scheduled KaPosts, none here): a resent .kachat claim's commit asks for held coins too
// (`includeJustSpent`), so it spends the first send's coins and at most one lands, and the reserved
// list would drop them all the same (audit 2026-12-13 K2). There's no UTXO cache here to drop: every
// list is fetched fresh.
const SPENT_COINS_KEY = netKey("kachat.spentCoins");
let spentCoins = {};
// Coins let go before their time, by when (a payment the network dropped, releaseSlowSendCoins): every window
// drops the hold it still has from before then, or a resend would pick other coins and both could land.
const RELEASED_COINS_KEY = netKey("kachat.releasedCoins");
const COIN_HOLDS_LOCK = "kapay-coin-holds";
async function dropReleased(holds) {
  let released = null;
  try { released = await getSession(RELEASED_COINS_KEY); } catch { released = null; }
  if (!released || !Object.keys(released).length) return holds;
  const kept = {};
  const gone = [];
  for (const [key, hold] of Object.entries(holds)) {
    if (hold.until - SPENT_COIN_HOLD_MS <= Number(released[key.toLowerCase()] || 0)) gone.push(key); else kept[key] = hold;
  }
  releaseSpentOutpoints(gone);
  return kept;
}
function pushHolds() {
  const now = Date.now();
  spentCoins = liveHolds(spentCoins, now);
  // held until its own time: the engine counts JUST_SPENT_HOLD_MS from the `now` it's given, and
  // never shortens a hold
  for (const [key, hold] of Object.entries(spentCoins)) noteSpentOutpoints([key], hold.until - JUST_SPENT_HOLD_MS);
}
// The coins of a send whose outcome is unknown (K 5d9bb760 UnknownOutcomeCoins): the engine's next
// automatic pick leads with one of them, so a resend conflicts with the first send and at most one
// lands, whatever arrived meanwhile. The engine keeps them in memory; here they outlive the popup too.
const UNKNOWN_COINS_KEY = netKey("kachat.unknownCoins");
async function rememberUnknownCoins(keys) {
  if (!keys?.length) return;
  markUnknownOutcome(keys);
  try { await setSession(UNKNOWN_COINS_KEY, noteUnknownCoins(await getSession(UNKNOWN_COINS_KEY), keys)); } catch { /* this page still knows them */ }
}
async function currentUnknownCoins() {
  let stored = null;
  try { stored = await getSession(UNKNOWN_COINS_KEY); } catch { return; }
  // the engine remembers a key for as long as a hold lasts, from the time it is told
  for (const [key, until] of Object.entries(liveUnknownCoins(stored))) markUnknownOutcome([key], until - SPENT_COIN_HOLD_MS);
}

/** This page's holds and every other KaPay window's, pushed to the engine. */
async function currentHolds() {
  await currentUnknownCoins();
  let stored = null;
  try { stored = await getSession(SPENT_COINS_KEY); } catch { stored = null; }
  spentCoins = await dropReleased(mergeHolds(spentCoins, stored));
  pushHolds();
  return spentCoins;
}
/** Holds a send's inputs. The engine has them at once, before a send queued behind this one builds;
 *  storage follows. */
async function holdCoins(keys, address) {
  if (!keys?.length) return;
  spentCoins = holdSpentCoins(spentCoins, keys, address);
  pushHolds();
  try {
    // read, merged and written back in turn with every other window (audit 2026-11-13): two sends
    // at once in two windows can't each write over the other's holds
    const update = async () => {
      spentCoins = await dropReleased(mergeHolds(spentCoins, await getSession(SPENT_COINS_KEY)));
      pushHolds();
      await setSession(SPENT_COINS_KEY, spentCoins);
    };
    const locks = globalThis.navigator?.locks;
    await (locks?.request ? locks.request(COIN_HOLDS_LOCK, update) : update());
  } catch (error) {
    logWarn("[KaPay] couldn't keep a send's coins for other windows:", error);
  }
}
/** Reads every window's holds again and hands them to the engine, whose coinsInUseReason then
 *  knows them (Swap's kUSDT trade, K-Desktop 522623c audit 2026-11-25 #31). */
export async function refreshCoinHolds() {
  try { await currentHolds(); } catch { /* the holds this page has stand */ }
}
/** How many of `address`'s coins the last send holds (as last read). */
export function heldCoinCount(address) { return heldCountAt(spentCoins, address); }
/** Every coin held back now, as lower-case "txid:index": this page's and other windows' send holds
 *  (as last read) and the ones the engine noted after a submit here. A kUSDT trade's may-have-gone-out
 *  hold ends early only on a gone coin K's own sends couldn't have spent (K 01f71184
 *  TrestlyTrade.heldMinutes); the holds here outlive a popup reload in storage.session. */
export function heldOutpointKeys(now = Date.now()) {
  const keys = engineHeldOutpointKeys(now);
  for (const key of heldKeys(spentCoins, now)) keys.add(String(key).toLowerCase());
  return keys;
}
export { HELD_COINS_MESSAGE };

/** Holds the coins of a transaction this wallet submitted outside a send (a .kachat names
 *  broadcast): every node-pool submit holds its coins once it's out (KaPay iOS 1652437
 *  NodePoolService.submitTransaction). `keys`: "txid:index". */
export async function holdSubmittedCoins(keys, address) {
  try { await holdCoins(keys, address); } catch { /* bookkeeping: the submit stands as it went */ }
}

/** Node entries less every coin held back: this page's and other windows' holds, and the ones the
 *  engine itself noted after a submit in this page (a .kas commit, a .kachat combine). */
function withoutSpentEntries(entries, holds) {
  return excludeJustSpentUtxos(withoutHeldCoins(entries, holds));
}

/** Every coin the node lists at `address`, as "txid:index", held-back ones included (Swap's kUSDT
 *  trade, K-Desktop d570abd outpointsOf: a may-have-gone-out hold ends once one of these is gone). */
export async function outpointsAt(address) {
  const response = await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses([address])));
  return outpointKeysFrom(sanitizeUtxoEntries(response?.entries)).map((key) => key.toLowerCase());
}

/**
 * The coins on `addresses`, whoever's they are, less the ones a send here just spent (K iOS UTXOsByAddress; K-Desktop
 * engine coinsOn): `[{ address, sompi, entry, isCovenant, isCoinbase }]`. `spendable`: only what can be spent now, so no
 * coin a covenant holds and no block reward under 1,000 DAA. Throws when no node answers.
 */
export async function coinsOn(addresses, { spendable = false } = {}) {
  const list = [...new Set((addresses || []).map(String).filter(Boolean))];
  if (!list.length) return [];
  const k = await kaspa();
  const holds = await currentHolds();
  const asked = new Set(list);
  const coins = [];
  for (let start = 0; start < list.length; start += 100) {
    const part = list.slice(start, start + 100);
    const response = await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses(part)));
    const addressOf = coinAddressFinder(k, part);
    let entries = withoutSpentEntries(sanitizeUtxoEntries(response?.entries), holds);
    if (spendable) entries = excludeReservedUtxos(excludeCovenantUtxos(entries));
    for (const entry of entries) {
      const pick = (key) => entry?.[key] ?? entry?.entry?.[key] ?? entry?.utxoEntry?.[key];
      const address = addressOf(entry);
      if (asked.has(address)) coins.push({ address, sompi: BigInt(pick("amount") ?? 0), entry, isCovenant: isCovenantUtxo(entry), isCoinbase: Boolean(pick("isCoinbase")), blockDaaScore: BigInt(pick("blockDaaScore") ?? 0) });
    }
  }
  if (!spendable || !coins.some((coin) => coin.isCoinbase)) return coins;
  const score = await namesNodeMethods().currentVirtualDaaScore();
  return coins.filter((coin) => !coin.isCoinbase || (score != null && coin.blockDaaScore + 1000n < score));
}

/** Sends one signed transaction of a move from another wallet's addresses (other-wallet.js buildOtherWalletMoves). Its coins
 *  are held like any send's; "Not confirmed" leads the next pick with them, so at most one of the two lands. */
export async function submitOtherWalletMove(move) {
  const keys = move.spends.map((key) => String(key).toLowerCase());
  try {
    return await watchedSend({
      kaspa: await kaspa(), withRpc, unit: KAS_UNIT, orphanPool: false,
      onSpent: async () => { for (const address of new Set(move.coins.map((coin) => coin.address))) await holdCoins(move.coins.filter((coin) => coin.address === address).map((coin) => outpointKeysFrom([coin.entry])[0]).filter(Boolean), address); },
      start: async (engine) => {
        noteSubmittedTransaction(move.transaction);
        return submitConfirmingAcceptance({
          withRpc: engine.withRpc, submit: (node, { allowOrphan = false } = {}) => node.submitTransaction({ transaction: move.transaction, allowOrphan }),
          txid: move.txId, spends: move.spends, label: "Other wallet broadcast", log: logInfo, escalateOrphan: false, marksUnknownOutcome: true,
        });
      },
    });
  } catch (error) {
    if (error?.code === SEND_OUTCOME_UNKNOWN) await rememberUnknownCoins(keys);
    throw error;
  }
}

/** What `address` can spend now, in sompi (Swap's Available and Max on a kUSDT swap, K-Desktop
 *  d115548 balancesOf): its plain coins less covenant-bound, held and just-spent ones. kUSDT coins
 *  sit at the token's own script, so they aren't in it. */
export async function spendableSompiAt(address) {
  return totalUtxoSompi(excludeCovenantUtxos(await spendableEntries(address)));
}

/** The address's coins as node entries, less the held ones. */
async function spendableEntries(address) {
  const response = await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses([address])));
  return withoutSpentEntries(sanitizeUtxoEntries(response?.entries), await currentHolds());
}
/** The coins a Max or Compound spends (KaPay iOS 0799cec oneTransactionChunk): the coin-control
 *  pick, else the largest 80 when there are more than one transaction can spend, else null (every
 *  coin). The Max estimate and the send each work it out, from their own fetch, the same way. */
async function maxPickAt(address, selectedOutpoints = null) {
  if (Array.isArray(selectedOutpoints) && selectedOutpoints.length) return selectedOutpoints;
  // never a covenant-bound coin, which the engine leaves out of a Max anyway: the largest 80 are
  // 80 it can spend (audit 2026-12-05 D8)
  const coins = excludeCovenantUtxos(await spendableEntries(address));
  // a coin of a send whose outcome is unknown is always among them (K 5d9bb760, audit M1)
  return maxCoinKeys(coins, null, unknownOutcomeLead(coins));
}

/** Spendable coins at an address, sorted largest first; coins the last send spent are left out.
 *  `withHeld`: those too, marked `held` - Coin Control lists them greyed out, never picked (KaPay
 *  iOS 1652437 CoinControlView.unavailableReason). */
export async function utxos(address, { withHeld = false } = {}) {
  const response = await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses([address])));
  const holds = await currentHolds();
  // as the engine's own listings (fetchUtxoListing): an entry without a usable amount is dropped,
  // and a covenant-bound coin (a .kachat record, kUSDT), which only its contract can spend, is never
  // offered to Max, Compound or Coin Control (audit 2026-12-05 D8)
  const entries = excludeCovenantUtxos(sanitizeUtxoEntries(response?.entries));
  const spendable = new Set(withoutSpentEntries(entries, holds));
  return (withHeld ? entries : [...spendable])
    .map((entry) => ({
      entry,
      key: `${entry?.outpoint?.transactionId}:${entry?.outpoint?.index}`,
      transactionId: String(entry?.outpoint?.transactionId || ""),
      index: Number(entry?.outpoint?.index ?? 0),
      amount: BigInt(entry?.amount ?? 0),
      daaScore: BigInt(entry?.blockDaaScore ?? 0),
      isCoinbase: Boolean(entry?.isCoinbase),
      held: !spendable.has(entry),
    }))
    .sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));
}

/** A KAS amount (typed or computed) in sompi, or null - the one exact parser (amounts.js). */
export function kasToSompi(kasText) {
  return sompiFromUserText(kasText);
}

export function sompiToKasText(sompi) {
  return formatKas(sompi, 8).replace(/,/g, "");
}

/** Is this a valid Kaspa address of the running network? (checksum included, via the SDK; one
 *  case and the payload length its version needs, KaPay iOS 5848fb0) */
export async function isValidAddress(text) {
  const clean = String(text || "").trim();
  if (!clean.startsWith(ADDRESS_PREFIX) || !/^[a-z]+:[a-z0-9]{50,}$/.test(clean)) return false;
  if (!addressShapeOk(clean)) return false;
  try {
    const k = await kaspa();
    return typeof k.Address?.validate === "function" ? Boolean(k.Address.validate(clean)) : Boolean(new k.Address(clean));
  } catch {
    return false;
  }
}

/**
 * Why a valid address can't be used here: it is the other network's (iOS
 * KaspaAddress.otherNetworkReason, ce20e87 / audit IOS-003). Paying a kaspatest: address on
 * mainnet would send real KAS to that key's mainnet script. null for an address of the running
 * network, or one that isn't valid at all.
 */
export function otherNetworkReason(address) {
  const clean = String(address || "").trim().toLowerCase().split("?")[0];
  if (!isValidKaspaAddress(clean)) return null;
  const network = networkOfAddress(clean);
  if (!network || network === ACTIVE_NETWORK) return null;
  return network === "testnet" ? "This is a Testnet address. K is on Mainnet." : "This is a Mainnet address. K is on Testnet.";
}

/**
 * What the recipient field means: a kaspa: address, or a .kachat username (K iOS 518fdc8c: the only
 * name service). Returns { address, domain, tld } - or throws with the message to show.
 */
export async function resolveRecipient(input) {
  const text = String(input || "").trim();
  if (!text) throw new Error("Enter a Kaspa address (kaspa:...)");
  if (/^kaspa(test)?:/i.test(text)) {
    // an all-capital address (compact QR codes) is read lowercased; a mixed-case one is refused
    // (KaPay iOS 5848fb0 lowercasedKaspaAddress)
    const address = lowercasedKaspaAddress(text.split("?")[0]);
    if (!(await isValidAddress(address))) throw new Error(otherNetworkReason(address) || "Invalid address format");
    return { address, domain: null, tld: null };
  }
  if (looksLikeName(text)) {
    const resolutions = await resolveEverywhere(text);
    const primary = primaryResolution(resolutions);
    if (!primary) throw new Error(notFoundMessage(text, resolutions));
    return { address: primary.address, domain: primary.display, tld: primary.tld };
  }
  throw new Error("Invalid address format");
}

/**
 * Fee for sending `amountKas` from `address`: { policyKas, sdkBaseKas, coinsLeftBehind } (the first
 * two as numbers; the last: a quantum-safe source's coins one transaction can't carry, K 5d9bb760). The policy fee
 * (mass x 100 sompi/gram, as on iOS) is what is shown and paid; the SDK adds its own base fee
 * automatically, so the send passes the difference as a priority tip.
 */
export async function estimateFee({ address, source = null, destination = null, amountKas = "0.2", selectedOutpoints = null }) {
  // the send leaves out coins just spent, so the estimate does too (KaPay iOS 0799cec)
  await currentHolds();
  const detail = await estimateSendFeeDetail({
    kaspa: await kaspa(),
    // priced at the script the change really goes to (KaPay iOS 2da5f4b reviewChangeScript): a fresh
    // slot's when the send empties its source (K 46bde0ad); a quantum-safe source's the engine knows
    quantumChange: (await changeModeFor(source, address, destination)) === CHANGE_MODE.ifEmptied ? "ifEmptied" : false,
    rpc: await connection(),
    withRpc,
    sourceAddress: address,
    // the recipient's own output script, so the fee shown is the fee paid (KaChat-Desktop Build
    // 272, iOS 4922804)
    destinationAddress: destination || null,
    amountKas: String(amountKas),
    payloadBytes: 0,
    selectedOutpoints,
  });
  // nothing left to estimate with because the last send holds it: say so, not "no coins"
  if (!detail && heldCoinCount(address)) throw new Error(HELD_COINS_MESSAGE);
  if (!detail) return null;
  // `foldedKas`: a quantum-safe source's change too small to stand (or a send the SDK refused for its storage mass, K-Desktop 6d882f8), paid once as part of the fee
  // whatever the speed (K-Desktop 8b1b75c, audit 2026-12-05 D5)
  return { policyKas: Number(detail.policyFeeKas), sdkBaseKas: Number(detail.sdkFeeKas), coinsLeftBehind: Number(detail.coinsLeftBehind) || 0, foldedKas: Number(detail.foldedChangeKas) || 0 };
}

/** Where a send from `source` puts its change (spending-replace.js), as send() decides it. */
async function changeModeFor(source, address, destination, accountId = null) {
  if (source?.kind !== "spending") return null;
  try {
    const state = await spendingState(accountId || (await activeAccountSecrets()).id);
    return spendingChangeMode({
      source, primaryIndex: state.activeIndex,
      selfSend: String(destination || address).toLowerCase() === String(address).toLowerCase(),
    });
  } catch {
    return null;
  }
}

/** Fee for spending `inputCount` coins into one output (Max, compound), at the live quoted rate.
 *  `sourceIndex`: a quantum-safe source's inputs carry their redeem script (101-byte signature
 *  scripts, iOS kip22SignatureScriptSize); the output is priced as the bigger P2SH script (35 bytes,
 *  iOS 40e8c50), which a quantum-safe address is. One output, as the transaction has: Max and
 *  Compound (send.js fillMax, the only caller) have no change (audit 2026-12-05 D4); the engine
 *  still raises the fee to the network floor of the transaction it builds. */
export async function maxFee(inputCount, { sourceIndex = null } = {}) {
  const rate = await fetchQuotedFeeRateSompiPerGram();
  const sigScriptLen = isQuantumIndex(sourceIndex) ? KIP22_SIGNATURE_SCRIPT_SIZE : 66;
  const mass = calculateMass(Math.max(1, inputCount), [35], 0, 1, sigScriptLen);
  return { policyKas: Number(calculateFee(mass, rate)) / 1e8, sdkBaseKas: Number(mass) / 1e8 };
}

/**
 * Max worked out exactly as the send will (engine estimateMaxSend): the coins at `address` now
 * (or the picked ones), one output to `destination`, `totalFeeKas` raised to the network floor.
 * Its `outpoints` and `amountSompi` are the pin a Max send is given, so what's sent is what was
 * shown. Coins the last send spent are left out, and past 80 coins it's the largest 80 (one
 * transaction's worth, KaPay iOS 0799cec): the send picks the same ones, and `cappedAtInputLimit`
 * says so (KaPay iOS 1652437: the screen tells why Max isn't the whole balance).
 * -> { outpoints, totalSompi, feeSompi, amountSompi, inputCount, availableSompi, cappedAtInputLimit }
 */
export async function estimateMax({ address, destination = null, selectedOutpoints = null, totalFeeKas = null }) {
  await currentHolds();
  try {
    const picked = Array.isArray(selectedOutpoints) && selectedOutpoints.length > 0;
    const pick = await maxPickAt(address, selectedOutpoints);
    const plan = await estimateMaxSend({
      kaspa: await kaspa(), rpc: await connection(), withRpc,
      sourceAddress: address, destinationAddress: destination || address,
      selectedOutpoints: pick,
      totalFeeSompi: totalFeeKas != null ? kasToSompi(String(totalFeeKas)) : null,
    });
    // the engine says it only when it chose the 80 itself; here they're picked first (maxPickAt)
    return { ...plan, cappedAtInputLimit: Boolean(plan.cappedAtInputLimit) || (!picked && Array.isArray(pick)), coinsLeftBehind: Number(plan.coinsLeftBehind) || 0 };
  } catch (error) {
    throw heldCoinsError(error, { holding: heldCoinCount(address) > 0 });
  }
}

/** One engine send from `address` (send-coins.js watchedSend, KaPay iOS 0799cec): the coins it spent
 *  are held once it's out, not after "Not confirmed" (KaPay iOS 2da5f4b), whose coins the next pick
 *  leads with instead when money moved out (`movesMoneyOut`, K 5d9bb760 M1), and a node's rejection is
 *  reported as one even when another node timed out first. `start({ kaspa, withRpc })` calls the engine with those two.
 *  `expectedFeeSompi`: the fee the Review showed; a send built that would pay more stops before
 *  anything is signed (SEND_FEE_CHANGED, KaPay iOS 1652437). */
async function spendFrom(address, start, { expectedFeeSompi = null, orphanPool = true, movesMoneyOut = true } = {}) {
  await currentHolds();
  return watchedSend({
    kaspa: await kaspa(), withRpc, start, onSpent: (keys) => holdCoins(keys, address), holding: () => heldCoinCount(address) > 0,
    onUnknown: movesMoneyOut ? rememberUnknownCoins : undefined,
    expectedFeeSompi, unit: KAS_UNIT, orphanPool,
  });
}

// Whether an address a send emptied must stay on Manage Addresses (K 46bde0ad
// mustKeepReplacedAddressShown): it holds a .kachat name, or holds or is listed for kUSDT. The popup
// registers the check; with none, or one that fails, the address stays.
let keepsReplacedShown = null;
export function setKeepsReplacedShown(fn) { keepsReplacedShown = typeof fn === "function" ? fn : null; }
async function mustStayShown(check) {
  if (isQuantumIndex(check.index)) return false; // neither is ever on a quantum-safe address
  try { return keepsReplacedShown ? (await keepsReplacedShown(check)) !== false : true; } catch { return true; }
}

/**
 * After the node took a send whose change landed on `fresh` (K 46bde0ad settleSpendingChange): when the
 * send emptied the source, the new address takes its place (replaceSpendingPatch), and the old one hides
 * unless it holds a name or kUSDT, or a fresh read still finds Kaspa there beyond the send's own coins
 * and the ones held (audit 2026-12-01-3 S3); otherwise the new address is listed beside it, the primary
 * following when it was the source.
 */
async function settleChange({ accountId, source, sourceAddress, fresh, result, wasPrimary }) {
  if (result?.sourceEmptied !== true) {
    await withSpendingLock(accountId, async () => writeSpendingState(accountId, showSlotPatch(await spendingState(accountId), fresh.index, { primary: wasPrimary })));
    return;
  }
  let hidesOld = !(await mustStayShown({ accountId, index: source.index, address: sourceAddress }));
  if (hidesOld) {
    try {
      const listed = sanitizeUtxoEntries((await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses([sourceAddress]))))?.entries);
      if (listed.length && !sendEmptiesSource(listed, result.spentOutpoints || result.outpoints || [])) hidesOld = false;
    } catch { /* unread: it waits, and a coin there brings it back */ }
  }
  await withSpendingLock(accountId, async () => writeSpendingState(accountId, replaceSpendingPatch(await spendingState(accountId), { oldIndex: source.index, newIndex: fresh.index, hidesOld })));
}

/** This send certainly spent nothing - nothing reached a node, or a node refused it (audit
 *  2026-12-05 D6, send-coins.js sendSpentNothing): the slot it claimed goes back to fresh. Never
 *  after "Not confirmed" or once it went out. */
async function releaseIfNotSubmitted(accountId, fresh, error) {
  if (!fresh || !sendSpentNothing(error)) return;
  try { await releaseUnusedChangeSlot(accountId, fresh); } catch { /* it waits, hidden and watched */ }
}

/**
 * Sends Kaspa. `max` spends every coin (or the selected ones) into ONE output of total minus
 * `totalFeeKas`, which is the only shape KIP-9 accepts near a full balance. A normal send pays
 * `tipKas` on top of the SDK's base fee. A spending address's change goes where spending-replace.js
 * says (K 46bde0ad): an address it empties is replaced by a fresh one once the node accepts it.
 * `fromAddress` / `fromAccountId`: the source the review showed - a different key is refused
 * (SOURCE_CHANGED) before anything is built. A Max pins `maxAmountSompi` (the amount shown) and
 * `maxOutpoints` (the coins it was worked out from, estimateMax): coins or a fee that changed
 * meanwhile throw MAX_AMOUNT_CHANGED with the new amount, and nothing is sent. `expectedFeeSompi`
 * (a normal send): the fee the Review showed - rebuilt from other coins, a send that would pay more
 * throws SEND_FEE_CHANGED and nothing is sent (KaPay iOS 1652437).
 * `askPassword`: KaPay's own Send passes false - a Kaspa send goes on the tap alone (KaPay iOS
 * 5848fb0, the owner's choice of 2026-11-13). A payment a website asked for keeps the password: no
 * iOS screen is asked by someone else to pay, and a site is (approve.js leaves it on).
 */
export async function send({ source, destination, amountKas = null, tipKas = "0", totalFeeKas = null, selectedOutpoints = null, max = false, maxAmountSompi = null, maxOutpoints = null, fromAddress = null, fromAccountId = null, totalText = null, extraFeeText = null, beforeBuild = null, onAuthorized = null, expectedFeeSompi = null, askPassword = true }) {
  if (askPassword) await confirmSpend({ amountText: max ? sompiText(maxAmountSompi) : sompiText(kasToSompi(String(amountKas ?? ""))), recipient: destination, max, totalText, extraFeeText });
  // the caller's last word, after the password (which can sit open for a while) and before anything
  // is built: false stops here (audit 2026-11-07)
  if (beforeBuild && !(await beforeBuild())) {
    const error = new Error("Nothing was sent.");
    error.code = SEND_ABORTED;
    throw error;
  }
  // past the password: from here on the send may reach the network (the approval window says so)
  onAuthorized?.();
  // derived after the password, which can sit open while another window switches accounts
  const from = await sourceWallet(source, { address: fromAddress, accountId: fromAccountId });
  const node = await connection();
  const log = logInfo;
  if (max) {
    // the coins estimateMax worked out from, picked again the same way: past 80 coins the largest 80
    const pick = await maxPickAt(from.address, selectedOutpoints);
    return afterSend(spendFrom(from.address, (engine) => sendMaxKaspa({
      ...engine, rpc: node, privateKey: from.privateKeyHex, sourceAddress: from.address,
      destinationAddress: destination,
      totalFeeSompi: totalFeeKas != null ? kasToSompi(String(totalFeeKas)) : null,
      selectedOutpoints: pick, redeemScript: from.redeemScript, log,
      expectedAmountSompi: maxAmountSompi, expectedOutpoints: maxOutpoints,
      // a payment never waits in a node's orphan pool (KaPay iOS 2da5f4b escalateOrphan: false)
    }), { orphanPool: false }), () => noteSpend(source, from));
  }
  // Where a spending address's change goes (K 46bde0ad sendFromSpendingAddress; spending-replace.js):
  // a quantum-safe source - its spend reveals its key - to a brand-new quantum-safe slot, claimed now;
  // the regular primary's to one only if the engine finds this send empties it; any other address
  // keeps its change. A slot is recorded as it's claimed, before anything is submitted (its chain's end
  // and the address cache), watched but hidden: a popup closed mid-send never leaves change on a slot
  // nothing lists, since it's shown once it holds Kaspa.
  const mode = await changeModeFor(source, from.address, destination, from.accountId);
  const wasPrimary = source?.kind === "spending" && source.index === (await spendingState(from.accountId)).activeIndex;
  let fresh = null;
  let claiming = null;
  const claim = () => (claiming ??= accountSecretsById(from.accountId).then(claimFreshQuantumSlot)
    .then((slot) => { fresh = slot?.address ? slot : null; return fresh; }, () => null));
  // a quantum source's change never goes back to the key its spend reveals (IOS-104)
  if (mode === CHANGE_MODE.fresh && !(await claim())) throw new Error(QUANTUM_CHANGE_UNAVAILABLE);
  // what the build did with the change slot: null when it couldn't be read, which counts as paid
  let changeLanded = null;
  let outcome = null;
  const sending = spendFrom(from.address, (engine) => sendKaspa({
    ...engine, rpc: node, privateKey: from.privateKeyHex, sourceAddress: from.address,
    destinationAddress: destination, amountKas: String(amountKas), feeKas: String(tipKas || "0"),
    selectedOutpoints, changeAddress: fresh?.address || null, changeIfEmptied: mode === CHANGE_MODE.ifEmptied ? claim : null,
    redeemScript: from.redeemScript, log,
    // a quantum-safe source's transaction is built by hand, so the engine checks its fee itself
    expectedFeeSompi: from.quantum ? expectedFeeSompi : null,
    // a payment never waits in a node's orphan pool (KaPay iOS 2da5f4b escalateOrphan: false); the
    // engine still lets a chained send's later transactions, which spend its own change, wait there
    escalateOrphan: false,
  }), { expectedFeeSompi }).then(
    (result) => { outcome = result; changeLanded = result?.changeLanded ?? null; return result; },
    async (error) => {
      changeLanded = error?.changeLanded ?? null;
      outcome = error;
      await releaseIfNotSubmitted(from.accountId, fresh, error);
      throw error;
    },
  );
  return afterSend(sending, async (unknown) => {
    // the slot this send really put its change on: the engine may have kept it on the source
    const paid = fresh && (mode === CHANGE_MODE.fresh || String(outcome?.changeAddress || "").toLowerCase() === fresh.address.toLowerCase());
    let slot = paid ? fresh : null;
    // No change there at all (the amount took everything but a fee, or it stayed on the source): the
    // slot goes back to fresh, so no empty quantum address appears (K iOS 9e6d97bf, owner 2026-11-30)
    if (fresh && (!paid || changeLanded === false) && await releaseUnusedChangeSlot(from.accountId, fresh)) slot = null;
    await noteSpend(source, from, slot?.address || null);
    // "Not confirmed": nothing is replaced on an outcome nobody knows; the slot stays watched and is
    // listed once it holds Kaspa (K 46bde0ad)
    if (!slot || changeLanded === false || unknown) return;
    await settleChange({ accountId: from.accountId, source, sourceAddress: from.address, fresh: slot, result: outcome, wasPrimary });
  });
}

/** What a spend makes known about its addresses (KaPay iOS 2da5f4b noteSpend): the source and its
 *  change have been used, so neither is offered as fresh again, whatever an older answer said, and a
 *  quantum-safe source's key is on chain for good. */
async function noteSpend(source, from, changeAddress = null) {
  if (source?.kind === "spending") await markAddressUsed(from.address);
  await markAddressUsed(changeAddress);
  if (from.quantum) await markQuantumSpent(from.accountId, from.address);
}

/** What a send records once it's out: also after "Not confirmed", since that one may still land
 *  (KaPay iOS 953b255 noteSpend) - a quantum key it revealed; `record(unknown)` says which.
 *  Bookkeeping never changes how the send went: a storage failure after the node took it, shown
 *  as Failed with Try Again, would pay twice. It is logged and the result stands. */
async function afterSend(sending, record) {
  let result;
  try {
    result = await sending;
  } catch (error) {
    if (error?.code === SEND_OUTCOME_UNKNOWN) await recordQuietly(() => record(true));
    throw error;
  }
  await recordQuietly(() => record(false));
  return result;
}
async function recordQuietly(record) {
  try { await record(); } catch (error) { logWarn("[KaPay] couldn't record a send (it went out as reported):", error); }
}

/** Merges the source's coins into one (a self-send with no change) in ONE transaction: the coins
 *  picked in Coin Control (KaPay iOS 2da5f4b), else every coin, or past 80 the largest 80 (KaPay iOS
 *  0799cec: Compound uses one transaction's worth, one chunk at a time). `outpoints`: the coins the
 *  screen worked the amount out from (send.js); else picked here the same way. `totalFeeKas` is paid
 *  as shown, raised only to the network floor. A Max send to the source itself; a quantum-safe source's
 *  goes to a fresh quantum-safe address instead, every coin (up to one transaction's worth), since the
 *  spend puts its key on chain, and that address takes its place (K 5d9bb760, audit 2026-12-01 M2).
 *  `fromAddress` / `fromAccountId`: the source the screen showed (a different key is refused, SOURCE_CHANGED). */
export async function compound(source, totalFeeKas = null, { fromAddress = null, fromAccountId = null, outpoints = null } = {}) {
  const from = await sourceWallet(source, { address: fromAddress, accountId: fromAccountId });
  // a Kaspa send to itself: no password, as for every Kaspa send (KaPay iOS 5848fb0)
  const pick = await maxPickAt(from.address, from.quantum ? null : outpoints);
  const pinned = !from.quantum && Array.isArray(outpoints) && outpoints.length > 0;
  let fresh = null;
  let wasPrimary = false;
  if (from.quantum) {
    wasPrimary = source.index === (await spendingState(from.accountId)).activeIndex;
    try { fresh = await claimFreshQuantumSlot(await accountSecretsById(from.accountId)); } catch { fresh = null; }
    if (!fresh?.address) throw new Error(QUANTUM_CHANGE_UNAVAILABLE);
  }
  let outcome = null;
  // consolidating spends too: the key is on chain now (the shield comes off)
  return afterSend(spendFrom(from.address, async (engine) => sendMaxKaspa({
    ...engine, rpc: await connection(),
    privateKey: from.privateKeyHex, sourceAddress: from.address, destinationAddress: fresh?.address || from.address,
    totalFeeSompi: totalFeeKas != null ? kasToSompi(String(totalFeeKas)) : null,
    selectedOutpoints: pick, redeemScript: from.redeemScript,
    // the coins the review showed, exactly: one spent meanwhile throws MAX_AMOUNT_CHANGED rather
    // than compounding fewer at the fee worked out for all of them
    expectedOutpoints: pinned ? outpoints : null,
    log: logInfo,
  }), { orphanPool: false, movesMoneyOut: false }).then(
    (result) => { outcome = result; return result; },
    async (error) => { await releaseIfNotSubmitted(from.accountId, fresh, error); throw error; },
  ), async (unknown) => {
    await noteSpend(source, from, fresh?.address || null);
    // every coin it could take moved: the new address takes the old one's place (coins past one
    // transaction's worth keep the old one shown, settleChange's own read)
    if (fresh && !unknown) await settleChange({ accountId: from.accountId, source, sourceAddress: from.address, fresh, result: { sourceEmptied: true, outpoints: outcome?.outpoints }, wasPrimary });
  });
}

// --- Multi Send (K iOS 5.6 01fb2214, 47463893 ChatService+MultiSend; K-Desktop engine/index.js sendMulti): Kaspa from
// several of your own addresses to one place, in one transaction. The plan is the engine's (planMultiSend).
// `picks`: [{ kind: "main" | "spending", index, address }], as the From list ticks them.

/** The coins changed since the Review: other addresses would pay, or Max is another amount. Nothing was sent. */
export const MULTI_CHANGED = "MULTI_CHANGED";
export const MULTI_CHANGED_MESSAGE = "What your addresses hold changed, so nothing was sent. Check the Review again.";
const pickSource = (pick) => (pick.kind === "spending" ? { kind: "spending", index: pick.index } : { kind: "main" });
/** What the picked addresses can spend now: each one's coins, held and covenant-bound ones left out. */
async function multiSendSources(picks) {
  if (!picks?.length || picks.some((pick) => !pick?.address)) throw new Error("Could not derive this spending address");
  const holds = await currentHolds();
  const response = await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses(picks.map((pick) => pick.address))));
  const usable = excludeCovenantUtxos(withoutSpentEntries(sanitizeUtxoEntries(response?.entries), holds));
  const addressOf = coinAddressFinder(await kaspa(), picks.map((pick) => pick.address));
  return picks.map((pick) => ({
    address: pick.address, isChatting: pick.kind !== "spending", isQuantum: pick.kind === "spending" && isQuantumIndex(pick.index),
    entries: usable.filter((entry) => addressOf(entry) === pick.address),
  }));
}
/** An address shaped as the fresh quantum slot the change may go to, for pricing before one is claimed. */
async function pricingQuantumAddress() {
  return (await spendingAddressRange(QUANTUM_INDEX_BASE, 1))[QUANTUM_INDEX_BASE] || null;
}

/** What the picked addresses can spend now, together (sompi). */
export async function multiSendBalance(picks) {
  return (await multiSendSources(picks)).flatMap((s) => s.entries).reduce((all, entry) => all + BigInt(entry.amount ?? 0), 0n);
}

/** The plan for the Review (`amountSompi` null is Max): what leaves each address (`leaving`), the fee, where the rest
 *  goes. Only as many of the picked addresses as the amount needs. */
export async function planMulti({ picks, recipient, amountSompi = null, extraFeeSompi = 0n }) {
  const plan = planMultiSend({
    kaspa: await kaspa(), sources: await multiSendSources(picks), amountSompi, recipientAddress: recipient, extraFeeSompi,
    freshChangeAddress: (await pricingQuantumAddress()) || recipient,
  });
  return { ...plan, leaving: multiSendLeaving(plan) };
}

/**
 * Sends it: the plan built again from the coins of this moment, refused (SEND_FEE_CHANGED) when it would pay more than
 * the Review said (`expectedFeeSompi`) or spend from other addresses (`expectedFrom`, a Set). The change goes back to the
 * last address spent from; a quantum one's to a fresh quantum slot, which takes its place. Never anything back onto a
 * quantum key this send puts on chain.
 */
export async function sendMulti({ picks, recipient, amountSompi, max = false, extraFeeSompi = 0n, expectedFeeSompi = null, expectedFrom = null }) {
  const amount = BigInt(amountSompi);
  if (amount <= 0n) throw new Error("Amount must be greater than 0.");
  const k = await kaspa();
  // every key from one account, each checked against the address the list showed
  const wallets = [];
  for (const pick of picks) wallets.push({ pick, from: await sourceWallet(pickSource(pick), { address: pick.address, accountId: wallets[0]?.from.accountId ?? null }) });
  const { accountId } = wallets[0].from;
  const walletAt = (address) => wallets.find((w) => w.pick.address === address);
  const pricing = (await pricingQuantumAddress()) || recipient;
  const primaryBefore = (await spendingState(accountId)).activeIndex;
  let plan = null;
  let used = [];
  let fresh = null;
  const holdSpent = async (keys) => {
    const spent = new Set((keys || []).map((key) => String(key).toLowerCase()));
    for (const address of used) await holdCoins(plan.coins.filter((c) => c.address === address).map((c) => outpointKeysFrom([c.entry])[0]).filter((key) => key && spent.has(key.toLowerCase())), address);
  };
  const sending = watchedSend({
    kaspa: k, withRpc, onSpent: holdSpent, onUnknown: rememberUnknownCoins, holding: () => picks.some((pick) => heldCoinCount(pick.address) > 0),
    unit: KAS_UNIT, orphanPool: false,
    start: async (engine) => {
      // Max is planned as Max, as the Review was: planned as its amount, a last coin worth less than it costs to spend
      // would be left out, and other addresses than the Review's would pay
      plan = planMultiSend({ kaspa: engine.kaspa, sources: await multiSendSources(picks), amountSompi: max ? null : amount, recipientAddress: recipient, extraFeeSompi, freshChangeAddress: pricing });
      used = [...new Set(plan.coins.map((coin) => coin.address))];
      // the Review lists who pays, and Max's amount: anything else, and it's shown again first (K audit 2026-12-17 M3)
      if ((max && plan.amount !== amount) || (expectedFrom && (expectedFrom.size !== used.length || used.some((a) => !expectedFrom.has(a))))) {
        const changed = new Error(MULTI_CHANGED_MESSAGE);
        changed.code = MULTI_CHANGED;
        throw changed;
      }
      checkFeeAgainstReview(plan.feeSompi, expectedFeeSompi);
      const to = String(recipient).toLowerCase();
      if (used.some((address) => walletAt(address).from.quantum && address.toLowerCase() === to)) {
        throw new Error("A quantum-protected address can't pay itself: this send puts its key on chain. Pick another one to send from.");
      }
      let changeAddress = plan.change > 0n ? plan.changeOwner : null;
      if (plan.changeGoesToFresh) {
        try { fresh = await claimFreshQuantumSlot(await accountSecretsById(accountId)); } catch { fresh = null; }
        if (!fresh?.address) throw new Error(QUANTUM_CHANGE_UNAVAILABLE);
        changeAddress = fresh.address;
      }
      const signers = Object.fromEntries(used.map((address) => { const { from } = walletAt(address); return [address, { privateKey: from.privateKeyHex, redeemScript: from.redeemScript || null }]; }));
      const tx = buildMultiSendTx(engine.kaspa, plan, { recipientAddress: recipient, changeAddress, signers });
      noteSubmittedTransaction(tx);
      const txid = await submitConfirmingAcceptance({
        withRpc: engine.withRpc, submit: (node, { allowOrphan = false } = {}) => node.submitTransaction({ transaction: tx, allowOrphan }),
        txid: tx.id, spends: plan.spentOutpoints, label: "Multi send broadcast", log: logInfo, escalateOrphan: false,
        marksUnknownOutcome: !used.some((address) => address.toLowerCase() === to),
      });
      return { txids: [txid], amountSompi: plan.amount, feeSompi: plan.feeSompi, used };
    },
  }).then((result) => result, async (error) => { await releaseIfNotSubmitted(accountId, fresh, error); throw error; });
  return afterSend(sending, async (unknown) => {
    for (const address of used) { const { pick, from } = walletAt(address); await noteSpend(pickSource(pick), from); }
    if (fresh) await markAddressUsed(fresh.address);
    // "Not confirmed": nothing is replaced on an outcome nobody knows; the slot stays watched
    if (unknown) return;
    await settleMultiChange({ accountId, plan, fresh, primaryBefore, spent: used.map((address) => walletAt(address).pick) });
  });
}
/** Once the node has a Multi Send (K-Desktop sendKaspaMultiNow): a fresh slot takes the place of the quantum address its
 *  change came from, and the primary never stays on a quantum address it emptied, whose key is now on chain. */
async function settleMultiChange({ accountId, plan, fresh, primaryBefore, spent }) {
  const owner = spent.find((pick) => pick.address === plan.changeOwner) || null;
  if (fresh) {
    if (owner?.kind === "spending") {
      await settleChange({ accountId, source: pickSource(owner), sourceAddress: owner.address, fresh, result: { sourceEmptied: true, spentOutpoints: plan.spentOutpoints }, wasPrimary: owner.index === primaryBefore });
    } else {
      await withSpendingLock(accountId, async () => writeSpendingState(accountId, showSlotPatch(await spendingState(accountId), fresh.index)));
    }
  }
  const emptiedPrimary = spent.some((pick) => pick.kind === "spending" && isQuantumIndex(pick.index) && pick.index === primaryBefore && pick !== owner);
  if (!emptiedPrimary) return;
  const next = fresh ? fresh.index : owner?.kind === "spending" ? owner.index : null;
  if (next == null) return;
  await withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    // moved by hand meanwhile: theirs stands
    if (state.activeIndex !== primaryBefore) return state;
    return writeSpendingState(accountId, { activeIndex: next, ...boundPatchFor(next, state), hidden: state.hidden.filter((i) => i !== next) });
  });
}

// --- Slow sends (K iOS 5.6 47463893, K-Desktop engine/index.js slowSend*): a payment out and not in a block yet, and
// its fee raised with the same coins. slow-sends.js keeps the list; shared/engine/slow-sends.js does the math.

/** The transaction a send from this page put out with this id, as plain data, or null. */
export function slowSendSnapshot(txid) { return submittedTransactionSnapshot(txid); }

/** Where a waiting payment is, as far as the network can say: `{ landed: txid }` once one of its tries is in a
 *  block, "waiting" while a node holds one, else "unknown". */
export async function slowSendLook(item, { now = Date.now() } = {}) {
  const node = namesNodeMethods();
  const ids = [...new Set((item?.txIds || []).map((id) => String(id).toLowerCase()))];
  for (const id of [...ids].reverse()) {
    const entry = await node.getMempoolEntry(id);
    if (entry && entry.isOrphan !== true) return "waiting";
  }
  const k = await kaspa();
  const addresses = [...new Set((item?.outputs || []).map((output) => slowSendOutputAddress(k, output)).filter(Boolean))];
  if (addresses.length) {
    try {
      const coins = await node.getUtxosWithCovenants(addresses, { includeJustSpent: true });
      const hit = coins.find((coin) => BigInt(coin.blockDaaScore ?? 0) > 0n && ids.includes(String(coin.outpoint?.transactionId || "").toLowerCase()));
      if (hit) return { landed: String(hit.outpoint.transactionId).toLowerCase() };
    } catch { /* unread: asked the other way below */ }
  }
  // paid, and its outputs spent again already: the REST server says whether it was accepted
  if (now - Number(item?.startedAt || now) > 30_000) {
    for (const id of ids) if (await isTransactionKnown({ withRpc, txid: id, afterRejection: true })) return { landed: id };
  }
  return "unknown";
}

/** Whether every coin a waiting payment spends is still unspent (true), any isn't (false), or nobody answered (null). */
export async function slowSendCoinsThere(item) {
  try {
    const listed = await namesNodeMethods().getUtxosWithCovenants([...new Set((item?.coins || []).map((coin) => coin.address))], { includeJustSpent: true });
    const there = new Set(listed.map((coin) => `${String(coin.outpoint?.transactionId || "").toLowerCase()}:${coin.outpoint?.index}`));
    return (item?.coins || []).every((coin) => there.has(`${String(coin.txId).toLowerCase()}:${coin.index}`));
  } catch { return null; }
}

/** A waiting payment's coins stay out of every pick, in every window, for as long as it waits. */
export async function holdSlowSendCoins(item) {
  const byAddress = new Map();
  for (const coin of item?.coins || []) byAddress.set(coin.address, [...(byAddress.get(coin.address) || []), `${String(coin.txId).toLowerCase()}:${coin.index}`]);
  for (const [address, keys] of byAddress) await holdCoins(keys, address);
}
/** One the network dropped: its coins are free again in every window, and lead the next pick, so a resend can't pay
 *  twice (a hold left behind would have it pick other coins). */
export async function releaseSlowSendCoins(keys) {
  const at = Date.now();
  const update = async () => {
    const released = Object.fromEntries(Object.entries((await getSession(RELEASED_COINS_KEY)) || {}).filter(([, when]) => at - Number(when) < 2 * SPENT_COIN_HOLD_MS));
    for (const key of keys || []) released[String(key).toLowerCase()] = at;
    await setSession(RELEASED_COINS_KEY, released);
    spentCoins = await dropReleased(mergeHolds(spentCoins, await getSession(SPENT_COINS_KEY)));
    await setSession(SPENT_COINS_KEY, spentCoins);
  };
  const locks = globalThis.navigator?.locks;
  await (locks?.request ? locks.request(COIN_HOLDS_LOCK, update) : update());
  releaseSpentOutpoints(keys);
}
export { rememberUnknownCoins };

/** The network's own fee estimate ({ priority, normal }, each { feerate, seconds }). */
export function feeEstimate() { return namesNodeMethods().getFeeEstimate(); }

/**
 * The same payment, same coins, at `outputs` (slowSendOutputsAtFee), signed and sent in the waiting one's place
 * (submitTransactionReplacement). Each coin signs with its own address's key, checked against that address. Returns the
 * new id; throws when the node refused it, `answerLost` (with `txid`) when nobody can say whether it took it.
 * `onSigned(txid)` runs before anything is sent: the popup can close before the node answers.
 */
export async function raiseSlowSend({ item, outputs, onSigned = null }) {
  const signers = {};
  let accountId = null;
  for (const coin of item?.coins || []) {
    if (signers[coin.address]) continue;
    let from;
    try {
      from = await sourceWallet(coin.spendingIndex == null ? { kind: "main" } : { kind: "spending", index: coin.spendingIndex }, { address: coin.address, accountId });
    } catch (error) {
      if (error?.code === SOURCE_CHANGED) throw slowSendFailure("gone");
      throw error;
    }
    accountId = from.accountId;
    signers[coin.address] = { privateKey: from.privateKeyHex, redeemScript: from.redeemScript || null };
  }
  const tx = buildRaisedSlowSend(await kaspa(), item, outputs, signers);
  const txid = String(tx.id).toLowerCase();
  const node = await connection();
  noteSubmittedTransaction(tx);
  onSigned?.(txid);
  try {
    if (typeof node?.submitTransactionReplacement !== "function") throw new Error("This node can't raise a fee.");
    let timer = null;
    try {
      await Promise.race([
        node.submitTransactionReplacement({ transaction: tx }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Raise the fee timed out")), 20_000); }),
      ]);
    } finally { clearTimeout(timer); }
    return txid;
  } catch (thrown) {
    const error = asConnectionLoss(thrown);
    const lost = isRpcConnectionError(error);
    if (await isTransactionKnown({ withRpc, txid, afterRejection: !lost })) return txid;
    if (lost) { error.answerLost = true; error.txid = txid; }
    throw error;
  }
}

/** The source's private key as hex - for the reveal screen, behind the password. `fromAddress`:
 *  the address the screen is for; another account's key is never handed out under it. */
export async function privateKeyHex(source, { fromAddress = null } = {}) {
  return (await sourceWallet(source, { address: fromAddress })).privateKeyHex;
}

/** The source's public key (compressed, hex). */
export async function publicKeyHex(source, { fromAddress = null } = {}) {
  const from = await sourceWallet(source, { address: fromAddress });
  const k = await kaspa();
  return String(new k.PrivateKey(from.privateKeyHex).toPublicKey().toString());
}

// --- History ------------------------------------------------------------------------------

function restBase() {
  const configured = String(getEndpoint("kaspaApi") || "").replace(/\/+$/, "");
  // Testnet reads api-tn10 (iOS a67a1c2) - also while the shared endpoint defaults still say mainnet.
  if (IS_TESTNET && (!configured || configured === MAINNET_REST)) return TESTNET_REST;
  return configured || MAINNET_REST;
}

/**
 * Up to 200 transactions touching `address`, newest first - iOS fetchFullTransactionsResult
 * (one page of 200, retried at 0 / 0.6 / 2 / 5 s on HTTP 429 or 5xx only). Returns
 * { txs, complete }: complete is false when the page could not be fetched.
 * Each tx: { txid, time (ms), direction: "out" | "in" | null, amountSompi, feeSompi, paidTo: [{ address, sompi }] }.
 */
/** The address's last `limit` transactions as the REST API sends them (inputs with their
 *  previous-outpoint address, outputs, block_time, transaction_id), or null when they can't be
 *  read - for the bell's received-Kaspa check (iOS AddressActivityNotifier catch-up). */
export async function recentTransactions(address, limit = 10) {
  const url = `${restBase()}/addresses/${encodeURIComponent(address)}/full-transactions?limit=${limit}&offset=0&resolve_previous_outpoints=light`;
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    const txs = await response.json().catch(() => null);
    return Array.isArray(txs) ? txs : null;
  } catch {
    return null;
  }
}

// Until when each server has asked everyone here to wait (429 with Retry-After): its allowance is the whole internet
// connection's (K iOS 9eb1c52b). A page waits for it, 90 s at most in all.
const limitedUntil = new Map();
const LONGEST_LIMIT_WAIT_MS = 90_000;
function noteLimit(response, base) {
  const seconds = Number(String(response?.headers?.get?.("Retry-After") ?? "").trim());
  if (Number.isFinite(seconds) && seconds > 0) limitedUntil.set(base, Date.now() + Math.min(seconds, 600) * 1000);
}

/** An address's history, newest first: up to `limit` transactions (200, the most K reads). */
export async function history(address, { limit = 200 } = {}) {
  const base = restBase();
  const giveUpAt = Date.now() + LONGEST_LIMIT_WAIT_MS;
  const url = `${restBase()}/addresses/${encodeURIComponent(address)}/full-transactions?limit=${limit}&offset=0&resolve_previous_outpoints=light`;
  for (let delay of [0, 600, 2000, 5000]) {
    const left = (limitedUntil.get(base) || 0) - Date.now();
    if (left > 0) {
      // a little apart, so everything that waited doesn't ask in the same instant
      delay = Math.max(delay, left + 200 + Math.random() * 1300);
      if (Date.now() + delay > giveUpAt) break;
    }
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    let response;
    try {
      response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
    } catch {
      continue;
    }
    if (response.ok) {
      const txs = await response.json().catch(() => null);
      if (!Array.isArray(txs)) return { txs: [], complete: false };
      // a block reward the chain never accepted paid nothing: not history (iOS d194a38)
      // `fetched`: how many the server returned, before that filter (a short page is the end)
      return { txs: txs.filter(transactionBelongsInHistory).map((tx) => describeTransaction(tx, address)), complete: true, fetched: txs.length };
    }
    if (response.status === 429) noteLimit(response, base);
    if (response.status !== 429 && response.status < 500) break;
  }
  return { txs: [], complete: false };
}

// The last complete history read for each address while this page is open (K iOS 9e6d97bf
// AddressHistoryMemory, owner 2026-11-30: history took long to show), so reopening an address's
// history draws it at once and reads again underneath. Memory only, the last 12 addresses.
const HISTORY_MEMORY_LIMIT = 12;
const historyMemory = new Map();
/** The newest transactions an address's history shows first when it has nothing to show yet. */
export const HISTORY_FIRST_PAGE = 25;

/** The last complete history read for `address` on this page, or null. */
export function rememberedHistory(address) {
  return historyMemory.get(String(address || "").toLowerCase()) || null;
}

function rememberHistory(address, result) {
  const key = String(address || "").toLowerCase();
  historyMemory.delete(key);
  historyMemory.set(key, result);
  while (historyMemory.size > HISTORY_MEMORY_LIMIT) historyMemory.delete(historyMemory.keys().next().value);
}

/**
 * An address's history as K iOS 9e6d97bf reads it: with nothing on screen (`shown` false), the
 * newest 25 first, handed to `onFirst` as soon as they're in (a short list is the whole history),
 * then up to 200. A complete read is remembered (rememberedHistory). Resolves the full read, or
 * null when it failed with nothing (the first 25 failing ends it there): the caller keeps what it
 * shows, marked incomplete.
 */
export async function readHistory(address, { shown = false, onFirst = () => {} } = {}) {
  if (!shown) {
    const first = await history(address, { limit: HISTORY_FIRST_PAGE });
    if (first.complete && first.fetched < HISTORY_FIRST_PAGE) {
      rememberHistory(address, first);
      return first;
    }
    // failed with nothing: said now, not after the long read's own retries too (K iOS ad477625);
    // Try Again reads again
    if (!first.complete && !first.txs.length) return null;
    if (first.txs.length) onFirst({ txs: first.txs, complete: true });
  }
  const result = await history(address);
  if (result.complete) { rememberHistory(address, result); return result; }
  return result.txs.length ? result : null;
}

// iOS KaspaFullTransactionResponse.direction(for:) and feeText(): outgoing when this address
// paid in and some output goes elsewhere (amount = the smallest such output); incoming when it
// only receives (amount = everything paid to it); otherwise no direction ("Transaction").
function describeTransaction(tx, address) {
  const inputs = tx.inputs || [];
  const outputs = tx.outputs || [];
  const isSender = inputs.some((input) => input.previous_outpoint_address === address);
  const toOthers = outputs.filter((o) => o.script_public_key_address && o.script_public_key_address !== address).map((o) => BigInt(o.amount || 0));
  const toUs = outputs.filter((o) => o.script_public_key_address === address).reduce((sum, o) => sum + BigInt(o.amount || 0), 0n);
  let direction = null;
  let amountSompi = null;
  if (isSender && toOthers.length) {
    direction = "out";
    amountSompi = toOthers.reduce((min, v) => (v < min ? v : min));
  } else if (!isSender && toUs > 0n) {
    direction = "in";
    amountSompi = toUs;
  }
  let feeSompi = null;
  if (inputs.length && inputs.every((input) => input.previous_outpoint_amount != null)) {
    const totalIn = inputs.reduce((sum, input) => sum + BigInt(input.previous_outpoint_amount), 0n);
    const totalOut = outputs.reduce((sum, o) => sum + BigInt(o.amount || 0), 0n);
    if (totalIn >= totalOut) feeSompi = totalIn - totalOut;
  }
  // where each output went, so a history row can tell change to your own addresses apart (K iOS b0f0a4e6)
  const paidTo = outputs
    .filter((o) => o.script_public_key_address)
    .map((o) => ({ address: o.script_public_key_address, sompi: BigInt(o.amount || 0) }));
  // who paid in and what each output got, so a row can count only what left this wallet
  // (shared/engine/history-amounts.js ownHistoryAmount, K iOS 961fc05a)
  const flows = {
    inputs: inputs.map((input) => ({ previous_outpoint_address: input.previous_outpoint_address || "", previous_outpoint_amount: input.previous_outpoint_amount ?? null })),
    outputs: outputs.map((o) => ({ script_public_key_address: o.script_public_key_address || "", amount: o.amount ?? 0 })),
  };
  return { txid: tx.transaction_id, time: Number(tx.block_time || 0), direction, amountSompi, feeSompi, paidTo, flows };
}

// --- UTXO labels (iOS setSpendingUtxoLabel: per address, keyed "txid:index") -----------------

function utxoLabelsKey(address) { return `kachat.utxoLabels.${address}`; }

/** The coin-label keys of `addresses` on both networks. */
export function utxoLabelKeysFor(addresses) {
  const keys = [];
  for (const address of addresses || []) {
    for (const hrp of ["kaspa", "kaspatest"]) {
      try { keys.push(utxoLabelsKey(reencodeAddress(String(address), hrp))); } catch { /* not an address */ }
    }
  }
  return [...new Set(keys)];
}

export async function utxoLabels(address) {
  return (await getLocal(utxoLabelsKey(address))) || {};
}

// --- Cold Storage's leftovers ------------------------------------------------------------------
// Cold Storage is in the K app since 2026-12-07 (owner): the watch-only KasSigner accounts saved
// here, every wallet account's on both networks, are deleted once - the lists, their last balances,
// their quantum addresses' marks, and the coin labels of every address they watched (0 to each
// account's maxAddressIndex, and its quantum ones). Their Kaspa stays on the KasSigner.
const COLD_STORAGE_KEY = /^kachat\.(cold|coldBalances|coldQuantumMarks)\.[^.]+(\.testnet)?$/;
const COLD_STORAGE_REMOVED_KEY = "kachat.coldStorageRemoved";

/** Deletes what Cold Storage saved, once; true when there was nothing left to delete. */
export async function removeColdStorageData() {
  if (await getLocal(COLD_STORAGE_REMOVED_KEY)) return true;
  let all = {};
  try { all = (await localArea?.get(null)) || {}; } catch { return false; }
  const keys = Object.keys(all).filter((key) => COLD_STORAGE_KEY.test(key));
  const addresses = [];
  let unread = false;
  for (const key of keys) {
    if (!/^kachat\.cold\./.test(key) || !Array.isArray(all[key])) continue;
    for (const account of all[key]) {
      const kpub = String(account?.kpub || "").trim();
      if (kpub) {
        try { addresses.push(...(await kpubAddresses(kpub, 0, Math.max(0, Number.parseInt(account.maxAddressIndex, 10) || 0) + 1))); } catch { unread = true; }
      }
      for (const q of Array.isArray(account?.quantumAddresses) ? account.quantumAddresses : []) if (q?.address) addresses.push(q.address);
    }
  }
  // an address that couldn't be worked out now (the Kaspa module not loaded): nothing is deleted,
  // and the next open tries again, so no coin label is left behind
  if (unread) return false;
  // a spending or chatting address of a wallet account here keeps its labels
  const own = new Set();
  for (const [key, value] of Object.entries(all)) {
    if (!/^kachat\.addresses\./.test(key) || !value) continue;
    for (const address of [value.main, ...Object.values(value.spending || {})]) if (address) own.add(String(address).toLowerCase());
  }
  const labels = utxoLabelKeysFor(addresses.filter((address) => !own.has(String(address).toLowerCase())))
    .flatMap((key) => [key, key.toLowerCase()]);
  await removeLocal([...new Set([...keys, ...labels])]);
  await setLocal(COLD_STORAGE_REMOVED_KEY, true);
  return keys.length === 0;
}

export async function setUtxoLabel(address, outpointKey, label) {
  const labels = await utxoLabels(address);
  const clean = String(label || "").trim();
  if (clean) labels[outpointKey] = clean; else delete labels[outpointKey];
  await setLocal(utxoLabelsKey(address), labels);
  return labels;
}

// Which addresses were ever used, in bulk: POST /addresses/active (iOS AddressActivityService). Mainnet's server counts
// every address against an allowance the whole internet connection shares (3,000, filling back up at about 2 a second),
// so 100 at a time, one request after another, and never twice about one it answered for (K iOS 9eb1c52b, 38e3570e).
// Testnet's is only slow.
const ACTIVITY_BATCH = IS_TESTNET ? 250 : 100;
const ACTIVITY_AT_ONCE = IS_TESTNET ? 2 : 1;
const ACTIVITY_TIMEOUT_MS = IS_TESTNET ? 45_000 : 20_000;

/** The used ones of `addresses`, as address -> when it was last used (0 when the server doesn't say). Null when the
 *  server couldn't answer for all of them: that never means "unused". */
export async function addressesLastUsed(addresses, { timeoutMs = ACTIVITY_TIMEOUT_MS } = {}) {
  const batches = [];
  for (let i = 0; i < addresses.length; i += ACTIVITY_BATCH) batches.push(addresses.slice(i, i + ACTIVITY_BATCH));
  const out = new Map();
  for (let i = 0; i < batches.length; i += ACTIVITY_AT_ONCE) {
    const results = await Promise.all(batches.slice(i, i + ACTIVITY_AT_ONCE).map((batch) => activityOf(batch, timeoutMs).catch(() => null)));
    if (results.some((rows) => !Array.isArray(rows))) return null;
    for (const rows of results) for (const row of rows) if (row?.active) out.set(String(row.address), Number(row.lastTxBlockTime) || 0);
  }
  return out;
}
async function activityOf(addresses, timeoutMs) {
  const response = await fetch(`${restBase()}/addresses/active`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ addresses }),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  return response.ok ? response.json() : null;
}

/** `everUsed(addresses, accountId)` -> `{ used: Set, isFromMemory }`, or null when it couldn't be asked. What the server
 *  said is kept with the account and goes with it (account-scope.js). */
export const everUsedAddresses = createAddressActivityMemory({
  ask: (addresses) => addressesLastUsed(addresses),
  store: {
    get: (accountId) => localStorage.getItem(netKey(activityKey(accountId))),
    set: (accountId, text) => localStorage.setItem(netKey(activityKey(accountId)), text),
  },
  batchSize: () => ACTIVITY_BATCH * ACTIVITY_AT_ONCE,
  oneAtATime: () => !IS_TESTNET,
});

const USED_KEY = netKey("kachat.usedAddresses");

/**
 * Has this address ever appeared on chain? iOS spendingAddressUsedState: the REST
 * transactions-count. A "used" answer is remembered for good; null means the probe failed.
 */
const sessionUnused = new Set();

/** This address has been used, as this wallet knows first hand (iOS markSpendingAddressUsed): the
 *  session's "never used" answer for it is out of date. */
async function markAddressUsed(address) {
  if (!address) return;
  sessionUnused.delete(address);
  const used = new Set((await getLocal(USED_KEY)) || []);
  if (used.has(address)) return;
  used.add(address);
  await setLocal(USED_KEY, [...used]);
}

/** What is known without asking: true (used, remembered for good), false (unused this session), or null. */
export async function knownUsedState(address) {
  if (new Set((await getLocal(USED_KEY)) || []).has(address)) return true;
  return sessionUnused.has(address) ? false : null;
}

/** A deleted account's addresses leave the "used" lists of both networks, except `keep` (addresses
 *  another account still lists: the same words saved twice share them). */
export async function forgetUsedAddresses(addresses, keep = []) {
  const kept = new Set(keep.filter(Boolean).map((a) => String(a).toLowerCase()));
  const gone = new Set(addresses.filter(Boolean).map((a) => String(a).toLowerCase()).filter((a) => !kept.has(a)));
  if (!gone.size) return;
  for (const key of ["kachat.usedAddresses", "kachat.usedAddresses.testnet"]) {
    const list = (await getLocal(key)) || [];
    const left = list.filter((address) => !gone.has(String(address).toLowerCase()));
    if (left.length !== list.length) await setLocal(key, left);
  }
}

/** Every address remembered as used (for good). */
export async function knownUsedAddresses() {
  return (await getLocal(USED_KEY)) || [];
}

export async function addressUsed(address) {
  const used = new Set((await getLocal(USED_KEY)) || []);
  if (used.has(address)) return true;
  try {
    const response = await fetch(`${restBase()}/addresses/${encodeURIComponent(address)}/transactions-count`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const json = await response.json();
    // an answer without a count (an error body, another server's shape) is no answer: a failed
    // lookup never counts as fresh (audit 2026-11-29 #4)
    const total = Number(json?.total);
    if (json?.total == null || !Number.isFinite(total)) return null;
    const isUsed = total > 0;
    if (isUsed) { used.add(address); await setLocal(USED_KEY, [...used]); } else sessionUnused.add(address);
    return isUsed;
  } catch {
    return null;
  }
}

// --- Spending addresses -------------------------------------------------------------------

async function cacheSpendingAddress(accountId, index, address) {
  if (!(await accountStillExists(accountId))) return;
  const cached = (await cachedAddresses(accountId)) || { accountId, main: null, spending: {} };
  cached.spending = { ...(cached.spending || {}), [index]: address };
  await setLocal(addressCacheKey(accountId), cached);
}

/** Addresses for a run of spending indexes, deriving the seed only once for the whole run (a run
 *  from QUANTUM_INDEX_BASE up is the quantum-safe chain, engine deriveSpendingAddressRange). */
export async function spendingAddressRange(start, count, account = null) {
  const secrets = account || (await activeAccountSecrets());
  const k = await kaspa();
  const result = {};
  for (const { index, address } of deriveSpendingAddressRange(k, secrets.mnemonic, secrets.passphrase, { start, count })) result[index] = address;
  return result;
}

/** Addresses for any public indexes, both chains (each chain's run derived once). */
async function spendingAddressesAt(indexes, account = null) {
  const secrets = account || (await activeAccountSecrets());
  const legacy = indexes.filter((i) => !isQuantumIndex(i));
  const quantum = indexes.filter((i) => isQuantumIndex(i));
  const out = {};
  if (legacy.length) Object.assign(out, await spendingAddressRange(Math.min(...legacy), Math.max(...legacy) - Math.min(...legacy) + 1, secrets));
  if (quantum.length) Object.assign(out, await spendingAddressRange(Math.min(...quantum), Math.max(...quantum) - Math.min(...quantum) + 1, secrets));
  const wanted = new Set(indexes);
  for (const key of Object.keys(out)) if (!wanted.has(Number(key))) delete out[key];
  return out;
}

/** Every revealed spending address of the active account, with balances (one node call). */
export async function spendingList() {
  const account = await activeAccountSecrets();
  let state = await spendingState(account.id);
  const cached = (await cachedAddresses(account.id))?.spending || {};
  const indexes = revealedSpendingIndices(state);
  const missing = indexes.filter((index) => !cached[index]);
  let addresses = { ...cached };
  if (missing.length) {
    addresses = { ...addresses, ...(await spendingAddressesAt(missing, account)) };
    const all = (await cachedAddresses(account.id)) || { accountId: account.id, main: null };
    await setLocal(addressCacheKey(account.id), { ...all, accountId: account.id, spending: addresses });
  }
  let balancesByAddress;
  let live = true;
  try {
    balancesByAddress = await balancesFor(indexes.map((i) => addresses[i]));
    noteBalances(account.id, { spending: Object.fromEntries(indexes.map((i) => [i, balancesByAddress[addresses[i]] ?? 0n])) });
    // A receive address waiting for its first payment comes back once it holds Kaspa (K 09c9e601),
    // from live figures only
    const released = await releaseFundedWaitingSlots(account.id, (i) => (addresses[i] && addresses[i] in balancesByAddress ? balancesByAddress[addresses[i]] : null));
    if (released.length) state = await spendingState(account.id);
  } catch (error) {
    // A failed read isn't an empty address: the last figures known, which also keeps a funded
    // address in the From lists (KaPay iOS 2da5f4b). With none, it's said to have failed. An
    // address with no figure kept is unknown (null, "--"), never 0 (K e0ecf6ec, K-Desktop caf31b5 /
    // 53c3faa: a failed balance read is never kept as 0).
    const known = await cachedBalances(account.id);
    if (!known) throw error;
    live = false;
    balancesByAddress = Object.fromEntries(indexes.map((i) => [addresses[i], known.spending[i] ?? null]));
  }
  return {
    accountId: account.id,
    state,
    // whether the balances were read just now, not the last ones known
    live,
    rows: indexes.map((index) => ({
      index,
      address: addresses[index],
      label: labelFor(state, index),
      customLabel: customLabel(state, index),
      hidden: state.hidden.includes(index),
      primary: index === state.activeIndex,
      // null while unknown (the read failed and nothing was kept for it)
      balanceSompi: balancesByAddress[addresses[index]] ?? null,
      // quantum-safe (KIP-22): the shield, off once the address has spent (its key is public)
      quantum: isQuantumIndex(index),
      spent: isQuantumIndex(index) && state.qSpent.includes(String(addresses[index] || "").toLowerCase()),
    })),
  };
}

// Whether a quantum-safe address has ever SPENT - the one event that puts its key on chain
// (receiving reveals nothing; iOS ChatService.quantumAddressSpentState). true is remembered for
// good; false = no spend in its whole history (reused for 10 minutes, K iOS ad477625: screens ask
// on every load, and K's own spends are marked at broadcast, so only a spend made elsewhere waits);
// null = the history can't be read now.
export const QUANTUM_UNSPENT_REUSE_MS = 10 * 60_000;
const quantumUnspentSeenAt = new Map();
export async function quantumSpentState(address, accountId = null) {
  // marks go to the account whose row was probed (IOS-109), not whichever is active when it answers
  const account = accountId ? { id: accountId } : await activeAccountSecrets();
  const lowered = String(address || "").toLowerCase();
  if (!lowered) return null;
  if ((await spendingState(account.id)).qSpent.includes(lowered)) return true;
  if (Date.now() - (quantumUnspentSeenAt.get(lowered) || 0) < QUANTUM_UNSPENT_REUSE_MS) return false;
  // the whole history, page by page, until a spend is found (iOS da2c8e2 / IOS-105): an unreadable
  // page, or a history deeper than 10,000, answers unknown - never "not spent"
  const PAGE = 500;
  try {
    for (let offset = 0; offset < 10_000; offset += PAGE) {
      const url = `${restBase()}/addresses/${encodeURIComponent(address)}/full-transactions?limit=${PAGE}&offset=${offset}&resolve_previous_outpoints=light`;
      const response = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) return null;
      const txs = await response.json();
      if (!Array.isArray(txs)) return null;
      if (txs.some((tx) => (tx?.inputs || []).some((input) => String(input?.previous_outpoint_address || "").toLowerCase() === lowered))) {
        await markQuantumSpent(account.id, address);
        return true;
      }
      if (txs.length < PAGE) {
        quantumUnspentSeenAt.set(lowered, Date.now());
        return false;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** The address's own label, or "" - iOS SpendingAddressEntry.label. */
export function customLabel(state, index) {
  return String(state.labels?.[index] ?? state.labels?.[String(index)] ?? "").trim();
}

/** iOS displayLabel: the label you gave it, else "Address #<n>" - numbered on its own chain, so a
 *  quantum-safe slot is "Address #0" again and the shield tells them apart (iOS e001786). */
export function labelFor(state, index) {
  return customLabel(state, index) || spendingIndexTitle(index);
}

/** Balances for many addresses in one node call: { address: sompi }. */
export async function balancesFor(addresses) {
  const list = addresses.filter(Boolean);
  if (!list.length) return {};
  const out = {};
  for (const address of list) out[address] = 0n;
  const k = await kaspa();
  for (let i = 0; i < list.length; i += 50) {
    const chunk = list.slice(i, i + 50);
    const response = await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses(chunk)));
    // a coin a node lists without its address is matched by its script (K iOS 03fbc59c)
    const addressOf = coinAddressFinder(k, chunk);
    for (const entry of response?.entries || []) {
      const owner = addressOf(entry);
      if (owner in out) out[owner] += BigInt(entry?.amount ?? 0);
    }
  }
  return out;
}

/**
 * Delete Account's Total Balance (K iOS 1c54aa68 DeleteAccountSheet.readBalance): what the account's
 * chatting address and every spending address derived for it hold, on this network, so what's on it
 * is seen before it goes. No key needed (a signed-out account works too). From a node, else the REST
 * API, 35 s at most; an empty answer only the REST API gave is null ("Couldn't check"), never 0 KAS.
 * Resolves to sompi, or null.
 */
export async function accountTotalSompi(accountId, mainAddress = null) {
  const seen = new Set();
  const addresses = [];
  const add = (value) => {
    const address = String(value || "").trim().toLowerCase();
    if (!address.startsWith(ADDRESS_PREFIX) || seen.has(address)) return;
    seen.add(address);
    addresses.push(address);
  };
  const cached = await cachedAddresses(accountId).catch(() => null);
  // this network's: an account saved on the other one is read at its address here (K iOS 1c54aa68 D1)
  add(mainAddress);
  if (mainAddress) add(toActiveNetworkAddress(String(mainAddress)));
  add(cached?.main);
  for (const address of Object.values(cached?.spending || {})) add(address);
  if (!addresses.length) return null;
  const within = (promise, ms) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), ms); })])
      .finally(() => clearTimeout(timer));
  };
  const fromNode = async () => Object.values(await balancesFor(addresses)).reduce((sum, sompi) => sum + sompi, 0n);
  const fromRest = async () => {
    if (addresses.length > 200) throw new Error("too many to read one by one");
    let total = 0n;
    for (const address of addresses) {
      const response = await fetch(`${restBase()}/addresses/${encodeURIComponent(address)}/balance`, { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!response.ok) throw new Error(`REST ${response.status}`);
      total += BigInt((await response.json())?.balance ?? 0);
    }
    // the REST API alone saying "nothing" says nothing
    if (total === 0n) throw new Error("No Kaspa node answered");
    return total;
  };
  const started = Date.now();
  try { return await within(fromNode(), 20_000); } catch { /* the REST API next */ }
  try { return await within(fromRest(), Math.max(1_000, 35_000 - (Date.now() - started))); } catch { return null; }
}

async function activeState() {
  const account = await activeAccountSecrets();
  return { account, state: await spendingState(account.id) };
}

/** activeState for a change you make on a screen (rename, hide, primary, reveal): refused when
 *  another window made a different account active since this one showed its own (audit
 *  2026-11-13), so it never lands on an account you aren't looking at. */
async function editableState() {
  const got = await activeState();
  const shownId = shownAccount().id;
  if (shownId && got.account.id !== shownId) throw new Error(SWITCHED_ELSEWHERE);
  return got;
}

/** Address Visibility's Hide All (iOS 245a5d2): every spending address hidden - the list starts
 *  over with only the chatting address. */
export async function hideAllSpending(keep = new Set()) {
  const { account, state } = await editableState();
  // `keep`: the addresses Manage kUSDT lists stay (K-Desktop hideAllKeepingListed, §11)
  // hidden by hand now: none comes back by itself when paid (K 09c9e601); they stay handed out
  return saveSpendingState(account.id, { hidden: revealedSpendingIndices(state).filter((i) => !keep.has(Number(i))), receiveWaiting: [], autoHidden: [] });
}

/** Once per account (K 46bde0ad hideEmptyUsedAddressesOnce, owner 2026-12-01): the empty, used
 *  addresses K listed by itself are hidden, except the primary and `keep` (what Manage kUSDT lists,
 *  addresses holding a .kachat name). `rows`: the live list with each address's use; while any shown
 *  one's use or balance is unknown nothing is done, for a later load. Address Visibility brings any
 *  back. -> whether it hid something. */
export async function tidyEmptyUsedOnce(accountId, rows, keep = new Set()) {
  return withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    if (state.tidied || !(await accountStillExists(accountId))) return false;
    const now = rows.map((row) => ({ ...row, hidden: state.hidden.includes(row.index) }));
    const targets = emptyUsedTidyTargets(now, new Set([...keep, state.activeIndex]));
    if (!targets) return false;
    await writeSpendingState(accountId, { tidied: true, hidden: [...state.hidden, ...targets] });
    return targets.length > 0;
  });
}

// --- Manage Addresses starts with just the Chatting Address (K iOS 5.6 47463893 hideFirstAddressOnce, owner 2026-12-17;
// K-Desktop f960e87): the regular chain always covers its first slot, so every account listed one nobody had added.

/** An account made in this browser: nobody has ever seen its Address #1. */
export async function noteMadeHere(accountId) {
  if (accountId) await saveSpendingState(accountId, { madeHere: true });
}
/** Address #1 hidden by K and never seen, on an account made here: the first regular address it gives out. */
export function isUnseenFirst(state) { return state.madeHere && state.autoHidden.includes(0) && state.hidden.includes(0); }
/** Once per account: Address #1 off the list until it holds something. Hidden by K, not the person, so Kaspa or a
 *  username on it brings it back by itself. Left alone once it's been used, named, or holds Kaspa. */
export async function hideFirstAddressOnce(accountId) {
  if (!accountId || (await spendingState(accountId)).firstHidden) return false;
  const address = (await cachedAddresses(accountId))?.spending?.[0] || null;
  const held = (await cachedBalances(accountId))?.spending?.[0] ?? 0n;
  const used = address ? (await knownUsedState(address)) === true : false;
  return withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    if (state.firstHidden) return false;
    const leave = state.hidden.includes(0) || state.labels?.[0] || used || held > 0n || Boolean(kusdtIndicesFor(accountId)?.has(0));
    await writeSpendingState(accountId, leave ? { firstHidden: true } : { firstHidden: true, hidden: [...state.hidden, 0], autoHidden: [...state.autoHidden, 0] });
    return !leave;
  });
}

/** Hides these addresses of `accountId` at once (Manage Addresses' Hide Empty Used Addresses, K iOS 5.6
 *  01fb2214), never the primary. False when the account is gone. */
export async function hideSpendingIndices(accountId, indices) {
  return withSpendingLock(accountId, async () => {
    if (!(await accountStillExists(accountId))) return false;
    const state = await spendingState(accountId);
    const adding = (indices || []).map(Number).filter((i) => Number.isInteger(i) && i !== state.activeIndex);
    await writeSpendingState(accountId, { hidden: [...new Set([...state.hidden, ...adding])] });
    return true;
  });
}

export async function setSpendingHidden(index, hidden, accountId = null) {
  const { account, state } = accountId ? { account: { id: accountId }, state: await spendingState(accountId) } : await editableState();
  // every address toggles both ways, funded ones too (iOS 245a5d2); totals count hidden ones
  const set = new Set(state.hidden);
  if (hidden) set.add(index); else set.delete(index);
  // hidden or shown by hand: no longer one waiting for its first payment (K 09c9e601)
  return saveSpendingState(account.id, { hidden: [...set], receiveWaiting: state.receiveWaiting.filter((i) => i !== Number(index)), autoHidden: state.autoHidden.filter((i) => i !== Number(index)) });
}

export async function setSpendingLabel(index, label) {
  const { account, state } = await editableState();
  const labels = { ...state.labels };
  const clean = String(label || "").trim();
  if (clean) labels[index] = clean; else delete labels[index];
  return saveSpendingState(account.id, { labels });
}

export async function setPrimarySpending(index) {
  const { account, state } = await editableState();
  const hidden = state.hidden.filter((i) => i !== index);
  return saveSpendingState(account.id, { activeIndex: index, ...boundPatchFor(index, state), hidden });
}

/**
 * iOS "Generate New Spending Address" (ManageAddressesView.generateNew): a hidden address that
 * is not the primary, holds nothing and was never used is recycled, lowest index first - one
 * whose used-state is unknown gets one transactions-count probe, all probes sharing a 2 s
 * budget; when the budget runs out (or a probe fails) the chain extends by one instead.
 */
/** The next never-revealed spending address (the slot after the last one) - shown, not reserved
 *  (iOS spendingAddress(at: maxSpendingAddressIndex + 1)). */
export async function nextFreshSpendingAddress() {
  const { account } = await activeState();
  // new addresses are quantum-safe (KIP-22, iOS bba1b1e), checked on chain first (iOS da2c8e2)
  return verifiedFreshQuantumSlot(account);
}

/** Reserves the next never-revealed spending address for one use (a payment request): the
 *  chain moves past it, so nothing hands it out again (iOS reserveFreshSpendingAddresses). */
export async function reserveFreshSpendingAddress() {
  const { account } = await activeState();
  const { index, address } = await claimFreshQuantumSlot(account, { handedOut: true });
  if (!address) throw new Error("Couldn't make a new address.");
  return { index, address, accountId: account.id };
}

/** Send Kaspa's To > Your Other Addresses > Fresh Address (K iOS 5.6 47463893; K-Desktop freshSelfSendAddress): one
 *  quantum-protected address reserved for a send to yourself, given again until a send uses it, so picking it and
 *  leaving uses nothing up. */
const selfSendFreshKey = (accountId) => netKey(`kachat.selfSendFresh.${accountId}`);
export async function freshSelfSendAddress() {
  const { account } = await activeState();
  const take = async () => {
    const saved = await getLocal(selfSendFreshKey(account.id));
    // only while it still waits for its first payment: Hide All ends that (Kaspa on it wouldn't show), and one that
    // was paid after all, a "Not confirmed" that landed, is used
    const waiting = saved?.address && (await spendingState(account.id)).receiveWaiting.includes(saved.index);
    if (waiting) {
      // checked again each time it's given (K iOS 38e3570e): a node saying it holds nothing is enough when the server
      // can't answer, and with neither, no address
      const state = await freshState(saved.address);
      if (state === null) throw new Error("Couldn't check that this address is unused. Try again in a moment.");
      if (state === false) return { address: saved.address, accountId: account.id, reserved: false };
    }
    const { index, address, accountId } = await reserveFreshSpendingAddress();
    if (accountId !== account.id) throw new Error("Couldn't make a new address.");
    await setLocal(selfSendFreshKey(account.id), { index, address });
    return { address, accountId, reserved: true };
  };
  const locks = globalThis.navigator?.locks;
  const result = await (locks?.request ? locks.request(`kapay-self-send-${account.id}`, take) : take());
  if ((await activeAccountSecrets()).id !== account.id) throw new Error("Couldn't make a new address.");
  return result;
}
/** A send went to it, or may have: the next Fresh Address is another. `accountId`: whose it is, whichever is open by now. */
export async function noteSelfSendUsed(address, accountId = null) {
  const key = selfSendFreshKey(accountId || (await activeAccountSecrets()).id);
  if (String((await getLocal(key))?.address || "").toLowerCase() === String(address || "").toLowerCase()) await removeLocal(key);
}

// Generate Quantum-Resistant Address (iOS bba1b1e lowestUnusedQuantumAddress; made only on purpose
// since KaPay iOS e188209): a hidden quantum slot that is confirmed unused is recycled, else the
// chain extends by one.
export async function generateSpendingAddress(forAccount = null) {
  return recycleOrExtend(forAccount, { quantum: true });
}

/** Generate Non-Quantum Address, and what Receive hands out (KaPay iOS e188209
 *  lowestUnusedRegularAddress): a regular address takes kUSDT as well as Kaspa. The lowest hidden
 *  regular slot confirmed unused (not the primary, nothing on it) is recycled and shown again, else
 *  the regular chain extends by one. An already-visible slot is never picked, so Generate never
 *  hands out the same row twice; a probe that can't answer skips that slot. */
export async function generateRegularSpendingAddress(forAccount = null) {
  return recycleOrExtend(forAccount, { quantum: false });
}

async function recycleOrExtend(forAccount, { quantum }) {
  const { account, state } = forAccount ? { account: forAccount, state: await spendingState(forAccount.id) } : await activeState();
  if (!quantum) {
    // the lowest hidden regular slot confirmed unused that nothing else handed out, shown again;
    // else one past the chain's end, past the slots other screens hold (K iOS e0ecf6ec)
    // held while it's checked, as Receive's is (K audit 2026-12-08-2 L16)
    try {
      const index = await lowestUnusedRegularIndex(account, { purpose: FRESH_SLOT_PURPOSE.generate });
      if (index <= (await spendingState(account.id)).maxIndex) {
        // shown and noted handed out in one write, checked again under the lock: in two, another
        // window's Receive could hand out the same slot between them (audit 2026-12-13 money L4)
        const taken = await withSpendingLock(account.id, async () => {
          const now = await spendingState(account.id);
          if (!now.hidden.includes(index) || reservedIn(now, account.id, { except: FRESH_SLOT_PURPOSE.generate }).has(index)) return false;
          await writeSpendingState(account.id, {
            hidden: now.hidden.filter((i) => i !== index),
            receiveWaiting: now.receiveWaiting.filter((i) => i !== index),
            autoHidden: now.autoHidden.filter((i) => i !== index),
            receiveHandedOut: [...now.receiveHandedOut, index],
          });
          return true;
        });
        if (taken) return index;
        // handed out elsewhere meanwhile: one past the chain's end instead
        return await claimNextRegularSlot(account, { purpose: FRESH_SLOT_PURPOSE.generate });
      }
      return await claimNextRegularSlot(account, { index, purpose: FRESH_SLOT_PURPOSE.generate });
    } finally {
      freshSlotHolds.release(account.id, FRESH_SLOT_PURPOSE.generate);
    }
  }
  const cached = (await cachedAddresses(account.id))?.spending || {};
  const candidates = [...state.hidden].sort((a, b) => a - b)
    // never one waiting for its payment: a request's Fresh Address, or change that may still land (K 46bde0ad)
    .filter((i) => isQuantumIndex(i) && i !== state.activeIndex && chainLocalIndex(i) <= state.qMaxIndex && !state.receiveWaiting.includes(i)
      // nor one ever handed out: build 182's Receive pointer, retired, or one copied or shown (K audit 2026-12-08-2 L18, -6 L21)
      && i !== state.receiveIndex && !state.receiveHandedOut.includes(i));
  if (candidates.length) {
    const addresses = { ...(await spendingAddressesAt(candidates, account)), ...cached };
    const balances = await balancesFor(candidates.map((i) => addresses[i]));
    const deadline = Date.now() + 2000;
    for (const index of candidates) {
      const address = addresses[index];
      if ((balances[address] ?? 0n) > 0n || state.qSpent.includes(String(address).toLowerCase())) continue;
      let used = await knownUsedState(address);
      if (used == null) {
        if (Date.now() >= deadline) break;
        used = await Promise.race([addressUsed(address), new Promise((resolve) => setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())))]);
        if (used == null) break;
      }
      if (used === false) {
        await setSpendingHidden(index, false, account.id);
        await noteIndexHandedOut(account.id, index);
        return index;
      }
    }
  }
  return (await claimFreshQuantumSlot(account, { shown: true, handedOut: true })).index;
}

/**
 * The next fresh regular slot (KaPay iOS e188209 lowestUnusedRegularAddress, K-Desktop
 * lowestUnusedRegularIndex): the lowest hidden regular slot confirmed unused - not the primary, no
 * balance, no history - else one past the regular chain's end. Nothing is revealed or shown here.
 * Every slot already handed out is skipped (K iOS e0ecf6ec, K-Desktop caf31b5 / 53c3faa): the
 * receive addresses waiting for their first payment, Receive's pointer, every receive address ever
 * handed out, and the fresh slots this page's other screens hold. A visible slot is never picked,
 * an unknown balance or history never recycles, and the probes share a 2 s budget; a slot another
 * screen handed out while a probe was out is passed over.
 */
async function lowestUnusedRegularIndex(account, { purpose = null, recycledOnly = false } = {}) {
  const state = await spendingState(account.id);
  const reserved = reservedIn(state, account.id, { except: purpose });
  // a slot that may hold kUSDT is used, though its own history is empty (kUSDT sits at the covenant's
  // address); while this account's kUSDT isn't known nothing is recycled (K audit 2026-12-08 M3, -4 L27)
  const kusdtHeld = kusdtIndicesFor(account.id);
  // Address #1 only while nobody has ever seen it (isUnseenFirst); on an older or imported account it may have been
  // shared, so it never is (K iOS 5.6, audit 2026-12-17 T-C)
  const unseenFirst = isUnseenFirst(state);
  const candidates = [...state.hidden].sort((a, b) => a - b)
    .filter((i) => !isQuantumIndex(i) && i <= state.maxIndex && !reserved.has(i)
      && (i === 0 ? unseenFirst && !kusdtHeld?.has(0) : kusdtHeld != null && i !== state.activeIndex && !kusdtHeld.has(i)));
  if (candidates.length) {
    const cached = (await cachedAddresses(account.id))?.spending || {};
    const addresses = { ...(await spendingAddressesAt(candidates, account)), ...cached };
    let balances = null;
    try { balances = await balancesFor(candidates.map((i) => addresses[i])); } catch { balances = null; }
    const deadline = Date.now() + 2000;
    for (const index of balances ? candidates : []) {
      const address = addresses[index];
      if ((balances[address] ?? 0n) > 0n) continue;
      // held while its check is out, so no other screen picks it meanwhile (K audit 2026-12-08 M2)
      if (purpose) freshSlotHolds.hold(account.id, purpose, index);
      let used = await knownUsedState(address);
      if (used == null) {
        if (Date.now() >= deadline) break;
        used = await Promise.race([addressUsed(address), new Promise((resolve) => setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())))]);
        if (used == null) break;
      }
      if (used !== false) continue;
      // the probe awaited: another screen may have handed it out meanwhile (K e0ecf6ec), or Generate
      // shown it (K audit 2026-12-08-3 L15)
      const now = await spendingState(account.id);
      if (now.hidden.includes(index) && !reservedIn(now, account.id, { except: purpose }).has(index)) return index;
    }
  }
  if (recycledOnly) return null;
  // past the chain's end, checked on chain as every fresh hand-out is, and held while it is (K audit
  // 2026-12-08 M2); a check the network can't answer gives the next free slot unchecked, as before
  try {
    return (await verifiedFreshRegularSlot(account, { skip: [...(kusdtHeld || [])], purpose })).index;
  } catch (error) {
    if (error?.code !== FRESH_SLOT_UNAVAILABLE) throw error;
    const now = await spendingState(account.id);
    const index = freshRegularIndex(now.maxIndex, [...reservedIn(now, account.id, { except: purpose }), ...(kusdtHeld || [])]);
    if (purpose) freshSlotHolds.hold(account.id, purpose, index);
    return index;
  }
}

/** Past the regular chain's end, claimed and recorded in one step (one at a time across KaPay's
 *  windows, as claimFreshQuantumSlot): the first slot there nothing else holds; the end moves to
 *  it, it is shown and cached. Slots passed over are revealed hidden (K audit 2026-12-08-3 L12): one
 *  another screen holds as waiting, the rest coming back once they hold Kaspa (-4 L26),
 *  never listed empty (K e0ecf6ec extendRegularChain). */
async function claimNextRegularSlot(account, { index: wanted = null, purpose = null } = {}) {
  const claim = async () => {
    const now = await spendingState(account.id);
    const reserved = reservedIn(now, account.id, { except: purpose });
    const kusdtHeld = kusdtIndicesFor(account.id) || new Set();
    // the slot checked on chain for it, while it's still past the end and free; else the next free one
    const index = Number.isInteger(wanted) && wanted > now.maxIndex && !reserved.has(wanted) && !kusdtHeld.has(wanted)
      ? wanted : freshRegularIndex(now.maxIndex, [...reserved, ...kusdtHeld]);
    const address = (await spendingAddressRange(index, 1, account))[index];
    const hidden = new Set(now.hidden.filter((i) => i !== index));
    // every slot passed over is covered hidden: one handed out elsewhere waits as it is, one used on
    // another device comes back by itself once it holds Kaspa (K audit 2026-12-08-3 L12, -4 L26)
    const covered = [];
    for (let n = now.maxIndex + 1; n < index; n += 1) {
      if (reserved.has(n)) hidden.add(n);
      else if (!kusdtHeld.has(n)) { hidden.add(n); covered.push(n); }
    }
    // given out by hand: never handed out again as fresh, even once hidden (K audit 2026-12-08-3 M14)
    await saveSpendingState(account.id, { ...boundPatchFor(index, now), hidden: [...hidden], receiveHandedOut: [...now.receiveHandedOut, index], autoHidden: [...now.autoHidden, ...covered] });
    if (address) await cacheSpendingAddress(account.id, index, address);
    return index;
  };
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request(`kapay-fresh-regular-${account.id}`, claim) : claim();
}

// --- kUSDT's slots and addresses given out by hand (K iOS 7d3fc478) --------------------------------

// The regular slots that may hold kUSDT (K iOS possibleHoldingIndices): Manage kUSDT's list, every
// holding, every slot its activity names. kusdt.js answers, null while this account's kUSDT isn't
// known yet. kUSDT sits at the covenant's address, so such a slot's own history is empty, and it is
// never handed out as fresh (K audit 2026-12-08 M3).
let kusdtHoldingIndices = null;
export function setKusdtHoldingIndices(fn) { kusdtHoldingIndices = typeof fn === "function" ? fn : null; }
function kusdtIndicesFor(accountId) {
  try {
    const out = kusdtHoldingIndices?.(accountId);
    return out == null ? null : new Set([...out].map(Number).filter((i) => Number.isInteger(i) && i >= 0));
  } catch { return null; }
}

/** An address of the account given out by hand - copied, its QR shown, made with Generate, picked
 *  for a request: never handed out again as fresh, even once hidden (K audit 2026-12-08-3 M14; a
 *  quantum one too, -6 L21). By index; the Chatting Address isn't a slot. */
export async function noteIndexHandedOut(accountId, index) {
  if (!accountId || !Number.isInteger(index) || index < 0) return;
  await withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    if (state.receiveHandedOut.includes(index)) return;
    await writeSpendingState(accountId, { receiveHandedOut: [...state.receiveHandedOut, index] });
  });
}

/** noteIndexHandedOut for the active account. */
export async function noteIndexHandedOutHere(index) {
  return noteIndexHandedOut((await activeAccountSecrets()).id, index);
}

/** A fresh regular slot a screen shows, checked on chain (K audit 2026-12-08 L16, -2 L13): true when
 *  it's used, false when it isn't, null when the network couldn't say. One found used is passed over
 *  for good (noted handed out), so the screen's next pick skips it. `accountId`: the account it was
 *  picked for; nothing is written for another. */
export async function checkFreshRegularSlot(accountId, index) {
  if (!Number.isInteger(index) || index < 0 || isQuantumIndex(index)) return null;
  const account = await accountSecretsById(accountId);
  const address = (await spendingAddressRange(index, 1, account))[index];
  if (!address) return null;
  const used = await addressUsedOrFunded(address);
  if (used === true) await noteIndexHandedOut(accountId, index);
  return typeof used === "boolean" ? used : null;
}

// --- Fresh regular slots are never handed out twice (K iOS e0ecf6ec, K-Desktop caf31b5, 53c3faa) --

// The fresh slots a screen of this page shows but hasn't revealed yet: the card buy's, Receive
// kUSDT's and a swap's payout, one per purpose and account (K e0ecf6ec holdFreshRegularIndex). In
// memory: a page that closes lets go of its own; the lists handed out are kept in storage.
const freshSlotHolds = createFreshSlotHolds();
export { FRESH_SLOT_PURPOSE };

/** Slots handed out and not to be handed out again (K e0ecf6ec isFreshRegularIndexTaken): the
 *  waiting receive addresses, Receive's pointer, every receive address ever handed out to wait, and
 *  the slots this page's screens hold (`except`: the asking screen's own hold). */
function reservedIn(state, accountId, { except = null } = {}) {
  return reservedReceiveIndices(state.receiveWaiting, state.receiveIndex, [...state.receiveHandedOut, ...freshSlotHolds.indices(accountId, { except })]);
}
/** The same at once, from the account's spending state as last read or written (kUSDT's Receive
 *  and Generate New Address work out their slot synchronously). A Set of public indices. */
export function reservedFreshIndices(accountId, { except = null } = {}) {
  const state = knownStates.get(accountId);
  return state ? reservedIn(state, accountId, { except }) : freshSlotHolds.indices(accountId, { except });
}
/** The slot `purpose` holds on `accountId`, or null. */
export function heldFreshSlot(purpose, accountId) { return freshSlotHolds.held(accountId, purpose); }
/** `purpose` holds `index` on `accountId`: no other hand-out picks it until it's released. */
export function holdFreshSlot(purpose, index, accountId) { freshSlotHolds.hold(accountId, purpose, index); }
/** `purpose`'s hold let go (its screen closed); without `accountId`, on every account. */
export function releaseFreshSlot(purpose, accountId = null) {
  if (accountId) freshSlotHolds.release(accountId, purpose); else freshSlotHolds.releaseEverywhere(purpose);
}
/** Every hold of this page: the account it showed was left (lock, log out, a switch). */
export function releaseAllFreshSlots() { freshSlotHolds.releaseEverywhere(null); }

/**
 * A receive address handed out (K 09c9e601 revealFreshReceiveAddress, K-Desktop
 * revealWaitingReceiveAddress): revealed on its chain, so it's watched for payments, but off Manage
 * Addresses while it waits for its first payment - only when this call newly revealed it or it was
 * hidden already (a slot another reveal passed over while it was held, too); one you showed by hand
 * stays shown. Noted as handed out for good. `holdsKusdt`: a slot Manage kUSDT lists is revealed
 * shown instead. `extra`: more for the same write (Receive's pointer). Nothing is written once the
 * account was removed. -> whether it waits.
 */
async function revealWaitingSlot(accountId, index, { holdsKusdt = false, extra = {}, picked = null } = {}) {
  if (!Number.isInteger(index) || index < 0 || isQuantumIndex(index)) return false;
  return withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    // `picked`: a slot this page chose before its awaits (the derivation, the on-chain checks).
    // Another window may have handed it out meanwhile - its holds are in its own memory, but what
    // it handed out is written here - so it's checked again right before the write, as K-Desktop
    // does: null, nothing written. `picked.pastEnd`: it had to lie past the chain's end too.
    if (picked && ((picked.pastEnd && index <= state.maxIndex) || reservedIn(state, accountId, { except: picked.except ?? null }).has(index))) return null;
    const newly = index > state.maxIndex;
    const { patch, waiting } = holdsKusdt
      ? (newly ? revealReceivePatch(state, index, { shown: true }) : { patch: {}, waiting: false })
      : revealReceivePatch(state, index, { shown: false });
    if (!holdsKusdt && waiting) {
      patch.receiveWaiting = [...state.receiveWaiting, index];
      patch.receiveHandedOut = [...state.receiveHandedOut, index];
    }
    Object.assign(patch, extra);
    if (Object.keys(patch).length) await writeSpendingState(accountId, patch);
    return !holdsKusdt && waiting;
  });
}

/** A fresh regular slot another screen handed out (Receive kUSDT's, once copied): revealed waiting,
 *  as revealWaitingSlot. The active account's unless `accountId` names the one it was shown for. */
export async function revealFreshReceiveSlot(index, { accountId = null, holdsKusdt = false } = {}) {
  const id = accountId || (await activeAccountSecrets()).id;
  return revealWaitingSlot(id, index, { holdsKusdt });
}

/** The waiting addresses holding Kaspa now come back on the list by themselves (K 09c9e601
 *  getSpendingAddressList). `kasOf(index)`: the balance read just now, null when unknown (never
 *  counted as funded). -> the indices shown again. */
async function releaseFundedWaitingSlots(accountId, kasOf) {
  return withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    if (!state.receiveWaiting.length && !state.autoHidden.length) return [];
    const next = releaseFundedWaiting(state.receiveWaiting, state.hidden, kasOf);
    // and the slots K hid by itself (K audit 2026-12-08-4 L26), the same way
    const auto = releaseFundedWaiting(state.autoHidden, next.hidden, kasOf);
    if (!next.released.length && !auto.released.length) return [];
    await writeSpendingState(accountId, { receiveWaiting: next.waiting, hidden: auto.hidden, autoHidden: auto.waiting });
    return [...next.released, ...auto.released];
  });
}

/** Addresses K hid by itself that now hold a username come back to the list (K iOS 47463893 isAutoHidden with the
 *  owners lookup; K-Desktop 65c3ef9 showAutoHiddenFunded): one the person hid stays hidden. Returns the released. */
export async function releaseAutoHiddenNamed(accountId, indices) {
  return withSpendingLock(accountId, async () => {
    const state = await spendingState(accountId);
    const named = new Set((indices || []).map(Number));
    const released = state.autoHidden.filter((i) => named.has(i));
    if (!released.length) return [];
    await writeSpendingState(accountId, {
      hidden: state.hidden.filter((i) => !released.includes(i)),
      autoHidden: state.autoHidden.filter((i) => !released.includes(i)),
    });
    return released;
  });
}

/** Why no fresh slot was found: K's words (K-Desktop caf31b5, audit 2026-11-29 #4). */
export const FRESH_SLOT_UNAVAILABLE = "FRESH_SLOT_UNAVAILABLE";
function freshSlotError(reason) {
  const error = new Error(reason === "allUsed" ? FRESH_SLOT_ALL_USED_MESSAGE : FRESH_SLOT_UNCHECKED_MESSAGE);
  error.code = FRESH_SLOT_UNAVAILABLE;
  return error;
}

/** Regular addresses for a fresh-slot search, derived 32 at a time as it goes. */
function regularAddressLookup(account) {
  const known = new Map();
  return async (index) => {
    if (!known.has(index)) {
      for (const [key, address] of Object.entries(await spendingAddressRange(index, 32, account))) known.set(Number(key), address);
    }
    return known.get(index) || null;
  };
}

/**
 * The next regular slot that has really never been used, for a screen that shows it before it's
 * handed out (K-Desktop verifiedFreshRegularSlot, caf31b5 / 53c3faa): past every revealed one,
 * skipping `skip` (the ones holding kUSDT) and every slot handed out or held elsewhere, and checked
 * on chain - every candidate, the last of 20 too (firstVerifiedFreshIndex). One the network can't
 * answer for, asked twice, is never taken as fresh. Each candidate is held for `purpose` while its
 * check runs and the slot found stays held, so no other screen shows it meanwhile; one another
 * screen took while the check was out is passed over. -> { index, address }; none: an Error with
 * K's words (code FRESH_SLOT_UNAVAILABLE).
 */
async function verifiedFreshRegularSlot(account, { skip = [], purpose = null } = {}) {
  const addressAt = regularAddressLookup(account);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const state = await spendingState(account.id);
    const taken = [...skip, ...reservedIn(state, account.id, { except: purpose })];
    const found = await firstVerifiedFreshIndex({
      start: freshRegularIndex(state.maxIndex, taken),
      next: (index) => freshRegularIndex(index, taken),
      usedState: async (index) => {
        const address = await addressAt(index);
        if (!address) return undefined;
        if (purpose) freshSlotHolds.hold(account.id, purpose, index);
        // history, or a balance where the REST server's history has gaps; null when neither reads
        return addressUsedOrFunded(address);
      },
    });
    if (found.index == null) {
      if (purpose) freshSlotHolds.release(account.id, purpose);
      throw freshSlotError(found.reason);
    }
    // handed out or revealed elsewhere while the check was out: look again past it
    const now = await spendingState(account.id);
    if (found.index <= now.maxIndex || reservedIn(now, account.id, { except: purpose }).has(found.index)) continue;
    if (purpose) freshSlotHolds.hold(account.id, purpose, found.index);
    return { index: found.index, address: await addressAt(found.index) };
  }
  if (purpose) freshSlotHolds.release(account.id, purpose);
  throw freshSlotError("unchecked");
}

// ChangeNOW Swap's payout (KaChat-Desktop Build 217, iOS 28ecee0): the next LEGACY slot, never a
// quantum-safe one - one past the legacy chain.
/** The next legacy slot, shown before the swap is real (held for it, not reserved). -> { index,
 *  address }; none could be checked: an Error with K's words. */
export async function nextSwapPayoutAddress({ skip = [] } = {}) {
  // The next regular slot that has really never been used (K-Desktop 76d4a7f, caf31b5, 53c3faa):
  // past every revealed one, skipping those holding kUSDT (`skip`, Manage kUSDT's indices) and
  // every slot handed out or held by another screen, checked on chain (after a restore Discover only
  // reveals addresses that still hold something), held for the swap while it's shown.
  const { account } = await activeState();
  return verifiedFreshRegularSlot(account, { skip, purpose: FRESH_SLOT_PURPOSE.swapPayout });
}
export const PAYOUT_CHANGED = "PAYOUT_CHANGED";
/** A swap whose payout isn't the address it previewed (K e0ecf6ec SwapService.executeSwap). */
export const PAYOUT_UNSET_MESSAGE = "K couldn't set up the address your Kaspa lands on. Nothing was sent. Try again.";

/** Reserves the legacy slot a swap was just made for. -> { index, address }.
 *  `shown`: the payout the screen showed, `{ index, address }` from nextSwapPayoutAddress (or just
 *  an address, or null: the next slot, checked on chain now). When it isn't free any more (another
 *  window took that slot, another screen handed it out, it was used since, or the account switched)
 *  nothing is reserved and PAYOUT_CHANGED is thrown with the new one as `next` (audit 2026-11-13);
 *  a check the network can't answer refuses it (K-Desktop caf31b5). The slots it skipped over that
 *  hold kUSDT are shown; used ones are hidden until they hold Kaspa (K audit 2026-12-08-3 L12, -4
 *  L26); ones handed out elsewhere are revealed hidden. */
export async function reserveSwapPayoutAddress(shown = null, { skip = [] } = {}) {
  return reserveFreshPayout(shown, { skip, purpose: FRESH_SLOT_PURPOSE.swapPayout });
}
async function reserveFreshPayout(shown, { skip = [], purpose }) {
  const { account, state } = await editableState();
  const picked = shown && typeof shown === "object" ? shown : null;
  const shownAddress = picked ? picked.address : shown;
  const changed = async (message = "The receiving address changed in another K window. Check the new one and try again.") => {
    const error = new Error(message);
    error.code = PAYOUT_CHANGED;
    try { error.next = await verifiedFreshRegularSlot(account, { skip, purpose }); } catch { error.next = null; }
    return error;
  };
  let index;
  let address;
  if (picked) {
    const free = Number.isInteger(picked.index) && !isQuantumIndex(picked.index) && picked.index > state.maxIndex
      && !reservedIn(state, account.id, { except: purpose }).has(picked.index) && !skip.map(Number).includes(picked.index);
    index = free ? picked.index : null;
    address = index == null ? null : (await spendingAddressRange(index, 1, account))[index];
    if (index == null || !address || (shownAddress && shownAddress !== address)) throw await changed();
    // checked on chain again now that it's real: the one shown may have been used since
    freshSlotHolds.hold(account.id, purpose, index);
    let used = await addressUsedOrFunded(address);
    if (typeof used !== "boolean") used = await addressUsedOrFunded(address);
    if (typeof used !== "boolean") throw freshSlotError("unchecked");
    if (used) throw await changed(PAYOUT_UNSET_MESSAGE);
  } else {
    const next = await verifiedFreshRegularSlot(account, { skip, purpose });
    if (shownAddress && shownAddress !== next.address) {
      const error = new Error("The receiving address changed in another K window. Check the new one and try again.");
      error.code = PAYOUT_CHANGED;
      error.next = next;
      throw error;
    }
    ({ index, address } = next);
  }
  let taken = false;
  await withSpendingLock(account.id, async () => {
    const now = await spendingState(account.id);
    const reserved = reservedIn(now, account.id, { except: purpose });
    // handed out by another window while this one checked it (its holds aren't visible here,
    // what it revealed is): refused, nothing written (K-Desktop re-checks before its write)
    if (index <= now.maxIndex || reserved.has(index)) { taken = true; return; }
    const hidden = new Set(now.hidden.filter((i) => i !== index));
    // slots passed over that are handed out elsewhere (Receive's pointer, another screen's hold)
    // are revealed hidden, never listed empty (K e0ecf6ec extendRegularChain)
    // every other slot passed over (used on another device) is covered hidden too, never listed empty,
    // and comes back by itself once it holds Kaspa (K audit 2026-12-08-3 L12, -4 L26); one holding
    // kUSDT stays shown
    const kusdtSkipped = new Set(skip.map(Number));
    const covered = [];
    for (let n = now.maxIndex + 1; n < index; n += 1) {
      if (reserved.has(n)) hidden.add(n);
      else if (!kusdtSkipped.has(n)) { hidden.add(n); covered.push(n); }
    }
    // handed out as the swap is made: watched, off Manage Addresses until its Kaspa lands (K 5d9bb760)
    hidden.add(index);
    await writeSpendingState(account.id, {
      maxIndex: Math.max(now.maxIndex, index), hidden: [...hidden], autoHidden: [...now.autoHidden, ...covered],
      receiveWaiting: [...now.receiveWaiting, index], receiveHandedOut: [...now.receiveHandedOut, index],
    });
  });
  if (taken) throw await changed();
  // revealed: past the chain's end no more, so no longer held
  freshSlotHolds.release(account.id, purpose);
  await cacheSpendingAddress(account.id, index, address);
  return { index, address };
}
/** A legacy address of yours for a swap payout, by index. */
export async function swapPayoutAddressAt(index) {
  const { account } = await activeState();
  return (await spendingAddressRange(index, 1, account))[index];
}

/** Extends `index`'s own chain to it (Address Visibility past the end): the ones between are hidden.
 *  A quantum-safe index extends the quantum chain, never the legacy one. */
export async function revealSpendingAddress(index) {
  const { account, state } = await editableState();
  const quantum = isQuantumIndex(index);
  const end = quantum ? QUANTUM_INDEX_BASE + state.qMaxIndex : state.maxIndex;
  if (index <= end) return setSpendingHidden(index, false);
  const hidden = new Set(state.hidden);
  const covered = [];
  for (let i = end + 1; i < index; i += 1) { if (!hidden.has(i)) covered.push(i); hidden.add(i); }
  hidden.delete(index);
  const range = await spendingAddressRange(end + 1, index - end, account);
  const cached = (await cachedAddresses(account.id)) || { accountId: account.id, main: null, spending: {} };
  await setLocal(addressCacheKey(account.id), { ...cached, spending: { ...(cached.spending || {}), ...range } });
  // the slots between, hidden by K: back once paid (K audit 2026-12-08-4 L26)
  return saveSpendingState(account.id, { ...boundPatchFor(index, state), hidden: [...hidden], autoHidden: [...state.autoHidden, ...covered] });
}

/**
 * The Receive QR address (iOS freshReceiveAddress): a REGULAR address since KaPay iOS e188209 - it
 * takes kUSDT as well as Kaspa; quantum-resistant ones are made on purpose in Manage Addresses. The
 * one handed out last time while it is still regular and untouched, else the lowest hidden regular
 * slot never used, else a brand-new one - never a slot already handed out or held by another
 * screen (lowestUnusedRegularIndex). An address that has held change or spent is never shown again
 * (KaPay iOS 2da5f4b). Never changes the primary. A failed probe keeps the current answer rather
 * than rotating on a guess.
 *
 * The address handed out is revealed - past its end the list grows to it, the slots between hidden
 * - so it's watched for payments, but kept off Manage Addresses while it waits for its first
 * payment, and back on it by itself once it holds Kaspa (K 09c9e601, owner 2026-11-28; replaces
 * iOS 245a5d2 showIfHidden). Only a slot newly revealed, or one hidden already, is hidden: one you
 * showed by hand stays shown (revealWaitingSlot).
 */
/** -> { accountId, address, index, label, revealed } of the Receive address, or null (an account
 *  switched meanwhile). `reveal: false` (K 5d9bb760 freshReceiveAddress(revealing:)): found and held for
 *  Receive's screen, nothing written; revealReceive hands it out once it has been on screen a moment or
 *  was copied. */
export async function freshReceive({ reveal = true } = {}) {
  const { account, state } = await activeState();
  // Derived from the recovery phrase every time (audit EXT-006): a cached address that doesn't
  // match is replaced, never shown.
  // every derivation and write is this account's, even if another becomes active meanwhile (IOS-109)
  const addressAt = async (index) => {
    const cached = (await cachedAddresses(account.id))?.spending?.[index];
    const derived = (await spendingAddressRange(index, 1, account))[index];
    if (derived && cached !== derived) await cacheSpendingAddress(account.id, index, derived);
    return derived;
  };
  // an answer that comes back after an account switch is dropped (iOS fb2323e): never show one
  // account's address under another, and nothing is written for it
  const stillActive = async () => (await activeAccountSecrets()).id === account.id;
  // the address, and what the screen calls it ("Address #4", or the label you gave it)
  const answer = async (index, address) => {
    if (!(await stillActive())) return null;
    const label = labelFor(await spendingState(account.id), index);
    return { accountId: account.id, address, index, label, revealed: reveal };
  };
  // Rule 1: the pointer from last time, while it is still untouched - kept unless it's known used:
  // an answer the busy API couldn't give moved it on, under a camera pointed at it, and the one
  // copied was later handed out again (K iOS f5def5c8, audit 2026-12-05 M2; 1756bbed's "known unused
  // only" undone)
  // ... and while it may not hold kUSDT, which lands at the covenant's address, never this one's
  // history (K audit 2026-12-08 M3)
  // (kUSDT not known yet counts as maybe holding it: the pointer isn't reused before that's read,
  // audit 2026-12-13 money L3)
  const kusdtHeldNow = kusdtIndicesFor(account.id);
  if (state.receiveIndex != null && !isQuantumIndex(state.receiveIndex) && kusdtHeldNow != null && !kusdtHeldNow.has(state.receiveIndex)) {
    const address = await addressAt(state.receiveIndex);
    if (address && (await addressUsedOrFunded(address)) !== true) {
      if (!(await stillActive())) return null;
      if (reveal) await revealWaitingSlot(account.id, state.receiveIndex);
      return answer(state.receiveIndex, address);
    }
  }
  // A quantum pointer (build 182's Receive) is retired: handed out for good, never given out again
  // (K 7d3fc478 retireQuantumReceivePointer, audit 2026-12-08-2 L18)
  if (state.receiveIndex != null && isQuantumIndex(state.receiveIndex)) await noteIndexHandedOut(account.id, state.receiveIndex);
  // Rule 2: the lowest regular slot never used that nothing else handed out, held for Receive from
  // the moment it's picked (K audit 2026-12-08 M2) - picked again when another window handed it out
  // while this one checked it
  const purpose = FRESH_SLOT_PURPOSE.receive;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const index = await lowestUnusedRegularIndex(account, { purpose });
    const address = await addressAt(index);
    if (!address || !(await stillActive())) { freshSlotHolds.release(account.id, purpose); return null; }
    if (!reveal) { holdFreshSlot(purpose, index, account.id); return answer(index, address); }
    const revealed = await revealWaitingSlot(account.id, index, { extra: { receiveIndex: index }, picked: { except: purpose } });
    if (revealed !== null) { freshSlotHolds.release(account.id, purpose); return answer(index, address); }
  }
  freshSlotHolds.release(account.id, purpose);
  return null;
}

/** Hands out the address `picked` by freshReceive({ reveal: false }): the pointer moves to it and it's
 *  watched, off Manage Addresses until it's paid. -> whether it is this account's to show; false when
 *  another window handed it out meanwhile (pick again). */
export async function revealReceive(picked) {
  if (!picked || picked.revealed) return true;
  const state = await spendingState(picked.accountId);
  const own = picked.index === state.receiveIndex;
  const revealed = await revealWaitingSlot(picked.accountId, picked.index, own ? {} : { extra: { receiveIndex: picked.index }, picked: { except: FRESH_SLOT_PURPOSE.receive } });
  if (revealed === null) return false;
  picked.revealed = true;
  return true;
}

// --- Receive > Kaspa (K iOS 4ae506da, 95e4fc40; owner 2026-12-12) --------------------------------
//
// A fresh quantum-resistant address, for Kaspa only (kUSDT can't be traded from one: Receive > kUSDT is
// freshReceive's regular address). As the regular one: last time's while it's unused, else a fresh slot
// past the quantum chain's end, checked on chain. Showing it writes nothing; handOutQuantumReceive hands
// out exactly the one shown once it has been on screen a moment or was copied.

// the fresh slot worked out ahead (the Wallet tab warms it), by account; in memory
const quantumReceiveWarm = new Map();

/** Whether `index` may still be offered as Receive > Kaspa's: Receive's own pointer, or a slot past the
 *  quantum chain's end that nothing has handed out (a send's change claims past the end too). */
function quantumReceiveFree(state, index) {
  return index === state.quantumReceiveIndex
    || (chainLocalIndex(index) > state.qMaxIndex && !state.receiveHandedOut.includes(index));
}
/** Known used without asking the network: a balance or history seen, or its key on chain. */
async function quantumKnownUsed(accountId, state, index, address) {
  const lowered = String(address || "").toLowerCase();
  if (state.qSpent.includes(lowered)) return true;
  if (((await cachedBalances(accountId))?.spending?.[index] ?? 0n) > 0n) return true;
  return (await knownUsedState(address)) === true;
}

/**
 * Receive > Kaspa's address (K iOS freshQuantumReceiveSlot): `{ accountId, index, address, label }`,
 * or null (none could be worked out, or the account switched). Rule 1 answers at once with nothing
 * asked of the network (owner, 2026-12-12: a check on every open, and a failed one showed nothing).
 */
export async function freshQuantumReceive() {
  const { account, state } = await activeState();
  const answer = async (index, address) => {
    if ((await activeAccountSecrets()).id !== account.id) return null;
    return { accountId: account.id, index, address, label: labelFor(await spendingState(account.id), index) };
  };
  // Rule 1: last time's, while nothing this browser knows says it was used
  const pointer = state.quantumReceiveIndex;
  if (pointer != null) {
    const address = (await spendingAddressRange(pointer, 1, account))[pointer];
    if (address && !(await quantumKnownUsed(account.id, state, pointer, address))) return answer(pointer, address);
  }
  // the one worked out ahead, while nothing has taken it
  const warm = quantumReceiveWarm.get(account.id);
  if (warm && quantumReceiveFree(state, warm.index) && warm.index !== state.quantumReceiveIndex) return answer(warm.index, warm.address);
  // Rule 2: a fresh slot past the chain's end, checked on chain (an unanswered check takes it as is;
  // the hand-out asks again)
  const slot = await verifiedFreshQuantumSlot(account);
  if (!slot?.address) return null;
  quantumReceiveWarm.set(account.id, slot);
  return answer(slot.index, slot.address);
}

/** Works out Receive > Kaspa's next address ahead, so it opens at once (K iOS 95e4fc40 warmReceiveAddress). */
export async function warmQuantumReceive() {
  try { await freshQuantumReceive(); } catch { /* worked out when Receive opens */ }
}

/**
 * Hands out the address Receive > Kaspa showed (K iOS handOutQuantumReceive): exactly that one -
 * remembered for next time, watched for payments, off Manage Addresses until one lands, never handed
 * out again as new. Only if something else took it meanwhile or it turned out used is another handed
 * out instead (the QR changes to it); an unanswered used-check keeps the one shown.
 * -> { status: "handedOut", address, index } | { status: "shownLost" } (it must leave the screen) |
 *    { status: "notNow" } (an account switch: tried again later)
 */
export async function handOutQuantumReceive(picked) {
  if (!picked || !Number.isInteger(picked.index) || !isQuantumIndex(picked.index)) return { status: "notNow" };
  const accountId = picked.accountId;
  const active = async () => (await activeAccountSecrets()).id === accountId;
  if (!(await active())) return { status: "notNow" };
  const account = await accountSecretsById(accountId);
  if ((await spendingAddressRange(picked.index, 1, account))[picked.index]?.toLowerCase() !== String(picked.address).toLowerCase()) return { status: "notNow" };
  let state = await spendingState(accountId);
  let keep = quantumReceiveFree(state, picked.index) && !(await quantumKnownUsed(accountId, state, picked.index, picked.address));
  if (keep) keep = (await addressUsedOrFunded(picked.address)) !== true;
  // decided and written under the lock a send's change claims its slot with, so neither takes the other's
  const handOut = async () => {
    if (!(await active())) return { status: "notNow" };
    state = await spendingState(accountId);
    let chosen = keep && quantumReceiveFree(state, picked.index) ? { index: picked.index, address: picked.address } : null;
    if (!chosen) {
      const next = await verifiedFreshQuantumSlot(account);
      if (!next?.address) return (await active()) ? { status: "shownLost" } : { status: "notNow" };
      chosen = next;
    }
    await withSpendingLock(accountId, async () => {
      const now = await spendingState(accountId);
      return writeSpendingState(accountId, {
        ...quantumEndPatch(now, chosen.index),
        quantumReceiveIndex: chosen.index,
        receiveHandedOut: [...now.receiveHandedOut, chosen.index],
      });
    });
    await cacheSpendingAddress(accountId, chosen.index, chosen.address);
    quantumReceiveWarm.delete(accountId);
    return { status: "handedOut", ...chosen };
  };
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request(`kapay-fresh-slot-${accountId}`, handOut) : handOut();
}

/** freshReceive's address alone. */
export async function freshReceiveAddress() {
  return (await freshReceive())?.address ?? null;
}

// A restored recovery phrase discovers its addresses by itself (iOS da2c8e2). The sweep runs in the
// page that is open, and the toolbar popup can close at any moment, taking it along (audit EXT-031):
// so the import leaves a per-account, per-network mark, every open of the wallet runs the sweep
// while the mark is there, and only a sweep that completed clears it.
const pendingDiscoveryKey = (accountId) => netKey(`kachat.pendingDiscovery.${accountId}`);
let pendingDiscoveryRunning = false;
export async function markDiscoveryPending(accountId) {
  if (accountId) await setLocal(pendingDiscoveryKey(accountId), Date.now());
}
// The Wallet tab's scan (K iOS WalletView.scanAndRefresh / AddressScan): on opening the tab, at
// most once per account every 10 minutes and one at a time, the address sweep runs in the
// background and shows anything new it finds. Its last run is kept for the browser session.
const ADDRESS_SCAN_EVERY_MS = 10 * 60_000;
const addressScanKey = (accountId) => netKey(`kachat.addressScan.${accountId}`);
const addressScanRunning = new Set();
/** Whether `accountId`'s Wallet-tab scan is due now. */
export async function addressScanDue(accountId) {
  if (!accountId || addressScanRunning.has(accountId) || pendingDiscoveryRunning) return false;
  let last = 0;
  try { last = Number(await getSession(addressScanKey(accountId))) || 0; } catch { last = 0; }
  return Date.now() - last >= ADDRESS_SCAN_EVERY_MS;
}
/** Runs it (the active account only): -> how many addresses it found, or null when it didn't run. */
export async function scanAddresses(accountId) {
  if (!accountId || addressScanRunning.has(accountId)) return null;
  addressScanRunning.add(accountId);
  try {
    if ((await activeAccountSecrets()).id !== accountId) return null;
    try { await setSession(addressScanKey(accountId), Date.now()); } catch { /* runs again next time */ }
    return await discoverSpendingAddresses(() => {}, { reveal: "newOnly" });
  } catch (error) {
    logWarn("[KaPay] address scan:", error);
    return null;
  } finally {
    addressScanRunning.delete(accountId);
  }
}

/** Runs the restore sweep for `accountId` when one is still owed (the active account only). True once it ran. */
export async function runPendingDiscovery(accountId) {
  if (!accountId || pendingDiscoveryRunning || !(await getLocal(pendingDiscoveryKey(accountId)))) return false;
  pendingDiscoveryRunning = true;
  try {
    if ((await activeAccountSecrets()).id !== accountId) return false;
    await discoverSpendingAddresses();
    await removeLocal(pendingDiscoveryKey(accountId));
    return true;
  } catch (error) {
    logWarn("[KaPay] restore discovery (tried again next time):", error);
    return false;
  } finally {
    pendingDiscoveryRunning = false;
  }
}

/**
 * iOS "Discover Addresses" (WalletManager.discoverSpendingAddresses). A match is an address
 * holding Kaspa or a .kachat name (K iOS 518fdc8c: the only name service).
 *   fast path   indexes 0..999 whatever the gaps, then windows of 200 while a window shows any
 *               activity, up to #5000 (KaPay iOS 3d126db): one bulk /addresses/active pass per
 *               window says which were ever touched; UTXOs for the touched ones; names for touched,
 *               unfunded ones below #200, 6 at a time.
 *   fallback    (the REST server can't answer /addresses/active) balances 100 at a time to #999,
 *               then windows of 200 while a window finds anything, up to #5000; names below #200.
 * Matches are un-hidden; when the highest is past the revealed range, the range grows to it and
 * the empty indexes in between are hidden. onProgress({ checkingIndex, foundCount }).
 */
export async function discoverSpendingAddresses(onProgress = () => {}, { reveal = "all" } = {}) {
  const { account, state } = await activeState();
  // the master key is derived once per run (both chains)
  const DEEP_FLOOR = 1000;
  const MAX_INDEX = 5000;
  const BATCH = 100;
  const NAME_DEPTH = 200;
  // past the floor: windows of this many, while a window shows activity (KaPay iOS 3d126db)
  const WINDOW = 200;
  const found = new Set();
  const addresses = {};
  const nameOwns = (address) => ownsAnyName(address);

  onProgress({ checkingIndex: 0, foundCount: 0 });
  Object.assign(addresses, await spendingAddressRange(0, DEEP_FLOOR, account));
  // Which of `indexes` were ever used, and what they hold: null when the server couldn't say. Some "never used" may be
  // from an earlier look, and what landed there since is for a node to say (K iOS 9eb1c52b).
  const touchedAt = async (indexes, at) => {
    const answer = await everUsedAddresses(indexes.map((i) => at[i]), account.id);
    if (!answer) return null;
    const asked = answer.isFromMemory ? indexes : indexes.filter((i) => answer.used.has(at[i]));
    const balances = await balancesFor(asked.map((i) => at[i]));
    return { touched: indexes.filter((i) => answer.used.has(at[i]) || (balances[at[i]] ?? 0n) > 0n), balances };
  };
  const floor = await touchedAt(Array.from({ length: DEEP_FLOOR }, (_, i) => i), addresses);
  if (floor) {
    const { touched, balances } = floor;
    onProgress({ checkingIndex: DEEP_FLOOR - 1, foundCount: 0 });
    const nameChecks = [];
    for (const index of touched) {
      if ((balances[addresses[index]] ?? 0n) > 0n) found.add(index);
      else if (index < NAME_DEPTH) nameChecks.push(index);
    }
    for (let i = 0; i < nameChecks.length; i += 6) {
      const slice = nameChecks.slice(i, i + 6);
      const owns = await Promise.all(slice.map((index) => nameOwns(addresses[index])));
      slice.forEach((index, j) => { if (owns[j]) found.add(index); });
      onProgress({ checkingIndex: slice[slice.length - 1], foundCount: found.size });
    }
    // Past the floor, a window at a time while a window shows any activity (it was the floor only).
    for (let start = DEEP_FLOOR; start < MAX_INDEX; start += WINDOW) {
      const window = await spendingAddressRange(start, WINDOW, account);
      Object.assign(addresses, window);
      const list = Array.from({ length: WINDOW }, (_, i) => start + i).filter((i) => window[i]);
      const answer = await touchedAt(list, window);
      if (!answer) break;
      onProgress({ checkingIndex: start + WINDOW - 1, foundCount: found.size });
      if (!answer.touched.length) break;
      for (const index of answer.touched) if ((answer.balances[window[index]] ?? 0n) > 0n) found.add(index);
    }
  } else {
    for (let start = 0; start < MAX_INDEX;) {
      const size = start < DEEP_FLOOR ? BATCH : WINDOW;
      if (start >= DEEP_FLOOR) Object.assign(addresses, await spendingAddressRange(start, size, account));
      const indexes = Array.from({ length: size }, (_, i) => start + i);
      const balances = await balancesFor(indexes.map((i) => addresses[i]));
      let hits = 0;
      for (const index of indexes) {
        let hit = (balances[addresses[index]] ?? 0n) > 0n;
        if (!hit && index < NAME_DEPTH) hit = await nameOwns(addresses[index]);
        if (hit) { found.add(index); hits += 1; }
      }
      onProgress({ checkingIndex: start + size - 1, foundCount: found.size });
      start += size;
      // past the floor, a window that finds nothing ends the sweep
      if (start > DEEP_FLOOR && !hits) break;
    }
  }

  // The quantum-safe chain (KIP-22, iOS discoverQuantumAddresses, da2c8e2 / IOS-101): windows of
  // QUANTUM_SCAN_FLOOR slots while a window shows any activity, up to 10,000. Funded slots are shown
  // again, and the chain's end goes past every slot that EVER saw activity - not only funded ones -
  // so an already-used (maybe key-revealed) slot is never handed out as fresh. Without the bulk
  // activity answer only the first window's balances can be read. Coins only (no domain goes to P2SH).
  const quantumFound = new Set();
  const quantumAddresses = {};
  let quantumUsedHighest = -1;
  for (let start = 0; start < QUANTUM_SCAN_LIMIT; start += QUANTUM_SCAN_FLOOR) {
    const window = await spendingAddressRange(QUANTUM_INDEX_BASE + start, QUANTUM_SCAN_FLOOR, account);
    Object.assign(quantumAddresses, window);
    const list = Object.keys(window).map(Number).sort((a, b) => a - b);
    if (!list.length) break;
    const answer = await touchedAt(list, window);
    const touched = answer ? answer.touched : list;
    if (answer && touched.length) quantumUsedHighest = Math.max(quantumUsedHighest, chainLocalIndex(touched[touched.length - 1]));
    const balances = answer ? answer.balances : await balancesFor(list.map((i) => window[i]));
    for (const index of touched) if ((balances[window[index]] ?? 0n) > 0n) quantumFound.add(index);
    onProgress({ checkingIndex: QUANTUM_INDEX_BASE + start + QUANTUM_SCAN_FLOOR - 1, foundCount: found.size + quantumFound.size });
    if (!answer || !touched.length) break;
  }

  const highest = Math.max(state.maxIndex, ...found);
  const quantumHighest = Math.max(state.qMaxIndex, quantumUsedHighest, ...[...quantumFound].map(chainLocalIndex));
  // the account it started for, even if another is active now; nothing for a removed one (IOS-107)
  if (!(await accountStillExists(account.id))) return 0;
  // Written from the list as it is now, under the lock every other change takes: the scan runs for
  // seconds, and writing the hidden list it read at the start showed again what was hidden meanwhile
  // (Receive's address, a send's change, Hide Address) (audit 2026-12-13 money M2).
  await withSpendingLock(account.id, async () => {
    const now = await spendingState(account.id);
    const hidden = new Set(now.hidden);
    const covered = [];
    // the empty ones passed over, past the ends as they are now, hidden by K: back once paid (K audit
    // 2026-12-08-4 L26)
    for (let index = now.maxIndex + 1; index <= highest; index += 1) if (!found.has(index)) { hidden.add(index); covered.push(index); }
    for (let n = now.qMaxIndex + 1; n <= quantumHighest; n += 1) if (!quantumFound.has(QUANTUM_INDEX_BASE + n)) { hidden.add(QUANTUM_INDEX_BASE + n); covered.push(QUANTUM_INDEX_BASE + n); }
    // "all" (Discover Addresses, a restore) shows every match; "newOnly" (the Wallet tab's scan, K iOS
    // AddressScan) only matches past what was revealed when it started - an address you hid stays hidden
    for (const index of [...found, ...quantumFound]) {
      const beyond = isQuantumIndex(index) ? chainLocalIndex(index) > state.qMaxIndex : index > state.maxIndex;
      if (reveal === "all" || beyond) hidden.delete(index);
    }
    return writeSpendingState(account.id, { maxIndex: highest, qMaxIndex: quantumHighest, hidden: [...hidden], autoHidden: [...now.autoHidden, ...covered] });
  });
  const cached = (await cachedAddresses(account.id)) || { accountId: account.id, main: null, spending: {} };
  const spending = { ...(cached.spending || {}) };
  for (let index = 0; index <= highest; index += 1) if (addresses[index]) spending[index] = addresses[index];
  for (let n = 0; n <= quantumHighest; n += 1) if (quantumAddresses[QUANTUM_INDEX_BASE + n]) spending[QUANTUM_INDEX_BASE + n] = quantumAddresses[QUANTUM_INDEX_BASE + n];
  await setLocal(addressCacheKey(account.id), { ...cached, spending });
  return found.size + quantumFound.size;
}

// --- Explorer -----------------------------------------------------------------------------

// The block explorer "view transaction" links open in - Settings > Advanced > Kaspa Explorer:
// K Explorer and iOS's two (KaspaExplorer), K Explorer by default as K iOS and K-Desktop.
//
// K Explorer (K iOS bfb902b7, K-Desktop's ui/explorer.js) is K's own explorer screen; the extension
// has none, so its links open K Explorer on K's website, desktop.kachat.app, with K-Desktop's own
// link form (#explorer/tx/<id>, #explorer/address/<address>; owner 2026-11-30: "have it basically
// route to the desktop version of it website"). Since K-Desktop build 386 (ff72a53) the site opens
// them read-only with no account open, so K Explorer is the default (K bfb902b7).
export const K_EXPLORER_SITE = "https://desktop.kachat.app/";
export const EXPLORERS = Object.freeze({
  k: { name: "K Explorer", tx: `${K_EXPLORER_SITE}#explorer/tx/`, address: `${K_EXPLORER_SITE}#explorer/address/` },
  kaspaStream: { name: "kaspa.stream", tx: "https://kaspa.stream/transactions/", address: "https://kaspa.stream/addresses/" },
  kaspaOrg: { name: "explorer.kaspa.org", tx: "https://explorer.kaspa.org/txs/", address: "https://explorer.kaspa.org/addresses/" },
});
// K Explorer is the default (K bfb902b7, K-Desktop's DEFAULT_KASPA_EXPLORER); a choice made in
// Settings is kept
export const DEFAULT_EXPLORER = "k";
let explorerId = DEFAULT_EXPLORER;
export function useExplorer(id) { explorerId = EXPLORERS[id] ? id : DEFAULT_EXPLORER; }
export function currentExplorer() { return explorerId; }
// On testnet every link goes to tn10.kaspa.stream, whichever explorer is picked (iOS 421a832):
// desktop.kachat.app is a mainnet site.
export function explorerTxUrl(txid) {
  return IS_TESTNET ? `https://tn10.kaspa.stream/transactions/${txid}` : `${EXPLORERS[explorerId].tx}${encodeURIComponent(String(txid || ""))}`;
}
export function explorerAddressUrl(address) {
  if (IS_TESTNET) return `https://tn10.kaspa.stream/addresses/${encodeURIComponent(address)}`;
  // K-Desktop's route reads the address back with decodeURIComponent; the others take it as is
  return `${EXPLORERS[explorerId].address}${explorerId === "k" ? encodeURIComponent(String(address || "")) : address}`;
}

// --- Unfinished .kas transfers ----------------------------------------------------------------
//
// K reads no .kas names since 5.4 (K iOS 518fdc8c: .kachat only), and starts no .kas transfer. A
// transfer started before then whose commit went out without its reveal still holds 2 KAS only its
// saved redeem script can spend: the reveal is finished here (K-Desktop d570abd
// engine/kns-reveal-recovery.js, iOS KNSRevealRecovery, audit 2026-11-24 #4), on its own when the
// Wallet tab refreshes (at most every 5 minutes), else from Your Usernames' Finish Transfer. The
// module drops a record itself once its reveal landed or its commit is found gone twice in a row.

// The recovery module expects the engine's wallet object; this is the same shape for one source.
async function knsEngine(source, reviewed = null) {
  const from = await sourceWallet(source, reviewed);
  const k = await kaspa();
  const engine = {
    accountId: from.accountId,
    kaspa: k,
    rpc: await connection(),
    address: from.address,
    privateKey: new k.PrivateKey(from.privateKeyHex),
    privateKeyHex: from.privateKeyHex,
    async connect() { engine.rpc = await connection(); return engine.rpc; },
    withRpc: (fn) => withRpc(fn),
  };
  return engine;
}

const recordSource = (record) => (record.source?.kind === "spending" ? { kind: "spending", index: record.source.index } : { kind: "main" });

/** Records this recent may still be with the send that made them (the module's own 10 minutes). */
const REVEAL_LEFT_TO_SENDER_MS = 10 * 60_000;
/** The Wallet tab refreshes often; the recovery looks at most this often (K-Desktop d570abd). */
const REVEAL_RESUME_EVERY_MS = 5 * 60_000;
let resumingReveals = false;
let lastRevealResume = 0;

/**
 * Sends the reveal of any .kas commit left on chain without one, for the active account. No
 * password prompt: the reveal is the second half of the transfer the password already approved, and
 * the deposit it spends goes back to the owner. The keys come from the vault at the time, so nothing
 * runs while it's locked.
 */
export async function resumeDomainReveals() {
  if (resumingReveals || Date.now() - lastRevealResume < REVEAL_RESUME_EVERY_MS) return;
  resumingReveals = true;
  lastRevealResume = Date.now();
  try {
    const account = await activeAccountSecrets();
    for (const record of await pendingDomainTransfers()) {
      if (Date.now() - Number(record.createdAt || 0) < REVEAL_LEFT_TO_SENDER_MS) continue;
      if ((await activeAccountSecrets()).id !== account.id) return;
      try {
        const engine = await knsEngine(recordSource(record), { address: record.source?.address, accountId: account.id });
        const outcome = await resumeKnsTransfer({ engine, record, signer: { privateKey: engine.privateKey, address: engine.address }, log: logInfo });
        logInfo("[K] unfinished .kas transfer:", record.domain, outcome);
      } catch (error) {
        logWarn("[K] reveal of a commit left without one failed again:", error);
      }
    }
  } catch (error) {
    logWarn("[K] unfinished .kas transfers:", error);
  } finally {
    resumingReveals = false;
  }
}

/** Unfinished .kas transfers (commit sent, reveal not yet) of the active account on this network. */
export async function pendingDomainTransfers() {
  const account = await activeAccountSecrets();
  // Kept when an account is deleted, on purpose: the commit holds 2 KAS only these words can reveal.
  // So an account imported again (a new id) finds its own by the address that sent them.
  const cache = await cachedAddresses(account.id);
  const mine = new Set([cache?.main, ...Object.values(cache?.spending || {})].filter(Boolean));
  return (await listPendingKnsTransfers()).filter((r) => !r.source?.accountId || r.source.accountId === account.id || mine.has(r.source?.address));
}

/** Finishes an unfinished transfer: reveals its commit with the key that sent it.
 *  -> "revealed" | "settled" (already revealed, or its commit is gone) | "waiting" (try again later) */
export async function finishDomainTransfer(record) {
  // the record's own fields: the name being moved and who gets it
  await confirmSpend({ title: "Finish Transfer", amountText: String(record?.domain || "Domain transfer"), recipient: record?.recipient || "" });
  const engine = await knsEngine(recordSource(record));
  return resumeKnsTransfer({ engine, record, signer: { privateKey: engine.privateKey, address: engine.address }, log: logInfo });
}

// --- Chatting address picker (iOS ChattingAddressPickerView) ---------------------------------

/**
 * Import's search, before there's an account (KaPay iOS 018e634 WalletManager.findImportAccounts):
 * every wallet type's addresses (import-search.js IMPORT_WALLET_TYPES) in one balance read, a history
 * probe of each type's #0, and every address's last use in one question, 5 s at most (K iOS 03fbc59c).
 * -> { accounts }: the addresses with funds or history, likeliest first (rankImportCandidates, then an
 * account already here, or the one K writes notes to itself from), empty when nothing has any activity.
 * null when the words are invalid or the balances couldn't be read. `knownAddresses`: this browser's accounts.
 */
export async function findImportAccounts(phrase, passphrase = "", { knownAddresses = [] } = {}) {
  try {
    const candidates = await importCandidates(phrase, passphrase, (type) => type.depth);
    if (!candidates.length) return null;
    const addresses = candidates.map((c) => c.address);
    const [balances, usedAtZero, lastUsed] = await Promise.all([
      balancesFor(addresses).catch(() => null),
      addressesWithHistory(candidates.filter((c) => c.index === 0).map((c) => c.address)),
      Promise.race([addressesLastUsed(addresses, { timeoutMs: 5000 }).catch(() => null), new Promise((resolve) => { setTimeout(resolve, 5000, null); })]),
    ]);
    if (!balances) return null;
    const known = new Set(knownAddresses.filter(Boolean).map((address) => String(address).toLowerCase()));
    const found = rankImportCandidates(candidates, balances, importAddressesWithHistory(candidates, usedAtZero, lastUsed));
    const indexerUrl = IS_TESTNET ? null : getEndpoint("kasiaIndexer");
    return {
      accounts: await likeliestImportFirst(found, {
        isKnown: (address) => known.has(String(address).toLowerCase()),
        hasNotes: (address) => hasSavedHandshakeNote(address, { indexerUrl }),
      }),
    };
  } catch {
    return null;
  }
}

/** Address #0 of every wallet type these words could be: the rows "See Every Wallet Type" offers.
 *  Needs no network. */
export async function importAddressesAtZero(phrase, passphrase = "") {
  try {
    const rows = await importCandidates(phrase, passphrase, () => 1);
    return rows.map((row) => ({ ...row, balanceSompi: 0n, hasHistory: false }));
  } catch {
    return [];
  }
}

async function importCandidates(phrase, passphrase, countOf) {
  const k = await kaspa();
  // NFKD, as the account will be stored and as iOS derives it (audit EXT-010)
  const normalized = String(passphrase || "").normalize("NFKD");
  const candidates = [];
  for (const type of IMPORT_WALLET_TYPES) {
    const derived = await deriveIdentityAddressRange(k, phrase, normalized, { family: type.family, start: 0, count: countOf(type) });
    for (const { index, address } of derived) candidates.push({ family: type.family, index, address });
  }
  return candidates;
}

/** The addresses with at least one transaction (REST transactions-count, 8 s each). Nothing is
 *  remembered - there's no account yet - and a failed probe counts as no history: this only ranks
 *  what import shows first, and every wallet type stays one tap away. */
async function addressesWithHistory(addresses) {
  const answers = await Promise.all(addresses.map(async (address) => {
    try {
      const response = await fetch(`${restBase()}/addresses/${encodeURIComponent(address)}/transactions-count`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!response.ok) return null;
      return Number((await response.json())?.total ?? 0) > 0 ? address : null;
    } catch {
      return null;
    }
  }));
  return new Set(answers.filter(Boolean));
}

/**
 * Identity addresses `start..start+count-1` of the active account's family, each with its
 * balance (the picker adds their .kachat names). Listed when they hold something, are index 0, or
 * are current.
 * `scansFurther` false: a single-address wallet type (Chainge, KaChat-Desktop Build 277), whose
 * only address is #0.
 */
export async function scanIdentityAddresses(start = 0, count = 50) {
  const account = await activeAccountSecrets();
  const k = await kaspa();
  const scansFurther = sourceFamilySupportsIndexScan(account.family);
  const rows = [];
  for (let index = start; index < start + count; index += 1) {
    if (index > 0 && !scansFurther) break;
    const derived = await importMnemonicWithFamily(k, account.mnemonic, account.passphrase, { family: account.family, index });
    rows.push({ index, address: derived.address });
  }
  const balancesByAddress = await balancesFor(rows.map((r) => r.address));
  for (const row of rows) row.balanceSompi = balancesByAddress[row.address] ?? 0n;
  return { rows, currentIndex: account.identityIndex || 0, scansFurther };
}

// --- Website connect --------------------------------------------------------------------------

/** The chatting address and public key a website sees for an account. */
/** A regular spending address of an account, with its public key (Trestly's connect, where the
 *  address is picked): derived from that account's words, never from a cache. */
export async function spendingIdentityFor(accountId, index) {
  if (!Number.isInteger(index) || index < 0 || isQuantumIndex(index)) throw new Error("Only a regular address can be connected here.");
  const from = await sourceWallet({ kind: "spending", index, accountId });
  const k = await kaspa();
  return { address: from.address, publicKey: String(new k.PrivateKey(from.privateKeyHex).toPublicKey().toString()) };
}

export async function identityFor(accountId) {
  const from = await sourceWallet({ kind: "main", accountId });
  const k = await kaspa();
  return { address: from.address, publicKey: String(new k.PrivateKey(from.privateKeyHex).toPublicKey().toString()) };
}

/**
 * Signs `message` with the account's chatting key, the Kaspa wallet standard (Schnorr over
 * blake2b("PersonalMessageSigningHash", message)) - what KasWare's signMessage produces.
 */
export async function signMessage(accountId, message, { address = null } = {}) {
  // `address`: the one the site was connected to and the screen shows - the key is checked against
  // it at signing, as a send's is (SOURCE_CHANGED; audit 2026-12-05 K3)
  const from = await sourceWallet({ kind: "main", accountId }, address ? { address, accountId } : null);
  const k = await kaspa();
  return String(k.signMessage({ message: String(message), privateKey: from.privateKeyHex }));
}

// --- KasSigner kpubs: only to find what Cold Storage left (removeColdStorageData) -------------

/** Receive-chain addresses start..end-1 of a kpub (iOS: kpub -> 0 -> i; change chain unused). */
export async function kpubAddresses(kpub, start, end) {
  const k = await kaspa();
  // The same kpub gives kaspatest: addresses on testnet (iOS: only the prefix changes).
  return k.PublicKeyGenerator.fromXPub(String(kpub).trim()).receiveAddressAsStrings(NETWORK_ID, start, end);
}

export { QUANTUM_INDEX_BASE, isQuantumIndex };

// --- .kachat names (testnet) --------------------------------------------------------------


/**
 * The node side of the engine object engine/kachat-names was written against on desktop
 * (KaspaEngine.currentDagPoint, getUtxosWithCovenants, utxosForRegistry, submitRpcTransaction).
 * No key: the signer is bound separately (chattingSigner).
 */
export function namesNodeMethods() {
  // What the bound Kaspa module last built (recording()): a names broadcast's coins are held like a
  // send's (KaPay iOS 1652437: .kachat names, profile records and combines too).
  let built = null;
  const methods = {
    log: logInfo,
    connect: () => connection(),
    /** The bound Kaspa module, noting what each build spends (kachat-names.js bind). */
    recording(kaspaModule) {
      built = kaspaModule ? recordBuiltInputs(kaspaModule) : null;
      return built ? built.kaspa : kaspaModule;
    },
    /** The node call wrapper; a broadcast a node takes holds the coins its build spent, at the
     *  bound address (called on the engine object, so `this.address` is the signer's). */
    async withRpc(fn, options) {
      const keys = built && /broadcast$/i.test(String(options?.label || "")) ? built.keys() : null;
      const result = await withRpc(fn);
      if (keys?.length) await holdSubmittedCoins(keys, this?.address || "");
      return result;
    },
    async currentDagPoint() {
      return withRpc(async (node) => {
        const dag = await node.getBlockDagInfo();
        let networkId = String(dag?.network ?? dag?.networkId ?? "");
        if (!networkId) networkId = String((await node.getServerInfo())?.networkId ?? "");
        const point = { networkId, virtualDaaScore: BigInt(dag?.virtualDaaScore ?? 0), pastMedianTime: BigInt(dag?.pastMedianTime ?? 0) };
        return point;
      });
    },
    async currentVirtualDaaScore() {
      try { return (await methods.currentDagPoint()).virtualDaaScore; } catch { return null; }
    },
    async getUtxosWithCovenants(addresses, { includeJustSpent = false } = {}) {
      // every window's held coins on the engine's just-spent list first, then left out, as iOS's
      // unreservedUtxos (KaPay iOS 1652437) and K-Desktop's engine; `includeJustSpent`: every coin
      // the node lists, held ones too (a resent claim's commit, audit 2026-12-13 K2)
      try { await currentHolds(); } catch { /* the engine keeps the list it has */ }
      const list = [...new Set((addresses || []).map(String).filter(Boolean))];
      const out = [];
      for (let start = 0; start < list.length; start += 50) {
        // a node answering amounts above the Kaspa supply is refused (iOS 283cd28, IOS-020)
        const response = await withRpc(async (node) => checkedUtxoAnswer(await node.getUtxosByAddresses(list.slice(start, start + 50))));
        for (const e of response?.entries || []) out.push(plainUtxo(e));
      }
      return includeJustSpent ? out : excludeJustSpentUtxos(out);
    },
    utxosForRegistry: (addresses) => methods.getUtxosWithCovenants(addresses),
    /** The node's own fee estimate (GetFeeEstimate; iOS e426432): `{ priority: { feerate,
     *  seconds }, normal: { feerate, seconds } }` - the priority bucket and the first normal one.
     *  Throws when no node answers; the .kachat actions then fall back to the REST API. */
    async getFeeEstimate() {
      const response = await withRpc(async (node) => {
        if (typeof node?.getFeeEstimate !== "function") throw new Error("This node client has no GetFeeEstimate.");
        return node.getFeeEstimate({});
      });
      const estimate = response?.estimate ?? response;
      const bucket = (b) => {
        const feerate = Number(b?.feerate);
        const seconds = Number(b?.estimatedSeconds ?? b?.estimated_seconds ?? 0);
        return Number.isFinite(feerate) && feerate > 0 ? { feerate, seconds: Number.isFinite(seconds) ? seconds : 0 } : null;
      };
      const priority = bucket(estimate?.priorityBucket ?? estimate?.priority_bucket);
      if (!priority) throw new Error("The node sent no fee estimate.");
      const normalList = estimate?.normalBuckets ?? estimate?.normal_buckets;
      const normal = (Array.isArray(normalList) ? bucket(normalList[0]) : null) ?? priority;
      return { priority, normal };
    },
    /** The mempool entry of `txId`, or null when no node holds it (or none answers). */
    async getMempoolEntry(txId) {
      const id = String(txId || "").trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(id)) return null;
      try {
        const response = await withRpc(async (node) => {
          if (typeof node?.getMempoolEntry !== "function") return null;
          return node.getMempoolEntry({ transactionId: id, includeOrphanPool: true, filterTransactionPool: false });
        });
        return response?.mempoolEntry || response?.entry || null;
      } catch {
        return null;
      }
    },
    /** Submits an SDK transaction; a submit whose answer was lost but whose transaction the
     *  network has counts as sent (iOS 9139e88, IOS-014): `expectedTxId` (the core's own id) is
     *  looked up before it fails. */
    async submitRpcTransaction(transaction, { expectedTxId = null } = {}) {
      let localId = expectedTxId ? String(expectedTxId) : null;
      if (!localId) {
        try { localId = transaction?.id ? String(transaction.id) : null; } catch { localId = null; }
      }
      // its coins held once it's out (KaPay iOS 1652437 submitRpcTransaction), not after "Not
      // confirmed" (KaPay iOS 2da5f4b)
      const spends = transactionInputKeys(transaction);
      const txid = await submitConfirmingAcceptance({
        withRpc,
        // a socket that drops mid-submit is a lost answer, looked up before it fails (audit 2026-11-13)
        submit: (node, { allowOrphan = false } = {}) => submittingAsLost(node).submitTransaction({ transaction, allowOrphan }),
        txid: localId,
        spends,
        label: "Transaction submit",
        log: logInfo,
      });
      await holdSubmittedCoins(spends, this?.address || "");
      return txid;
    },
    /** The fee (BigInt sompi) of a 0.2 KAS self-transfer from the bound address carrying
     *  `payloadBytes` of payload (optionally only from `selectedOutpoints`); null when unknown.
     *  Quotes a .kachat profile record before it is saved (iOS profileFee). Called on the engine
     *  object, so `this` holds the bound signer's kaspa and address. */
    async estimatePayloadFeeSompi(payloadBytes = 0, selectedOutpoints = null) {
      if (!this.kaspa || !this.address) return null;
      const detail = await estimateOnchainFeeDetail({
        kaspa: this.kaspa, rpc: await connection(), withRpc, sourceAddress: this.address,
        amountKas: "0.2", payloadBytes, selectedOutpoints,
      });
      return detail ? detail.feeSompi : null;
    },
  };
  return methods;
}

/** The active account's chatting address and its key - what .kachat names are owned and signed by
 *  (and payment requests). Both from the same read of the vault, with that account's id. */
export async function chattingSigner() {
  const from = await sourceWallet({ kind: "main" });
  return { accountId: from.accountId, address: from.address, privateKeyHex: from.privateKeyHex, kaspa: await kaspa() };
}
