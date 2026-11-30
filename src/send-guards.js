// What a send checks before anything is built (Cold Storage: before its QR is shown), and which
// unfinished .kas transfers are tried again. No DOM and no wallet here, so
// tools/test-send-guards.mjs runs it in node.

import { fitsStorageMass, SMALL_SEND_MASS_MESSAGE } from "../shared/ui/kspt.js";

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

/**
 * Cold Storage's no-change path (KaPay iOS 0799cec, KaChatTransactionBuilder
 * fitsStorageMass(inputAmounts:outputAmounts:[amount])): an unsigned transaction built with no change
 * output - its change folded into the fee, or none left - must fit the storage-mass budget with the
 * recipient's output alone. A small send carved from a bigger coin breaks it without any change
 * (0.03 KAS from one 0.1 KAS coin), and the node would refuse it after KasSigner had signed what the
 * QR showed. shared/ui/kspt.js planSendOutputs doesn't check this, so the built transaction is
 * checked here before its QR is shown. iOS adds another coin first, which lowers that mass; the
 * build (kspt.js) can't be asked to, so the send is refused with kspt's own words, which suggest a
 * larger amount or a compound. -> an Error to show, or null.
 */
export function coldRecipientMassError(unsigned) {
  const outputs = unsigned?.outputs || [];
  if (outputs.length !== 1) return null;
  const inputAmounts = (unsigned.inputs || []).map((input) => BigInt(input.amountSompi));
  const amount = BigInt(unsigned.finalAmountSompi ?? outputs[0].valueSompi);
  return fitsStorageMass(inputAmounts, [amount]) ? null : new Error(SMALL_SEND_MASS_MESSAGE);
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
