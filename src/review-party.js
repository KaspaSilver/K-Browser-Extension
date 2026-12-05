// One side of a send on its Review, To or From (K iOS 46bde0ad SendReviewParty, K-Desktop 76e344e
// reviewPartyHtml; owner 2026-12-01), on every send's Review: the picture, then the "To" / "From"
// label, the name and the whole address, left-aligned. The address is never cut: it's the last check
// before money moves, so every character is there to compare. The picture is the photo you gave the
// address in Contacts, else the default one: a send never looks anyone's picture up. The name is the
// one typed or known, else its username, filled in when the registry answers, else `fallbackName`.
// A username shows only once it resolves back to this address, live on the chain (kachatLabelOf):
// an indexer's word alone could put a known name on a scammer's address (audit 2026-12-05 U2).

import { esc } from "./ui.js";
import { addressAvatarHtml } from "./address-book.js";
import { kachatLabelOf } from "./kachat-names.js";
import { kachatLabel } from "./kachat-label.js";

// address -> its username, "" for none (asked once per open popup)
const usernames = new Map();
const keyOf = (address) => String(address || "").toLowerCase();

/** `name`: typed or saved, it always wins. `fallbackName`: shown while there's no username. */
export function reviewPartyHtml({ label, address = "", name = null, fallbackName = null } = {}) {
  const key = keyOf(address);
  const username = usernames.get(key);
  const shown = name || (username ? kachatLabel(username) : "") || fallbackName || "";
  return `<div class="ss-review-row ss-review-party">
    ${addressAvatarHtml(address, 44)}
    <span class="ss-review-party-text">
      <span class="ss-review-label">${esc(label)}</span>
      <strong class="ss-review-party-name"${name || !key ? "" : ` data-party-name="${esc(key)}"`}${shown ? "" : " hidden"}>${esc(shown)}</strong>
      <span class="ss-review-party-address mono">${esc(address)}</span>
    </span>
  </div>`;
}

/** The usernames `root`'s rows still wait for, each asked once; a late one lands on whatever Review
 *  shows that address by then. */
export function fillReviewParties(root) {
  for (const el of root?.querySelectorAll?.("[data-party-name]") || []) {
    const key = el.dataset.partyName;
    if (usernames.has(key)) continue;
    usernames.set(key, "");
    kachatLabelOf(key).then((label) => {
      if (!label) { usernames.delete(key); return; }
      usernames.set(key, label);
      for (const row of document.querySelectorAll("[data-party-name]")) {
        if (row.dataset.partyName !== key) continue;
        row.textContent = kachatLabel(label);
        row.hidden = false;
      }
    }, () => usernames.delete(key));
  }
}
