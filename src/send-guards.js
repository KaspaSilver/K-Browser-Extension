// What a send checks before anything is built, and which unfinished .kas transfers are tried again. No DOM and no wallet here, so
// tools/test-send-guards.mjs runs it in node.

export const SOURCE_CHANGED = "SOURCE_CHANGED";
export const SOURCE_CHANGED_MESSAGE = "The account changed after you reviewed this. Nothing was sent. Check the From address and try again.";

const lower = (value) => String(value || "").trim().toLowerCase();

/**
 * The error a send throws when the key it would sign with is not the reviewed source's: another
 * KaPay window switched accounts (or changed the chatting address) between the review and the
 * swipe, so account B would pay while A's address is on screen. `reviewed` is { address,
 * accountId }, either may be missing; `derived` is what the vault gives now. Null when they match.
 */
export function sourceChangedError(reviewed, derived) {
  const address = lower(reviewed?.address);
  const accountId = reviewed?.accountId ? String(reviewed.accountId) : "";
  const differs = (address && address !== lower(derived?.address)) || (accountId && accountId !== String(derived?.accountId || ""));
  if (!differs) return null;
  const error = new Error(SOURCE_CHANGED_MESSAGE);
  error.code = SOURCE_CHANGED;
  return error;
}

/** Coin Control's picks as one comparable key ("" for Automatic). */
export function selectionKey(selected) {
  return [...(selected || [])].map(String).sort().join(",");
}

/**
 * Whether a Max pin (the coins and amount Max was worked out from) still belongs to what the review
 * shows: the same From address, fee and coin pick. A pin from before any of those changed must
 * never be sent - the slide is refused and Max worked out again (KaChat-Desktop sendKaspaPinnedMax).
 */
export function maxPinCurrent(pin, { sourceAddress, totalFeeSompi, selection }) {
  if (!pin || !Array.isArray(pin.outpoints) || pin.amountSompi == null) return false;
  return lower(pin.sourceAddress) === lower(sourceAddress)
    && pin.totalFeeSompi === totalFeeSompi
    && pin.selectionKey === selectionKey(selection);
}

/** A send locked to one address but acted on by its index (K-Desktop 6dfa609, audit 2026-11-28
 *  L7): refused when that index's address isn't the one shown (an account switched under it). */
export const LOCKED_SOURCE_NOT_IN_ACCOUNT = "This address isn't part of the account you're signed in to.";

/** True when a locked send must refuse: an expected address was given, the index's address is
 *  known, and it isn't that one (letter case aside). An address that couldn't be worked out says
 *  nothing here - the send itself still checks the key against the address (sourceChangedError). */
export function lockedSourceMismatch({ expectedAddress = null, derivedAddress = null } = {}) {
  if (!lower(expectedAddress) || !lower(derivedAddress)) return false;
  return lower(derivedAddress) !== lower(expectedAddress);
}
