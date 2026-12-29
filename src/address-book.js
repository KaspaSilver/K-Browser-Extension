// Contacts (iOS 00767a4 / cda0d99 AddressBookManager + AddressBookView; named the Address Book
// until KaPay 8118f09): Kaspa addresses you saved with a name you'll recognize, and a note. A card
// on the Wallet tab. Everything people read says Contacts; the code names and storage keys keep
// "address book", so nothing saved moves.
//
// One book per wallet (its chatting address, so per network too): switching accounts never shows
// who another wallet knows. It lives in this browser's extension storage only - no sync, no
// contacts of any kind. A deleted entry leaves a tombstone, as on iOS, so a future backup merge
// can't bring it back.
//
// The book is strictly local: nothing about a saved address is ever sent anywhere - no profile or
// avatar lookups (iOS falls back to the address's own profile avatar; here that would hand every
// saved address to KaChat's indexer, audit EXT-011 - the owner's call: local only). An entry's
// picture is a photo you assign to it, kept as a small JPEG (at most 384 px, as iOS) beside the
// entries and deleted with its entry; without one, a placeholder.
//
// The Send screens' recipient card shows the saved name of an address and opens the book to pick
// one (iOS SendKaspaComponents).

import { app, esc, render, $, toast, ICONS, navHeader, showAlert, isTab, onRender } from "./ui.js";
import { bindActionPanel, askInPanel } from "./action-panel.js";
import { getLocal, setLocal, removeLocal, ext } from "./browser.js";
import { openPanel } from "./kachat-ui.js";
import { networkOfAddress, NETWORK, reencodeAddress } from "./net.js";
import { addressShapeOk, lowercasedKaspaAddress } from "./address-rules.js";
import { scanQr } from "./camera.js";
import { looksLikeName, resolveEverywhere, primaryResolution, notFoundMessage } from "./names.js";
import * as dock from "./dock.js";
import * as wallet from "./wallet.js";
import { mergeContacts, datedAfterDeletion } from "./account-scope.js";

const ENTRIES_PREFIX = "kachat_address_book_wallet_";
const DELETED_PREFIX = "kachat_address_book_deleted_wallet_";
const PHOTOS_PREFIX = "kachat_address_book_photos_wallet_";
const PHOTO_MAX_SIDE = 384;

const normalize = (address) => String(address ?? "").trim().toLowerCase();

let walletKey = null;
let entries = [];        // sorted by name
let deleted = {};        // address -> deletedAt (ms)
let photos = {};         // address -> data: URL (JPEG)
let loading = null;
// The stored book couldn't be read (storage busy or failing): what this window shows started empty,
// so the next save reads it again and adds to it instead of writing over it (audit 2026-11-13).
let readFailed = false;
const listeners = new Set();

/** The name an entry shows: the one you gave it, else the short address (iOS 2831fab:
 *  `customName ?? displayName(for:)`). iOS falls back to the person's .kachat name; this book
 *  stays local - it never asks a server about a saved address (EXT-011) - so it shows the address. */
export function entryName(entry) {
  if (!entry) return "";
  return String(entry.name || "").trim() || shortAddress(entry.address);
}
const byName = (a, b) => entryName(a).localeCompare(entryName(b), undefined, { sensitivity: "base" }) || a.address.localeCompare(b.address);

/** Loads the book of the wallet whose chatting address is `main` (call on every account change). */
export function useWallet(main) {
  const key = main ? normalize(main) : null;
  if (key === walletKey && loading) return loading;
  walletKey = key;
  entries = [];
  deleted = {};
  photos = {};
  readFailed = false;
  if (!key) { changed(); return Promise.resolve(); }
  loading = (async () => {
    let failed = false;
    const [stored, tombstones, storedPhotos] = await Promise.all([
      getLocal(ENTRIES_PREFIX + key), getLocal(DELETED_PREFIX + key), getLocal(PHOTOS_PREFIX + key),
    ]).catch(() => { failed = true; return [null, null, null]; });
    if (walletKey !== key) return;
    readFailed = failed;
    entries = (Array.isArray(stored) ? stored : []).filter((e) => e && e.address).sort(byName);
    deleted = tombstones && typeof tombstones === "object" ? tombstones : {};
    photos = storedPhotos && typeof storedPhotos === "object" ? storedPhotos : {};
    changed();
  })();
  return loading;
}

/** A deleted account's contacts go with it (KaPay iOS 99ab88a), on both networks. */
export async function forgetWallet(main) {
  const keys = [main, reencodeAddress(main, "kaspa"), reencodeAddress(main, "kaspatest")].filter(Boolean).map(normalize);
  await removeLocal([...new Set(keys)].flatMap((key) => [ENTRIES_PREFIX + key, DELETED_PREFIX + key, PHOTOS_PREFIX + key]));
  if (keys.includes(walletKey)) useWallet(null);
}

/** Change Chatting Address: the account's contacts move to its new chatting address, on both
 *  networks (account-data.js carryAccountData). A list the new address already had keeps its own
 *  entries, the old list's are added to it. */
export async function carryWallet(fromMain, toMain) {
  for (const hrp of ["kaspa", "kaspatest"]) {
    const from = normalize(reencodeAddress(fromMain, hrp));
    const to = normalize(reencodeAddress(toMain, hrp));
    if (!from || !to || from === to) continue;
    const [fromEntries, fromDeleted, fromPhotos, toEntries, toDeleted, toPhotos] = await Promise.all([
      getLocal(ENTRIES_PREFIX + from), getLocal(DELETED_PREFIX + from), getLocal(PHOTOS_PREFIX + from),
      getLocal(ENTRIES_PREFIX + to), getLocal(DELETED_PREFIX + to), getLocal(PHOTOS_PREFIX + to),
    ]);
    if (fromEntries == null && fromDeleted == null && fromPhotos == null) continue;
    await setLocal(ENTRIES_PREFIX + to, mergeContacts(toEntries, fromEntries));
    await setLocal(DELETED_PREFIX + to, { ...(fromDeleted || {}), ...(toDeleted || {}) });
    await setLocal(PHOTOS_PREFIX + to, { ...(fromPhotos || {}), ...(toPhotos || {}) });
    await removeLocal([ENTRIES_PREFIX + from, DELETED_PREFIX + from, PHOTOS_PREFIX + from]);
    // the next useWallet loads the carried list
    if (walletKey === from || walletKey === to) useWallet(null);
  }
}

export function onAddressBookChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function changed() { for (const fn of listeners) { try { fn(); } catch { /* a listener's own problem */ } } }

export const addressBookEntries = () => entries;

/** The saved entry for `address`, or null. */
export function entryFor(address) {
  const a = normalize(address);
  return a ? entries.find((e) => e.address === a) ?? null : null;
}

function search(query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((e) => String(e.name || "").toLowerCase().includes(q) || e.address.includes(q) || (e.note || "").toLowerCase().includes(q));
}

async function persist() {
  if (!walletKey) return;
  if (readFailed) {
    // read again first: a save never writes over contacts this window couldn't read. Still
    // unreadable: nothing is written.
    const key = walletKey;
    const [stored, tombstones, storedPhotos] = await Promise.all([
      getLocal(ENTRIES_PREFIX + key), getLocal(DELETED_PREFIX + key), getLocal(PHOTOS_PREFIX + key),
    ]).catch(() => { throw new Error("Couldn't read your saved contacts, so this change wasn't saved. Try again."); });
    if (walletKey !== key) return;
    entries = mergeContacts(entries, stored).sort(byName);
    deleted = { ...(tombstones && typeof tombstones === "object" ? tombstones : {}), ...deleted };
    photos = { ...(storedPhotos && typeof storedPhotos === "object" ? storedPhotos : {}), ...photos };
    readFailed = false;
  }
  await Promise.all([
    setLocal(ENTRIES_PREFIX + walletKey, entries),
    setLocal(DELETED_PREFIX + walletKey, deleted),
    setLocal(PHOTOS_PREFIX + walletKey, photos),
  ]);
}

/** Why `address` can't be saved, or null. */
function invalidReason(address) {
  // one case, a known prefix and the right payload length too (KaPay iOS 5848fb0)
  if (!addressShapeOk(address)) return "Enter a valid Kaspa address.";
  if (networkOfAddress(address) !== NETWORK) return wallet.otherNetworkReason(address) || "Enter a valid Kaspa address.";
  return null;
}

/** Adds `address`, or updates its entry when it is already saved. `photo`: undefined (unchanged),
 *  a data: URL (set) or null (removed). An empty name is allowed (iOS 2831fab): the entry keeps
 *  its note and photo, and goes by its address again. */
async function save({ address, name, note = "", photo }) {
  if (!walletKey) throw new Error("Open a wallet first.");
  // all capitals read lowercased, mixed case refused (KaPay iOS 5848fb0)
  const a = lowercasedKaspaAddress(address);
  const n = String(name ?? "").trim();
  const bad = invalidReason(a);
  if (bad) throw new Error(bad);
  const now = Date.now();
  const existing = entries.find((e) => e.address === a);
  if (existing) Object.assign(existing, { name: n, note: String(note ?? "").trim(), updatedAt: now });
  else entries.push({ id: crypto.randomUUID(), address: a, name: n, note: String(note ?? "").trim(), createdAt: now, updatedAt: now });
  delete deleted[a];
  if (photo === null) delete photos[a];
  else if (typeof photo === "string") photos[a] = photo;
  entries.sort(byName);
  await persist();
  changed();
  return entries.find((e) => e.address === a);
}

async function remove(address) {
  const a = normalize(address);
  const before = entries.length;
  entries = entries.filter((e) => e.address !== a);
  if (entries.length === before) return;
  deleted[a] = Date.now();
  delete photos[a];
  await persist();
  changed();
}

// --- Pictures ---------------------------------------------------------------------------------

// person.text.rectangle(.fill), KaChat's contact card, wherever contacts appear (KaPay 8118f09;
// was book.closed) - the same drawing as KaChat-Desktop's address-book.js.
const CONTACT_CARD = '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><circle cx="8.5" cy="9.9" r="2.2"/><path d="M5.1 16.4c.5-1.9 1.8-2.9 3.4-2.9s2.9 1 3.4 2.9"/><path d="M14.5 10h4M14.5 14h4"/>';
const contactCard = (size, width = 1.8) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CONTACT_CARD}</svg>`;
const BOOK = contactCard(20, 2);
const BOOK_FILL = '<svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" fill="currentColor" d="M4.5 4h15A2.5 2.5 0 0 1 22 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5v-11A2.5 2.5 0 0 1 4.5 4ZM10.8 9.9a2.3 2.3 0 1 0-4.6 0a2.3 2.3 0 1 0 4.6 0ZM4.9 16.6h7.2c-.5-2.1-1.9-3.3-3.6-3.3s-3.1 1.2-3.6 3.3ZM14.4 9.1h4.2a.9.9 0 0 1 0 1.8h-4.2a.9.9 0 0 1 0-1.8ZM14.4 13.1h4.2a.9.9 0 0 1 0 1.8h-4.2a.9.9 0 0 1 0-1.8Z"/></svg>';
/** The Contacts card's icon on the Wallet tab. */
export const CONTACTS_ICON = contactCard(22);
const PERSON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="8.5" r="4"/><path d="M4 20.5c1.3-3.8 4.4-5.8 8-5.8s6.7 2 8 5.8z"/></svg>';
const SEND = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21.5 2.5L10 14M21.5 2.5L14.5 21.5l-4.5-7.5-7.5-4.5z"/></svg>';
const SHARE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7.5 7.5L12 3l4.5 4.5"/><path d="M5 12v8h14v-8"/></svg>';
const PENCIL = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16.5 3.5l4 4L8 20H4v-4z"/></svg>';
const TRASH = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/></svg>';
const IMPORT_FILE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M7.5 10.5L12 15l4.5-4.5"/><path d="M5 15v5h14v-5"/></svg>';
const PLUS = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const SCAN = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><rect x="8" y="8" width="8" height="8" rx="1"/></svg>';

/** An entry's picture: the photo you assigned to it, else a placeholder. Local only - no lookups. */
export function addressAvatarHtml(address, size = 40) {
  const src = photos[normalize(address)];
  return `<span class="ab-avatar" style="width:${size}px;height:${size}px">${src ? `<img src="${esc(src)}" alt="" />` : PERSON}</span>`;
}

/** A picked image file as the JPEG an entry keeps: at most 384 px on its longer side, quality 0.8. */
async function preparedPhoto(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}

/** An imported contact's photo (base64 JPEG) as the one an entry keeps: shrunk to 384 px like a picked one (K
 *  audit 2026-12-20 M9, K-Desktop writeIncomingPhoto: a file can carry a photo of any size). One that can't be
 *  read is dropped. */
async function importedPhoto(base64) {
  if (typeof base64 !== "string" || !base64) return null;
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    return await preparedPhoto(new Blob([bytes], { type: "image/jpeg" }));
  } catch {
    return null;
  }
}

const shortAddress = (a) => (a.length > 22 ? `${a.slice(0, 14)}...${a.slice(-6)}` : a);

// --- The tab: list with search ----------------------------------------------------------------

const view = { query: "" };
let detailAddress = null;

let backTo = null;

/** Contacts (iOS AddressBookView), a card on the Wallet tab. `onBack`: where Back goes (kept for
 *  the detail's Back). */
export async function showAddressBook({ onBack } = {}) {
  if (onBack) backTo = onBack;
  await loading;
  detailAddress = null;
  paintList();
}

function rowsHtml(list) {
  return list.map((e) => `
    <button class="ab-row" data-ab="${esc(e.address)}">
      ${addressAvatarHtml(e.address)}
      <span class="tx-meta">
        <span class="strong small ellipsis">${esc(entryName(e))}</span>
        <span class="mono tiny muted ellipsis">${esc(shortAddress(e.address))}</span>
      </span>
      <span class="km-chevron">${ICONS.chevron}</span>
    </button>`).join("");
}

function paintList() {
  const list = search(view.query);
  // Add, Import and Export rise out of one floating + (iOS 06b5e8a; the shared panel, K iOS 1de489f0).
  render(`
    ${navHeader({ title: "Contacts" })}
    <section class="ab-screen">
      ${entries.length ? `
        <label class="ab-search">
          <span class="muted">${ICONS.search}</span>
          <input id="ab-search" value="${esc(view.query)}" placeholder="Search names and addresses" autocomplete="off" spellcheck="false" />
        </label>
        <div class="ab-list" id="ab-list">${list.length ? rowsHtml(list) : '<p class="muted small center-text">No matches.</p>'}</div>`
        : `
        <div class="ab-empty">
          <span class="accent">${contactCard(44, 1.6)}</span>
          <div class="strong">No contacts yet</div>
          <p class="muted small">Save the Kaspa addresses you use with a name you'll recognize. They stay in K, for this wallet only.</p>
          <button class="with-icon" id="ab-add-empty">${PLUS}<span>Add Contact</span></button>
        </div>`}
      <div class="fab-room"></div>
    </section>
    <button class="fab-pill" id="ab-actions">${PLUS}<span>Contact Actions</span></button>`, "book:home");
  $("#back").onclick = () => (backTo || (() => dock.returnToTab()))();
  bindActionPanel($("#ab-actions"), {
    // a pill at the bottom centre (K iOS 5.6 47463893, owner 2026-12-17; a + in the corner before)
    label: "Contact Actions",
    items: () => [
      { title: "Add Contact", hint: "Save a Kaspa address with a name you'll recognize.", icon: PLUS, action: () => openEditor({ onSaved: (e) => showDetail(e.address) }) },
      { title: "Import File", hint: "Add contacts from a contacts export.", startsGroup: true, icon: IMPORT_FILE, action: importFile },
      { title: "Export File", hint: "Save your contacts, with their photos, to a file.", icon: SHARE, action: exportFile },
    ],
  });
  const empty = $("#ab-add-empty");
  if (empty) empty.onclick = () => openEditor({ onSaved: (e) => showDetail(e.address) });
  const input = $("#ab-search");
  if (input) {
    input.oninput = () => {
      view.query = input.value;
      const found = search(view.query);
      $("#ab-list").innerHTML = found.length ? rowsHtml(found) : '<p class="muted small center-text">No matches.</p>';
      bindRows();
    };
  }
  bindRows();
}

function bindRows() {
  for (const row of app.querySelectorAll("[data-ab]")) row.onclick = () => showDetail(row.dataset.ab);
}

// Repaint whichever Contacts screen is showing when the book or a picture changes.
onAddressBookChange(() => {
  if (app.dataset.screen === "book:home") {
    const input = $("#ab-search");
    const focused = input && document.activeElement === input;
    paintList();
    if (focused) { const next = $("#ab-search"); next.focus(); next.setSelectionRange(next.value.length, next.value.length); }
  } else if (app.dataset.screen === "book:detail" && detailAddress) {
    showDetail(detailAddress);
  }
});

// --- Detail ------------------------------------------------------------------------------------

/** One entry (iOS AddressBookDetailView): Copy, Share, Send KAS, Edit, Delete. */
function showDetail(address) {
  const entry = entryFor(address);
  detailAddress = normalize(address);
  if (!entry) {
    render(`${navHeader({ title: "" })}<section class="ab-screen"><p class="muted center-text">Not in your contacts</p></section>`, "book:detail");
    $("#back").onclick = showAddressBook;
    return;
  }
  const action = (id, icon, label, cls = "") => `<button class="ab-action ${cls}" id="${id}">${icon}<span>${esc(label)}</span></button>`;
  render(`
    ${navHeader({ title: entryName(entry) })}
    <section class="ab-screen ab-detail">
      <div class="ab-head">
        ${addressAvatarHtml(entry.address, 84)}
        <div class="ab-name">${esc(entryName(entry))}</div>
        ${entry.note ? `<p class="muted small center-text ab-note">${esc(entry.note)}</p>` : ""}
      </div>
      <div class="section-header">Address</div>
      <div class="glass ab-address mono small">${esc(entry.address)}</div>
      <div class="glass list ab-actions">
        ${action("ab-copy", ICONS.copy, "Copy Address")}
        ${action("ab-share", SHARE, "Share Address")}
        ${action("ab-send", SEND, "Send KAS")}
        ${action("ab-edit", PENCIL, "Edit")}
        ${action("ab-delete", TRASH, "Delete Contact", "danger-text")}
      </div>
    </section>`, "book:detail");
  $("#back").onclick = showAddressBook;
  $("#ab-copy").onclick = async () => {
    try { await navigator.clipboard.writeText(entry.address); } catch { return; }
    const label = $("#ab-copy span");
    if (label) { label.textContent = "Copied"; setTimeout(() => { if (label.isConnected) label.textContent = "Copy Address"; }, 1500); }
  };
  $("#ab-share").onclick = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: entryName(entry), text: entry.address }); return; } catch { /* closed, or not allowed here */ }
    }
    try { await navigator.clipboard.writeText(entry.address); toast("Address copied - paste it wherever you want to share it."); } catch { /* nothing to do */ }
  };
  $("#ab-send").onclick = () => openSend?.(entry.address, () => showDetail(entry.address));
  $("#ab-edit").onclick = () => openEditor({ existing: entry, onSaved: (e) => showDetail(e.address), onRemoved: showAddressBook });
  $("#ab-delete").onclick = () => askInPanel({
    title: `Delete ${entryName(entry)} from your contacts?`,
    choices: [{ title: "Delete", icon: TRASH, tint: "danger", action: async () => { await remove(entry.address); showAddressBook(); } }],
  });
}

/** How the detail opens a Send screen to an address (set by popup.js). */
let openSend = null;
export function setAddressBookSend(fn) { openSend = fn; }

// --- Add / edit -------------------------------------------------------------------------------

/**
 * Add Contact / Edit Contact (iOS AddressBookEditor): the photo, the name, the address
 * (Paste, Scan QR) and a note. `address` prefills a new entry (Send's "save this address").
 */
// xmark.circle.fill: clears the name field (K iOS AddressBookEntryEditor)
const CLEAR_X = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="M9 9l6 6M15 9l-6 6" stroke="var(--panel, #1c1c1e)" stroke-width="2.2" stroke-linecap="round"/></svg>';

export function openEditor({ existing = null, address = "", name = "", onSaved = () => {}, onRemoved = () => {} } = {}) {
  const form = {
    name: existing?.name ?? name,
    address: existing?.address ?? address,
    note: existing?.note ?? "",
    photo: undefined, // undefined unchanged, string set, null removed
    error: "",
    // a typed username (K iOS 518fdc8c: .kachat only): what the entry saves is its address
    resolved: null, resolving: false, resolveError: "", token: 0,
  };
  let resolveTimer = null;
  const resolveTyped = () => {
    clearTimeout(resolveTimer);
    const typed = form.address.trim();
    const token = ++form.token;
    form.resolved = null;
    form.resolveError = "";
    form.resolving = false;
    if (!typed || /^kaspa(test)?:/i.test(typed) || !looksLikeName(typed)) { paintStatus(); return; }
    form.resolving = true;
    paintStatus();
    resolveTimer = setTimeout(async () => {
      let results = [];
      try { results = await resolveEverywhere(typed); } catch { results = []; }
      if (token !== form.token) return;
      form.resolving = false;
      const primary = primaryResolution(results);
      if (primary) form.resolved = { address: primary.address, domain: primary.display, tld: primary.tld };
      else form.resolveError = notFoundMessage(typed, results);
      paintStatus();
    }, 350);
  };
  /** What "Use Their Username" fills in (K iOS domainSuggestion): the typed username that
   *  resolved, bare, "alice", never "alice.kachat" (K iOS 824a30bb, K-Desktop 0dc7311, owner
   *  2026-11-26: the ending is never shown, so it isn't saved into a contact's name either). The
   *  address's own .kachat name isn't looked up: a saved address is never sent to a server here
   *  (EXT-011). */
  const domainSuggestion = () => {
    const r = form.resolved;
    if (!r?.address || r.tld !== "kachat") return null;
    return String(r.domain || "").trim().replace(/\.kachat$/i, "") || null;
  };
  // Save needs a name and an address (K iOS: disabled while the name is empty)
  const canSave = () => Boolean(form.name.trim()) && Boolean((form.resolved?.address || form.address).trim()) && !form.resolving;
  const paintNameExtras = () => {
    const panel = handle?.panel;
    if (!panel) return;
    const suggestion = domainSuggestion();
    const box = panel.querySelector("[data-ab-suggest]");
    if (box) {
      box.hidden = !suggestion || form.name.trim() === suggestion;
      box.innerHTML = suggestion ? `${ICONS.at}<span>Use Their Username <span class="muted">(${esc(suggestion)})</span></span>` : "";
    }
    const clear = panel.querySelector("#ab-name-clear");
    if (clear) clear.hidden = !form.name;
    const save = panel.querySelector("#ab-save");
    if (save) save.disabled = !canSave();
  };

  /** The line under the address field: the typed username's address, or why it has none. */
  const paintStatus = () => {
    paintNameExtras();
    const host = handle?.panel.querySelector("[data-ab-resolve]");
    if (!host) return;
    host.innerHTML = form.resolving
      ? '<span class="spinner small-spin"></span>'
      : form.resolved ? `<span class="tiny accent">${esc(form.resolved.domain)}</span><span class="mono tiny muted break">${esc(form.resolved.address)}</span>`
      : form.resolveError ? `<span class="tiny error-text">${esc(form.resolveError)}</span>` : "";
  };
  const currentPhoto = () => (form.photo === undefined ? (existing ? photos[existing.address] : null) : form.photo);
  let handle = null;

  const paint = () => {
    if (!handle?.isOpen()) return;
    const host = handle.panel.querySelector("[data-ab-form]");
    const photo = currentPhoto();
    const shownAddress = normalize(form.address);
    const preview = photo
      ? `<span class="ab-avatar" style="width:84px;height:84px"><img src="${esc(photo)}" alt="" /></span>`
      : addressAvatarHtml(shownAddress && !invalidReason(shownAddress) ? shownAddress : "", 84);
    host.innerHTML = `
      <div class="form-section ab-photo-section">
        ${preview}
        <div class="ab-photo-buttons">
          <label class="bar-text strong ab-file">${photo ? "Change Photo" : "Choose Photo"}<input type="file" id="ab-photo" accept="image/*" hidden /></label>
          ${photo ? '<button class="bar-text danger-text" id="ab-photo-remove">Remove Photo</button>' : ""}
        </div>
      </div>
      <div class="form-section">
        <div class="form-header">Name</div>
        <div class="form-card">
          <div class="form-row ab-name-row">
            <input id="ab-name" value="${esc(form.name)}" placeholder="Name" maxlength="60" autocomplete="off" />
            <button type="button" class="icon plain ab-name-clear" id="ab-name-clear" aria-label="Clear" ${form.name ? "" : "hidden"}>${CLEAR_X}</button>
          </div>
          <button type="button" class="form-row ab-suggest" data-ab-suggest hidden></button>
        </div>
      </div>
      <div class="form-section">
        <div class="form-header">Address</div>
        <div class="form-card">
          <div class="form-row ab-address-row">
            <input id="ab-address" class="mono" value="${esc(form.address)}" placeholder="${NETWORK === "testnet" ? "kaspatest" : "kaspa"}:... or username" autocomplete="off" autocapitalize="off" spellcheck="false" ${existing ? "readonly" : ""} />
            ${existing ? "" : `<button class="icon plain accent" id="ab-paste" aria-label="Paste" title="Paste">${ICONS.clipboard}</button>
            <button class="icon plain accent" id="ab-scan" aria-label="Scan QR" title="Scan QR">${SCAN}</button>`}
          </div>
          ${existing ? "" : '<div class="form-row kl-resolve" data-ab-resolve></div>'}
        </div>
      </div>
      <div class="form-section">
        <div class="form-card"><textarea class="form-row ab-note-input" id="ab-note" rows="3" placeholder="Note (optional)">${esc(form.note)}</textarea></div>
        <div class="form-footer">Saved in K for this wallet only.</div>
        ${form.error ? `<div class="form-footer error-text">${esc(form.error)}</div>` : ""}
      </div>
      <div class="form-section"><div class="form-card">
        <button class="form-row km-form-button" id="ab-save">Save</button>
      </div></div>
      ${existing ? `<div class="form-section"><div class="form-card">
        <button class="form-row km-form-button danger-text" id="ab-remove">Delete Contact</button>
      </div></div>` : ""}`;
    const bind = (id, fn) => { const el = host.querySelector(`#${id}`); if (el) fn(el); };
    paintStatus();
    bind("ab-name", (el) => { el.oninput = () => { form.name = el.value; paintNameExtras(); }; });
    bind("ab-name-clear", (el) => { el.onclick = () => { form.name = ""; const input = host.querySelector("#ab-name"); if (input) { input.value = ""; input.focus(); } paintNameExtras(); }; });
    const suggest = host.querySelector("[data-ab-suggest]");
    if (suggest) suggest.onclick = () => {
      const value = domainSuggestion();
      if (!value) return;
      form.name = value;
      const input = host.querySelector("#ab-name");
      if (input) input.value = value;
      paintNameExtras();
    };
    bind("ab-note", (el) => { el.oninput = () => { form.note = el.value; }; });
    bind("ab-address", (el) => { el.oninput = () => { form.address = el.value; resolveTyped(); }; });
    bind("ab-paste", (el) => { el.onclick = async () => { try { form.address = (await navigator.clipboard.readText()).trim(); } catch { toast("Clipboard unavailable - paste with ⌘V or Ctrl+V instead."); } paint(); resolveTyped(); }; });
    bind("ab-scan", (el) => {
      el.onclick = async () => {
        const code = await scanQr({ title: "Scan QR Code", hint: "Point camera at a Kaspa address QR code" });
        if (!code) return;
        // a payment URI's address, without its ?amount=...
        form.address = String(code).trim().split("?")[0];
        paint();
        resolveTyped();
      };
    });
    bind("ab-photo", (el) => {
      el.onchange = async () => {
        const file = el.files?.[0];
        if (!file) return;
        try { form.photo = await preparedPhoto(file); form.error = ""; } catch { form.error = "Couldn't use that photo."; }
        paint();
      };
    });
    bind("ab-photo-remove", (el) => { el.onclick = () => { form.photo = null; paint(); }; });
    bind("ab-save", (el) => {
      el.onclick = async () => {
        try {
          if (form.resolving || !canSave()) return;
          // a typed domain saves the address it resolved to
          const address = form.resolved?.address || form.address;
          // Add Contact on an address saved already keeps the note it has, unless one was typed (K iOS 03fbc59c)
          const note = existing || form.note.trim() ? form.note : entries.find((e) => e.address === normalize(address))?.note ?? "";
          const saved = await save({ address, name: form.name, note, photo: form.photo });
          handle.close();
          onSaved(saved);
        } catch (error) {
          form.error = error.message;
          paint();
        }
      };
    });
    bind("ab-remove", (el) => {
      el.onclick = async () => {
        await remove(existing.address);
        handle.close();
        onRemoved();
      };
    });
  };

  handle = openPanel({
    title: existing ? "Edit Contact" : "Add Contact",
    leading: "Cancel", full: true, stack: true,
    body: '<div data-ab-form></div>',
  });
  const off = onAddressBookChange(paint);
  const observer = new MutationObserver(() => { if (!handle.isOpen()) { off(); observer.disconnect(); } });
  observer.observe(document.body, { childList: true });
  paint();
}

// --- The picker (the recipient card's Contacts button) -----------------------------------------

/** The book as a sheet to pick from (iOS AddressBookPickerSheet): calls `onPick(entry)`. */
export function openAddressBookPicker(onPick) {
  let query = "";
  const handle = openPanel({
    title: "Contacts", leading: "Cancel", full: true, stack: true,
    body: `
      <label class="ab-search">
        <span class="muted">${ICONS.search}</span>
        <input id="ab-pick-search" placeholder="Search names and addresses" autocomplete="off" spellcheck="false" />
      </label>
      <div class="ab-list" data-ab-pick></div>`,
  });
  const paint = () => {
    const host = handle.panel.querySelector("[data-ab-pick]");
    const list = search(query);
    host.innerHTML = entries.length
      ? (list.length ? rowsHtml(list) : '<p class="muted small center-text">No matches.</p>')
      : `<div class="ab-empty"><span class="muted">${contactCard(36, 1.6)}</span><div class="strong">No contacts yet</div><p class="muted small">Add contacts in Wallet > Contacts.</p></div>`;
    for (const row of host.querySelectorAll("[data-ab]")) {
      row.onclick = () => {
        const entry = entryFor(row.dataset.ab);
        handle.close();
        if (entry) onPick(entry);
      };
    }
  };
  const input = handle.panel.querySelector("#ab-pick-search");
  input.oninput = () => { query = input.value; paint(); };
  input.focus();
  paint();
}

/** The recipient card's Contacts button - always there, even with no contacts yet, when the
 *  picker says so (KaPay 8118f09). */
export function addressBookButtonHtml() {
  return `<button class="icon plain accent" id="address-book" aria-label="Contacts" title="Contacts">${BOOK}</button>`;
}

/** The saved name of `address` under the recipient card (iOS: person.text.rectangle.fill + the name). */
export function savedNameHtml(address) {
  const entry = entryFor(address);
  return entry ? `<div class="sk-status accent ab-saved">${BOOK_FILL}<span>${esc(entryName(entry))}</span></div>` : "";
}

// --- Import / export (iOS 87b2a0b; files only) -------------------------------------------------
//
// The export is plain JSON that any KaChat (iOS, Android, Desktop) and any wallet can read:
// { type: "kachat-address-book", version: 1, exportedAt, walletAddress, entries } with each
// entry's photo (base64 JPEG) attached. The file is "K Contacts <date>.json" (K iOS 01f71184);
// the type inside is unchanged, so a "KaPay Address Book" or "KaChat Address Book" file from
// before still imports. Import adds every address not saved here (even one deleted
// since - importing is asking for it back, and it's dated after the deletion so the deletion can't
// win again, KaPay iOS 1652437) and updates one already saved only from a newer edit.

const EXPORT_KIND = "kachat-address-book";
const IMPORT_PARAM = "book";

// whole seconds, as iOS's and Android's encoders write them: iOS 17's .iso8601 decoder refuses
// fractional seconds, and one such date fails the whole file there (XP-014)
const toIso = (ms) => new Date(Number(ms) || Date.now()).toISOString().replace(/\.\d{3}Z$/, "Z");
const fromIso = (value) => {
  const t = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(t) ? t : Date.now();
};

function exportFile() {
  if (!entries.length) { toast("Nothing to export yet. Add a contact first."); return; }
  const file = {
    type: EXPORT_KIND,
    version: 1,
    exportedAt: toIso(Date.now()),
    walletAddress: walletKey,
    entries: entries.map((e) => {
      const photo = photos[e.address]?.split(",")[1];
      return {
        id: e.id, address: e.address, name: e.name, note: e.note || "",
        createdAt: toIso(e.createdAt), updatedAt: toIso(e.updatedAt),
        ...(photo ? { photo } : {}),
      };
    }),
  };
  const stamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z").replace(/:/g, "-");
  try {
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    // "K Contacts <date>.json" (K iOS 01f71184, K-Desktop 14489c5; "KaChat Contacts" until then):
    // an import goes by the file's type, never its name, so the older files still import
    link.download = `K Contacts ${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch {
    toast("Export failed. Couldn't write the file.");
  }
}

/** Imports an export's text: returns { added, updated, skipped } (`skipped`: the other network's
 *  addresses, left out); throws when it isn't one. */
async function importText(text) {
  if (!walletKey) throw new Error("Open a wallet first.");
  let file = null;
  try { file = JSON.parse(text); } catch { file = null; }
  if (!file || file.type !== EXPORT_KIND || !Array.isArray(file.entries)) throw new Error("That file isn't a K contacts export.");
  // only the running network's addresses (iOS 218dc42, IOS-063): a mainnet book never takes testnet ones
  // and says so (EXT-017): how many were the other network's, or that every one was
  // A nameless entry is a real entry (note, photo) and merges like any other: a newer one with an
  // empty name clears an older entry's name (NEXTCLOUD_SYNC.md, iOS 160f0e6, XP-031)
  // the same rule as save (audit 2026-12-05 C8): all capitals read lowercased, mixed case refused
  const asSaved = (e) => lowercasedKaspaAddress(e.address);
  const addressed = file.entries.filter((e) => e && addressShapeOk(asSaved(e)));
  if (!addressed.length) throw new Error("That contacts export has no contacts.");
  const valid = addressed.filter((e) => !invalidReason(asSaved(e)));
  if (!valid.length) {
    throw new Error(NETWORK === "testnet"
      ? "Every address in that file is a Mainnet address. K is on Testnet."
      : "Every address in that file is a Testnet address. K is on Mainnet.");
  }
  const skipped = addressed.length - valid.length;
  let added = 0;
  let updated = 0;
  // shrunk before anything is merged: another window's edit can land while they are
  const key = walletKey;
  const incomingPhotos = new Map();
  for (const incoming of valid) if (incoming.photo) incomingPhotos.set(incoming, await importedPhoto(incoming.photo));
  if (walletKey !== key) throw new Error("You switched accounts. Import the file again.");
  for (const incoming of valid) {
    const address = asSaved(incoming);
    const updatedAt = fromIso(incoming.updatedAt);
    const photo = incomingPhotos.get(incoming) || null;
    const existing = entries.find((e) => e.address === address);
    if (existing) {
      if (!(updatedAt > Number(existing.updatedAt || 0))) continue;
      Object.assign(existing, { name: String(incoming.name ?? "").trim(), note: String(incoming.note ?? "").trim(), updatedAt });
      if (photo) photos[address] = photo; else delete photos[address];
      updated += 1;
    } else {
      const id = typeof incoming.id === "string" && !entries.some((e) => e.id === incoming.id) ? incoming.id : crypto.randomUUID();
      // a contact deleted here comes back as a new edit
      const dated = deleted[address] != null ? datedAfterDeletion(deleted[address]) : updatedAt;
      entries.push({ id, address, name: String(incoming.name ?? "").trim(), note: String(incoming.note ?? "").trim(), createdAt: fromIso(incoming.createdAt), updatedAt: dated });
      if (photo) photos[address] = photo;
      added += 1;
    }
    delete deleted[address];
  }
  entries.sort(byName);
  await persist();
  if (added + updated > 0) changed();
  return { added, updated, skipped };
}

// In the toolbar popup a file picker takes focus away and the popup closes under it, so the import
// happens in the tab view: the popup offers to open it there, straight on this sheet.
function importFile() {
  if (!isTab) {
    showAlert({
      title: "Import File",
      message: "Picking a file closes this popup. Open K in a tab to import your contacts there.",
      confirmLabel: "Open in Tab",
      cancelLabel: "Cancel",
      onConfirm: async () => {
        await ext.tabs.create({ url: ext.runtime.getURL(`popup.html?view=tab&${IMPORT_PARAM}=import`) });
        window.close();
      },
    });
    return;
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const { added, updated, skipped } = await importText(await file.text());
      const note = skipped ? ` Skipped ${skipped} from the other network.` : "";
      toast((added + updated ? `Imported: ${added} added, ${updated} updated.` : skipped ? "Already up to date." : "Already up to date. Every contact in the file is saved.") + note);
    } catch (error) {
      toast(error?.message || "Couldn't read that file.");
    }
  };
  input.click();
}

// The tab opened by "Open in Tab" lands on Contacts with its actions up, once the wallet is
// unlocked and the Wallet tab has drawn.
if (isTab && new URLSearchParams(location.search).get(IMPORT_PARAM) === "import") {
  let done = false;
  onRender((screen) => {
    if (done || screen !== "home") return;
    done = true;
    setTimeout(() => {
      history.replaceState(null, "", location.pathname + "?view=tab");
      showAddressBook().then(() => $("#ab-actions")?.click());
    }, 0);
  });
}
