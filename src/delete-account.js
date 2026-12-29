// The Delete Account warning (KaPay iOS 99ab88a DeleteAccountSheet), the same for Settings and the
// sign-in screen's Delete: what can't be undone, a way to the 12 or 24 words (or, for an account
// that still owes its backup, to the backup steps), then Delete Account and Cancel. Deleting is never
// blocked: an empty account someone doesn't want shouldn't have to be backed up first.

import { esc, ICONS, showSheet } from "./ui.js";
import { formatKas } from "./wallet.js";
import { KAS_UNIT, reencodeAddress } from "./net.js";
import { formatKusdt } from "../shared/engine/kusdt.js";
import { hasEverHeldKusdt } from "../shared/engine/kusdt-store.js";

// exclamationmark.triangle.fill
const TRIANGLE = '<svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.3 3.6a2 2 0 0 1 3.4 0l8.4 14.6a2 2 0 0 1-1.7 3H3.6a2 2 0 0 1-1.7-3z" fill="#ff453a"/><path d="M12 9v5" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="17.2" r="1.3" fill="#fff"/></svg>';
// wallet.bifold
const WALLET = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18M16 14.5h2"/></svg>';
// exclamationmark.shield
const SHIELD = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l8 3v6c0 5-3.4 9.1-8 10.5-4.6-1.4-8-5.5-8-10.5v-6z"/><path d="M12 8v5M12 16.5v.01"/></svg>';

/**
 * kUSDT isn't in the Total Balance (K iOS 3404f8b7, audit 2026-12-29): how much there is when it's known (`units`,
 * the open account's), else that it isn't counted when this browser ever kept any for the account, else "".
 */
export function kusdtNotCountedText(address, units = null) {
  if (units != null) return units > 0n ? `Not counted here: ${formatKusdt(units)}.` : "";
  const chatting = String(address || "");
  if (!chatting) return "";
  try {
    const held = [chatting, reencodeAddress(chatting, "kaspa"), reencodeAddress(chatting, "kaspatest")].some((each) => each && hasEverHeldKusdt(localStorage, each));
    return held ? "kUSDT isn't counted here." : "";
  } catch { return ""; }
}

/**
 * @param {object} opts
 * @param {string} opts.confirmSubtitle  what goes: the Delete row's second line
 * @param {boolean} [opts.notBackedUp]   the account hasn't finished the backup steps
 * @param {Function} [opts.onBackUp]     Settings only: into the backup steps
 * @param {Function} [opts.onViewSeed]   Settings only: View 12 or 24 Words and Passphrase
 * @param {Promise<bigint|null>} [opts.total]  the account's Total Balance as it is read (K iOS
 *                                     1c54aa68): a spinner until it answers, "Couldn't check" for null
 * @param {string} [opts.kusdtNote]      under the total: the kUSDT it leaves out (kusdtNotCountedText)
 * @param {Function} opts.onConfirm
 */
export function showDeleteAccountSheet({ confirmSubtitle, notBackedUp = false, onBackUp = null, onViewSeed = null, total = null, kusdtNote = "", onConfirm }) {
  const rows = [];
  if (notBackedUp && onBackUp) {
    rows.push({ label: "Back Up Account", subtitle: "Write down your 12 or 24 words before you delete.", icon: SHIELD, onClick: onBackUp });
  } else if (onViewSeed) {
    rows.push({ label: "View 12 or 24 Words and Passphrase", subtitle: "The passphrase shows too, if this account has one.", icon: ICONS.key, onClick: onViewSeed });
  }
  rows.push({ label: "Delete Account", subtitle: confirmSubtitle, icon: ICONS.trash, danger: true, onClick: onConfirm });
  showSheet({
    title: "",
    headerHtml: `
      <div class="delete-warning">
        ${TRIANGLE}
        <div class="sheet-title">Delete Account</div>
        ${notBackedUp ? `<p class="delete-warning-alert">This account isn't backed up. If you delete it now, it and its funds can never be recovered.</p>` : ""}
        ${notBackedUp && !onBackUp ? '<p class="muted small">To back it up first, sign in to it and use the backup banner at the top of Settings.</p>' : ""}
        <p class="muted small">${esc("Make sure your 12 or 24 words are backed up, and your passphrase too if you have one. They are the only way to recover this account and its funds.")}</p>
        ${total ? `<div class="delete-total" data-delete-total>
          <span class="delete-total-icon">${WALLET}</span>
          <span class="delete-total-copy"><span class="muted">Total Balance</span><strong data-delete-total-value><span class="spinner small-spin" aria-label="Checking"></span></strong></span>
        </div>` : ""}
        ${kusdtNote ? `<p class="delete-total-note" data-delete-kusdt>${esc(kusdtNote)}</p>` : ""}
      </div>`,
    rows,
  });
  // filled once the read answers, into this warning's own card only: another account's warning may be
  // open by then, and a late "0 KAS" read as safe to delete (audit 2026-12-13 M2)
  const card = document.querySelector("[data-delete-total]");
  total?.then((sompi) => paintTotal(card, sompi), () => paintTotal(card, null));
}

function paintTotal(card, sompi) {
  const value = card?.isConnected ? card.querySelector("[data-delete-total-value]") : null;
  if (!value) return;
  if (sompi == null) {
    value.textContent = "Couldn't check";
    card.classList.add("unknown");
  } else {
    value.textContent = `${formatKas(sompi, 8)} ${KAS_UNIT}`;
    card.classList.toggle("empty", sompi === 0n);
  }
}
