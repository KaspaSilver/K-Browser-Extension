// The one .kachat names runtime of the wallet (iOS KachatNamesService.shared /
// KachatNamesRegistry.shared / KachatNamesActions.shared, KaChat-Desktop ui/kachat-names-runtime.js):
// a single service, registry and actions instance, so the .kachat screens, name resolution, Your
// Domains and the profile hero all read the same registry and see the same registrations in flight.
//
// The .kachat UI is on for every network (iOS 7227d69: mainnet shows the same screens, empty,
// under "Coming soon"); the registry is live only where it is launched - testnet-10 for now. On
// mainnet the runtime answers null, so nothing reads or writes a registry there.
//
// The registry needs no key: it reads the chain walker (or a names indexer) and is shared by name
// lookups. Actions sign with the active account's chatting address - the signer is bound when a
// .kachat screen or the home screen asks for the runtime, and forgotten on lock or account switch.

import { getEndpoint } from "../shared/engine/endpoints.js";
import { KachatNamesService } from "../shared/engine/kachat-names/service.js";
import { KachatNamesRegistry } from "../shared/engine/kachat-names/registry.js";
import { KachatNamesActions, registrationsStorageKey } from "../shared/engine/kachat-names/actions.js";
import { unhex32 } from "../shared/engine/kachat-names/codec.js";
import { chattingSigner, namesNodeMethods, cachedAddresses, privateKeyHex, knownUsedAddresses, addressUsed } from "./wallet.js";
import { readAccounts } from "./vault.js";
import { logInfo } from "./log.js";
import { labelResolvingTo } from "./kachat-resolve.js";

const localStorageAdapter = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage full: the next refresh re-walks */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* nothing to drop */ } },
};

// The claims list (commit and register, with each claim's salt) is one localStorage key that every K
// window writes whole from what it holds in memory: a window that loaded it before another window
// started a claim wrote that claim, and its salt, away - the commit's ~0.2 KAS then stuck (audit
// 2026-12-13 K1). Writes through here keep the claims this window never knew of: the ones another
// window added after this one first read the list. Claims this window knew and finished still go.
export function mergeClaimsText(incomingText, storedText, known) {
  let incoming;
  let stored;
  try { incoming = JSON.parse(incomingText) || {}; } catch { return incomingText; }
  try { stored = JSON.parse(storedText || "{}") || {}; } catch { stored = {}; }
  if (typeof incoming !== "object" || Array.isArray(incoming) || typeof stored !== "object" || Array.isArray(stored)) return incomingText;
  for (const [wallet, list] of Object.entries(stored)) {
    if (!Array.isArray(list)) continue;
    const mine = Array.isArray(incoming[wallet]) ? incoming[wallet] : [];
    const ids = new Set(mine.map((r) => r?.id));
    const theirs = list.filter((r) => r && typeof r.id === "string" && !ids.has(r.id) && !known.has(r.id));
    if (theirs.length) incoming[wallet] = [...mine, ...theirs];
  }
  return JSON.stringify(incoming);
}
const claimIds = (text) => {
  try {
    const all = JSON.parse(text || "{}") || {};
    return Object.values(all).flatMap((list) => (Array.isArray(list) ? list.map((r) => r?.id).filter((id) => typeof id === "string") : []));
  } catch { return []; }
};
const knownClaims = new Set();
let claimsLoaded = false;
const claimsStorageAdapter = {
  get(key) {
    const text = localStorageAdapter.get(key);
    // what this window knows: the list as it first read it
    if (key === registrationsStorageKey && !claimsLoaded) { claimsLoaded = true; for (const id of claimIds(text)) knownClaims.add(id); }
    return text;
  },
  set(key, value) {
    if (key !== registrationsStorageKey) { localStorageAdapter.set(key, value); return; }
    const merged = mergeClaimsText(value, localStorageAdapter.get(key), knownClaims);
    for (const id of claimIds(value)) knownClaims.add(id);
    localStorageAdapter.set(key, merged);
  },
  remove(key) { localStorageAdapter.remove(key); },
};

/** Whether this network has a live registry the wallet reads and transacts with (iOS isLaunched):
 *  both networks since mainnet v1 (registry 348bd2c8, iOS ef6b21e). */
export const kachatLaunched = KachatNamesService.isLaunched;
/** The registry is live here - the same as `kachatLaunched`. */
export const kachatLive = kachatLaunched;

// The engine object the service and actions hold: the node methods, plus the signer once bound.
// Made on first use (names.js -> here -> wallet.js -> names.js is an import cycle).
let engine = null;
let service = null;
let registry = null;
let actions = null;
let boundAddress = null;

// The wallet's other addresses for the actions (iOS 881ada6): a name on a spending address is
// acted on with that address's key. Filled when the signer is bound; spending keys are derived only
// for the action that needs one (prepareSigner). No KasSigner addresses: Cold Storage is in the K
// app since 2026-12-07.
const walletState = { spending: [], keys: new Map(), used: new Set() };
const walletHooks = {
  spendingAddresses: () => walletState.spending,
  spendingPrivateKey: (index) => walletState.keys.get(index) ?? null,
  kasSignerAddresses: () => [],
  // A wallet's names are on all its addresses (iOS d1026de, IOS-085): the .kachat lists look up
  // every spending address that was ever used. "Used" is for good, so the remembered answer
  // counts; an unknown one is probed once (and remembered when used).
  spendingMaxIndex: () => walletState.spending.reduce((max, e) => Math.max(max, e.index), -1),
  cachedSpendingAddressUsed: (address) => (walletState.used.has(address) ? true : null),
  spendingAddressUsed: async (address) => {
    const used = await addressUsed(address);
    if (used === true) walletState.used.add(address);
    return used;
  },
};

async function loadWalletAddresses() {
  try {
    const view = await readAccounts();
    const cached = await cachedAddresses(view?.activeAccountId);
    walletState.spending = Object.entries(cached?.spending || {}).map(([index, address]) => ({ index: Number(index), address }));
  } catch { walletState.spending = []; }
  try { walletState.used = new Set(await knownUsedAddresses()); } catch { walletState.used = new Set(); }
}

/** A spending address's key, ready for the engine's synchronous `spendingPrivateKey` hook. The
 *  address this wallet listed for that index is the one the key must open: an account switched in
 *  another window since is refused (wallet.js SOURCE_CHANGED, audit 2026-11-07). */
async function loadSpendingKey(index) {
  if (Number.isInteger(index) && !walletState.keys.has(index)) {
    const fromAddress = walletState.spending.find((s) => s.index === index)?.address || null;
    walletState.keys.set(index, await privateKeyHex({ kind: "spending", index }, { fromAddress }));
  }
}

async function preloadClaimOwners() {
  for (const p of actions?.pending ?? []) {
    try {
      const own = actions.ownAddress(unhex32(String(p.owner)));
      if (own?.kind === "spending") await loadSpendingKey(own.index);
    } catch { /* not this wallet's: the driver leaves it */ }
  }
}

/** Makes ready the keys of this wallet's spending addresses that made `offers` (OfferInfo[]):
 *  withdrawing or returning one signs with the address it was made from, through the engine's
 *  synchronous key hook (iOS d1026de - an offer on any address of the wallet is the wallet's). */
export async function prepareOfferSigners(offers) {
  for (const o of offers ?? []) {
    try {
      const own = actions?.ownAddress(o.buyer);
      if (own?.kind === "spending") await loadSpendingKey(own.index);
    } catch { /* not this wallet's */ }
  }
}

/** Derives the spending key an action signs with when a spending address holds the name. */
export async function prepareSigner(op) {
  const payer = actions?.payerFor(op);
  if (payer?.kind === "spending") await loadSpendingKey(payer.index);
}

// One service, registry and actions on every network. Where the registry isn't launched (mainnet)
// it is inert - `isEnabled` false: reads refuse before any request, refreshes do nothing - and only
// the profile side runs (iOS d36fc42): your own saved record, else GET /profiles/{address} on the
// chat indexer, and saving the kchat:1:profile: record.
function base() {
  if (!service) {
    engine = { ...namesNodeMethods(), kaspa: null, rpc: null, address: null, privateKey: null, privateKeyHex: null };
    service = new KachatNamesService(engine);
    registry = new KachatNamesRegistry({
      manifest: () => service.loadManifest(),
      isEnabled: () => KachatNamesService.isLaunched,
      getUtxosByAddresses: (addresses) => engine.utxosForRegistry(addresses),
      restBase: () => getEndpoint("kaspaApi"),
      indexerBase: () => getEndpoint("kachatNamesIndexer"),
      // the names indexer is only used while it is at most about a minute behind the network;
      // otherwise the registry walks the chain itself (iOS 7aa6c6d)
      virtualDaaScore: () => engine.currentVirtualDaaScore(),
      storage: localStorageAdapter,
      log: logInfo,
    });
    // Username Fees' all-time total for a chain copy saved before day totals existed would walk the
    // whole registry again from the genesis (K iOS 46bde0ad _rebuildFeeDaysIfNeeded): far too much
    // for a popup that closes part way and would start over. The names indexer gives the totals; a
    // figure only such a copy could tell stays "–". New copies keep their day totals as they go.
    registry._rebuildFeeDaysIfNeeded = () => {};
    actions = new KachatNamesActions({ engine, service, registry, storage: claimsStorageAdapter, wallet: walletHooks });
  }
  return { service, registry, actions, engine };
}

/** The shared registry (no key needed) where it is launched, else null. */
export function kachatRegistry() {
  return kachatLaunched ? base().registry : null;
}

/** The shared service (no key needed) where the registry is launched, else null: what
 *  `confirmOnChain` reads the chain with (kachat-resolve.js, KaPay 953b255). */
export function kachatService() {
  return kachatLaunched ? base().service : null;
}

/**
 * The runtime with the active account's chatting address bound as the signer:
 * `{ service, registry, actions, engine }`, or null where the registry isn't launched (mainnet).
 * The wallet must be unlocked.
 */
export async function kachatNames() {
  if (!kachatLaunched) return null;
  return bind();
}

/**
 * The same runtime on every network, for address profiles (iOS d36fc42): `actions.profileFee`,
 * `actions.saveProfile`, `registry.ownProfile`, `registry.identity` (profile-only on mainnet).
 */
export async function kachatProfiles() {
  return bind();
}

async function bind() {
  const runtime = base();
  const signer = await chattingSigner();
  const address = signer.address.toLowerCase();
  // what each build spends is noted, so a broadcast holds its coins (KaPay iOS 1652437)
  engine.kaspa = engine.recording(signer.kaspa);
  engine.address = address;
  engine.privateKey = signer.privateKeyHex;
  engine.privateKeyHex = signer.privateKeyHex;
  if (boundAddress !== address) {
    boundAddress = address;
    walletState.keys.clear();
    if (kachatLaunched) await loadWalletAddresses();
    // A claim keeps signing with the address it started from (iOS eb9b027 ownerSigner): the
    // spending keys of claims in progress are ready before the driver resumes them.
    if (kachatLaunched) await preloadClaimOwners();
    // Another account: its own registrations in flight (the driver keys them by wallet address).
    actions.resume();
  }
  return runtime;
}

/** The chatting address the runtime is bound to now (lowercase), or null - without binding again:
 *  what a sheet notes when the person confirms, so a switch before signing is caught (audit
 *  2026-12-05 U4). */
export function kachatBoundAddress() { return boundAddress; }

/** Drops the bound key (wallet locked, account removed). The registry and its cache stay. */
export function forgetKachatSigner() {
  walletState.keys.clear();
  walletState.spending = [];
  if (!engine) return;
  engine.address = null;
  engine.privateKey = null;
  engine.privateKeyHex = null;
  boundAddress = null;
}

// address -> { label, at }: a label checked to resolve back, kept a minute (audit 2026-12-05 U2)
const checkedLabels = new Map();
const CHECKED_LABEL_MS = 60_000;

/** An address's .kachat label (primary name while active, else its oldest active name), or null.
 *  Only a label that resolves back to this address, its record live on the chain: the registry's
 *  identity() alone is an indexer's word (audit 2026-12-05 U2). */
export async function kachatLabelOf(address) {
  const reg = kachatRegistry();
  if (!reg || !address) return null;
  const key = String(address).trim().toLowerCase();
  const hit = checkedLabels.get(key);
  if (hit && Date.now() - hit.at < CHECKED_LABEL_MS) return hit.label;
  try {
    await reg.refreshIfStale({ maxAge: 300 });
    const label = (await reg.identity(key))?.label || null;
    const checked = label ? await labelResolvingTo(reg, label, key, kachatService()) : null;
    checkedLabels.set(key, { label: checked, at: Date.now() });
    return checked;
  } catch {
    return null;
  }
}

