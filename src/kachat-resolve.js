// A typed .kachat name -> the address money may follow, from one registry answer.
//
// The engine's `resolveHeldOnChain` reads the indexer twice - the address from `resolveHeld`, the
// chain check on a second `lookup` - and nothing ties the two together, so an indexer that answers
// the first with its own owner and the second with the genuine record gets its address through as
// "checked on the chain". Here the address and the check come from the same record: one lookup,
// the same rules as `resolveHeld` (registered, the name typed, not lapsed - refreshing first as
// `_resolve` does), then `confirmOnChain` on that record, whose on-chain fields commit to the
// owner returned. A record read from the chain copy is checked the same way (KaPay iOS 2da5f4b): a
// copy can be hours old, and every send checks the name's record live on chain. No DOM:
// tools/test-kachat-resolve.mjs runs it against a fake registry.

import { Failure, normalize, isValid, nameState, hex } from "../shared/engine/kachat-names/codec.js";
import { Status, addressOf, RegistryState } from "../shared/engine/kachat-names/registry-state.js";
import { templateScript } from "../shared/engine/kachat-names/manifest.js";

const nameRecordScript = (manifest, tracked) => templateScript(manifest.name, nameState(RegistryState.nameFields(tracked)));

/** The record `info` describes, unspent on the chain right now, whichever source answered. The
 *  engine's `confirmOnChain` only checks an indexer's (its chain-copy NameInfo carries no fields, so
 *  they're rebuilt here from the tracked name). Throws when it isn't there.
 *  `sourceKind`: the registry's source when `info` was looked up (`sourceKindOf` just before the
 *  lookup). Which check runs follows the source now, so an answer from a source that has changed
 *  since is refused, never checked the other source's way (audit 2026-12-05 U1). */
export async function confirmLiveOnChain(registry, info, service, { scriptOf = nameRecordScript, sourceKind } = {}) {
  const kind = registry.source?.kind ?? null;
  if (sourceKind !== undefined && kind !== sourceKind) throw new Failure("the registry's source changed during the lookup");
  if (kind === "indexer") return registry.confirmOnChain(info, service);
  const tracked = registry.chainState?.name?.(info.name);
  if (!tracked) throw new Failure("the registry is not loaded");
  // The script checked is the tracked record's, so the owner returned has to be that record's
  // owner, at its outpoint - never another answer's (audit 2026-12-05 U1).
  if (!sameRecord(info, tracked)) throw new Failure("the record isn't the one the chain copy tracks");
  const manifest = await service.loadManifest();
  return service.liveRegistryUtxo({ script: scriptOf(manifest, tracked), outpoint: info.outpoint });
}

/** `info`'s owner is the tracked name's, and its outpoint too when the tracked name carries one. */
function sameRecord(info, tracked) {
  if (typeof tracked.owner !== "string" || !(info?.owner instanceof Uint8Array)) return false;
  if (hex(info.owner) !== tracked.owner.toLowerCase()) return false;
  if (tracked.txid == null) return true;
  const op = info.outpoint;
  return op?.txid instanceof Uint8Array && hex(op.txid) === String(tracked.txid).toLowerCase()
    && Number(op.index) === Number(tracked.index);
}

/** The registry's source right now ("indexer", "chain" or null): taken just before a lookup and
 *  handed to `confirmLiveOnChain` (audit 2026-12-05 U1). */
export const sourceKindOf = (registry) => registry?.source?.kind ?? null;

// How long a walk that reached the live UTXOs counts as the chain as it stands (iOS answersAreCurrent).
const CHAIN_COPY_CURRENT_MS = 120_000;
// The engine's walk gives up after this many rounds (registry-state.js walk), with more to do.
const WALK_MAX_ROUNDS = 64;

/** Whether a registry answer right now reflects the chain as it stands (iOS answersAreCurrent, KaPay
 *  iOS 2da5f4b): an indexer's does (it was checked to be keeping up), the chain copy's only just
 *  after a walk that reached the live UTXOs. Anything that spends or withdraws on a registry answer
 *  asks this first: a copy minutes old can say a name is free that has since been taken. */
export function answersAreCurrent(registry, nowMs = Date.now()) {
  if (registry?.source?.kind === "indexer") return true;
  if (registry?.source?.kind !== "chain" || registry.lastError != null || registry.refreshedAt == null) return false;
  if (nowMs - Number(registry.refreshedAt) >= CHAIN_COPY_CURRENT_MS) return false;
  const walk = registry.lastWalk;
  return Boolean(walk) && !walk.unresolved?.length && walk.rounds < WALK_MAX_ROUNDS;
}

/** The owner of a name that is active or in its grace period, as a `kaspa(test):` address, or null
 *  (not a valid name, not registered, lapsed). The record has to be live on the chain first. Throws when the registry can't be read, the indexer answered for another name, or the
 *  chain doesn't hold its record (the caller shows the lookup as failed). */
export async function resolveHeldChecked(registry, raw, service) {
  const canonical = normalize(raw);
  if (!isValid(canonical)) return null;
  await registry.refreshIfStale();
  const sourceKind = sourceKindOf(registry);
  const found = await registry.lookup(canonical);
  if (found?.kind !== "registered") return null;
  const info = found.info;
  if (info?.name !== canonical) throw new Failure("the indexer answered for another name");
  if (info.status(registry.graceMs, registry._nowMs()) === Status.lapsed) return null;
  await confirmLiveOnChain(registry, info, service, { sourceKind });
  return addressOf(info.owner);
}

/** `label` when it is a name that resolves back to `address` with its record live on the chain
 *  (`resolveHeldChecked`), else null: the label an indexer's identity() gives an address is only
 *  its word, and a Review that says "To: alice" for anyone else's address misleads (audit
 *  2026-12-05 U2). Throws when the registry or the chain can't be read. */
export async function labelResolvingTo(registry, label, address, service) {
  if (!label || !address) return null;
  const owner = await resolveHeldChecked(registry, label, service);
  return owner && owner.toLowerCase() === String(address).trim().toLowerCase() ? label : null;
}

/** Whether a registry answer may withdraw someone's live offer by itself (`withdrawDeclinedOffers`):
 *  only a current chain copy's. `answersAreCurrent` is always true for an indexer, whose word is
 *  never checked on chain here, and a hostile one could have every offer pulled back; the manual
 *  Withdraw stays (audit 2026-12-05 U8). */
export function mayAutoWithdraw(registry, nowMs = Date.now()) {
  return registry?.source?.kind === "chain" && answersAreCurrent(registry, nowMs);
}
