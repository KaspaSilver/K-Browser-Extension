// What the bell keeps out, and which addresses stay quiet - pure, so
// tools/test-ios-bell-received.mjs runs it without the popup.
//
// Clear All and Delete (K iOS a0271930, K-Desktop 0642315 ui/bell-removed.js, later fixes in
// 6dfa609 / caf31b5): a removed row stays gone on this device, by id - a per-account list of
// removed ids, newest 1,000 kept, that bell.record refuses, so the receipt check can't bring one
// back. The wallet keeps receiving: only the row isn't shown again. Clear All takes only the rows
// the bell last drew (caf31b5 walletRowsToClear): one recorded since, never seen, stays. The
// extension's bell has wallet and username rows only (no Posts, no mentions), so none of
// Desktop's cleared-through times.
//
// Each address's own Received switch (K iOS b2d6775c, K-Desktop 0642315 ui/address-activity.js):
// the stored list of silenced addresses, lowercased. Such an address stays out of the bell entirely,
// Kaspa and kUSDT alike (K iOS 46bde0ad, K-Desktop 76e344e, owner 2026-12-01; bell-receipts.js
// listsInBell).

export const BELL_REMOVED_MAX = 1000;

/** A stored id list, oldest first; anything unreadable is an empty one. */
export function parseRemovedIds(raw) {
  let list;
  try { list = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.map((id) => String(id ?? "")).filter(Boolean);
}

/** `list` with `ids` added at the end (oldest first), each once, the newest `max` kept. */
export function rememberRemovedIds(list, ids, max = BELL_REMOVED_MAX) {
  const out = Array.isArray(list) ? list.map(String) : [];
  const known = new Set(out);
  for (const raw of ids || []) {
    const id = String(raw ?? "");
    if (!id || known.has(id)) continue;
    known.add(id);
    out.push(id);
  }
  return out.length > max ? out.slice(out.length - max) : out;
}

/** The rows Clear All takes (K-Desktop caf31b5): only those the bell last drew, when it says which
 *  (`drawnIds`), so a row that arrived after the redraw - never seen - stays. No list: all. */
export function rowsToClear(rows, drawnIds) {
  const all = Array.isArray(rows) ? rows : [];
  if (!Array.isArray(drawnIds)) return all;
  const drawn = new Set(drawnIds.map((id) => String(id ?? "")));
  return all.filter((row) => drawn.has(String(row?.id ?? "")));
}

/** The stored list of silenced addresses as a lowercased set (anything unreadable: none). */
export function parseMutedAddresses(raw) {
  let list = raw;
  if (typeof raw === "string") { try { list = JSON.parse(raw); } catch { list = []; } }
  if (!Array.isArray(list)) return new Set();
  return new Set(list.map((a) => String(a || "").trim().toLowerCase()).filter(Boolean));
}

/** The list to store after turning `address`'s switch on or off (sorted, as K stores it), or null
 *  when nothing changes. */
export function withAddressSwitch(muted, address, on) {
  const key = String(address || "").trim().toLowerCase();
  if (!key) return null;
  const before = muted || new Set();
  const set = new Set(before);
  if (on) set.delete(key); else set.add(key);
  if (set.size === before.size && [...set].every((a) => before.has(a))) return null;
  return [...set].sort();
}

/** How many of an address's newest transactions a receipt look reads (K iOS 01f71184 audit B6,
 *  K-Desktop 14489c5 CATCH_UP_TX_COUNT: 3, not 10). */
export const CATCH_UP_TX_COUNT = 3;
/** ...and up to this many when all of those are newer than the last look (K iOS f5def5c8). */
export const CATCH_UP_DEEPER_COUNT = 10;
