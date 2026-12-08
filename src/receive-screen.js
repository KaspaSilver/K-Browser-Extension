// The Wallet tab's Receive (K iOS 5d9bb760 ReceiveSwitcherSheet, K-Desktop d0adeed / 76e344e; owner
// 2026-12-01): the QR right away. A fresh address shows first; two buttons switch between Fresh Address
// and the Chatting Address; Done at the bottom.
//
// The fresh address is worked out once per open, and only counts as handed out - watched for payments,
// off Manage Addresses until it's paid, never offered again elsewhere - once it has been on screen for a
// second or was copied (wallet.revealReceive). Another window that took it meanwhile: a new one is
// worked out. The chatting address comes from the recovery phrase, not only the cache (EXT-006).

import * as wallet from "./wallet.js";
import { esc, render, $, app, ICONS, copyText, groupedKas, RECEIVE_NOTES, receiveNoteHtml } from "./ui.js";
import { choicePillsHtml } from "./send-steps.js";
import { drawKaspaQr } from "../shared/engine/qr.js";
import { RECEIVE_PAGES, RECEIVE_REVEAL_MS } from "./receive-waiting.js";
import { noteFreshAddress } from "./bell.js";

let openSeq = 0;

/** `main`: the chatting address; `mainBalance`: its balance in sompi, null when unknown. */
export function showReceive({ accountId, main, mainBalance = null, onClose }) {
  const mine = ++openSeq;
  const state = { page: "fresh", fresh: null, failed: false, freshBalance: null, chatting: null, revealTimer: null };
  const here = () => mine === openSeq && app.dataset.screen === "receive";
  const close = () => {
    openSeq += 1;
    clearTimeout(state.revealTimer);
    wallet.releaseFreshSlot(wallet.FRESH_SLOT_PURPOSE.receive, accountId);
    onClose?.();
  };

  const pageOf = () => (state.page === "chatting"
    ? state.chatting && {
      heading: "Chatting Address", address: state.chatting, balance: mainBalance,
      privacy: RECEIVE_NOTES.chatting, notes: [RECEIVE_NOTES.kaspaAndKusdt, RECEIVE_NOTES.chattingUse],
    }
    // a regular address (KaPay iOS e188209): it takes kUSDT as well as Kaspa
    : state.fresh && {
      heading: "Receive Kaspa", label: state.fresh.label, address: state.fresh.address, balance: state.freshBalance,
      privacy: RECEIVE_NOTES.fresh, notes: [RECEIVE_NOTES.kaspaAndKusdt, RECEIVE_NOTES.receiveUse],
    });

  const paint = () => {
    const page = pageOf();
    render(`
      <div class="receive-screen">
        <header class="receive-head"><h2>Receive</h2>${choicePillsHtml(RECEIVE_PAGES.map((p) => ({ id: `rcv-${p.id}`, title: p.title, on: state.page === p.id })))}</header>
        ${page ? `<section class="rcv rcv-fit" id="qr-page" title="Click anywhere to copy">
          ${page.label || page.balance != null ? `<div class="rcv-name">
            ${page.label ? `<div class="rcv-label">${esc(page.label)}</div>` : ""}
            ${page.balance != null ? `<div class="rcv-balance">${esc(groupedKas(page.balance))} KAS</div>` : ""}
          </div>` : ""}
          <div class="rcv-qr"><canvas id="qr" width="512" height="512" aria-label="QR code for ${esc(page.address)}"></canvas></div>
          <div class="rcv-address-block">
            <div class="rcv-address">${esc(page.address)}</div>
            ${receiveNoteHtml(page.privacy, "rcv-privacy")}
          </div>
          <p class="rcv-hint">Tap anywhere to copy</p>
          <div class="rcv-notes">${page.notes.map((n) => receiveNoteHtml(n, "rcv-note")).join("")}</div>
        </section>` : `<section class="rcv rcv-waiting">
          ${state.page === "fresh" && state.failed ? '<p class="rcv-pending">Couldn\'t work out a fresh address. Close this and try again, or use your Chatting Address.</p>' : `<span class="spinner"></span><p class="rcv-pending">${state.page === "fresh" ? "Preparing a fresh address" : ""}</p>`}
        </section>`}
        <div class="receive-foot"><button type="button" class="ss-continue" id="rcv-done">Done</button></div>
      </div>`, "receive");
    $("#rcv-done").onclick = close;
    for (const p of RECEIVE_PAGES) $(`#rcv-${p.id}`).onclick = () => { if (state.page !== p.id) { state.page = p.id; paint(); } };
    const body = $("#qr-page");
    if (body) body.onclick = (event) => {
      // a selection of the address being made isn't a click to copy
      if (String(window.getSelection?.() || "").trim() || event.target.closest("button, a")) return;
      copyShown(page.address);
    };
    if (page) drawKaspaQr($("#qr"), page.address, { dark: "#000000", light: "#ffffff" }).catch(() => { /* the address text is still there */ });
    scheduleReveal();
  };

  /** Copied: handed out now, before it's on the clipboard, so what's copied is really this account's. */
  const copyShown = async (address) => {
    if (state.page === "fresh" && !(await handOut())) return;
    copyText(address);
  };

  // on screen a moment: handed out; leaving it sooner reveals nothing
  const scheduleReveal = () => {
    clearTimeout(state.revealTimer);
    if (state.page !== "fresh" || !state.fresh || state.fresh.revealed) return;
    state.revealTimer = setTimeout(() => { if (here() && state.page === "fresh") handOut(); }, RECEIVE_REVEAL_MS);
  };
  let handing = null;
  const handOut = () => (handing ??= (async () => {
    const picked = state.fresh;
    if (!picked) return false;
    let ok = false;
    try { ok = await wallet.revealReceive(picked); } catch { ok = false; }
    // handed out: a payment before the bell's first look at it still rings (audit 2026-12-05 C1)
    if (ok) { noteFreshAddress(main, picked.address); return true; }
    // another window handed it out: a QR nobody should be paid on goes, and a new one is worked out
    if (here() && state.fresh === picked) { state.fresh = null; paint(); loadFresh(); }
    return false;
  })().finally(() => { handing = null; }));

  const loadFresh = async () => {
    state.failed = false;
    wallet.releaseFreshSlot(wallet.FRESH_SLOT_PURPOSE.receive, accountId);
    let fresh = null;
    try { fresh = await wallet.freshReceive({ reveal: false }); } catch { fresh = null; }
    if (!here()) { if (mine !== openSeq) wallet.releaseFreshSlot(wallet.FRESH_SLOT_PURPOSE.receive, accountId); return; }
    if (!fresh?.address || fresh.accountId !== accountId) { state.failed = true; paint(); return; }
    state.fresh = fresh;
    paint();
    try { state.freshBalance = (await wallet.balancesFor([fresh.address]))[fresh.address] ?? null; } catch { return; }
    const shown = here() && state.page === "fresh" && state.fresh === fresh && state.freshBalance > 0n;
    if (shown) paint();
  };

  paint();
  loadFresh();
  wallet.identityFor(accountId).then((identity) => identity?.address || main, () => main).then((address) => {
    state.chatting = address;
    if (here() && state.page === "chatting") paint();
  });
}
