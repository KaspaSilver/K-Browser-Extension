// The Wallet tab's Receive (K iOS 4ae506da, 95e4fc40, 1b1327c7 ReceiveSwitcherSheet; K-Desktop 12ff9d5,
// 2db383c, 7be647d; owner 2026-12-12): "What do you want to receive?" first, then that address's QR with
// Back to the choice before it, Done at the bottom.
//   - Kaspa asks "Where should your Kaspa land?":
//     - Chatting Address: the same address every time, with its balance;
//     - Fresh Quantum-Resistant Address: for Kaspa only (wallet.freshQuantumReceive, its own pointer),
//       shown at once while last time's is unused;
//   - kUSDT: a fresh regular address, which takes Kaspa too (wallet.freshReceive).
// Kaspa Gift isn't in the extension.
//
// A fresh address is worked out once per page, and only counts as handed out - watched for payments,
// off Manage Addresses until it's paid, never offered again elsewhere - once it has been on screen for a
// second or was copied. Another window that took it meanwhile: another one is shown in its place.

import * as wallet from "./wallet.js";
import { esc, render, $, app, ICONS, copyText, groupedKas, toast, RECEIVE_NOTES, receiveNoteHtml, WHAT_IS_THIS_HTML } from "./ui.js";
import { stepQuestionHtml } from "./send-steps.js";
import { startChoicesHtml } from "./buy-kaspa.js";
import { drawKaspaQr } from "../shared/engine/qr.js";
import { RECEIVE_CHOICES, RECEIVE_KASPA_CHOICES, RECEIVE_TEXT, RECEIVE_REVEAL_MS } from "./receive-waiting.js";
import { noteFreshAddress } from "./bell.js";

let openSeq = 0;

/** `main`: the chatting address (the bell's feed). */
export function showReceive({ accountId, main, onClose }) {
  const mine = ++openSeq;
  // page: null (the choice), "kaspa-where" (Kaspa's choice), "chatting", "kaspa" or "kusdt"; `pageSeq`
  // drops answers for a page that was left
  const state = { page: null, pageSeq: 0, fresh: null, failed: false, freshBalance: null, chattingBalance: null, revealTimer: null };
  const here = () => mine === openSeq && app.dataset.screen === "receive";
  const onPage = (page, seq) => here() && state.page === page && state.pageSeq === seq;
  const releaseRegular = () => wallet.releaseFreshSlot(wallet.FRESH_SLOT_PURPOSE.receive, accountId);
  const close = () => {
    openSeq += 1;
    clearTimeout(state.revealTimer);
    releaseRegular();
    onClose?.();
  };

  const shown = () => {
    if (state.page === "chatting") {
      return {
        label: "Chatting Address", address: main, balance: state.chattingBalance,
        privacy: RECEIVE_NOTES.chatting, notes: [RECEIVE_NOTES.kaspaAndKusdt, RECEIVE_NOTES.chattingUse],
      };
    }
    if (!state.fresh) return null;
    const kaspa = state.page === "kaspa";
    return {
      label: state.fresh.label, address: state.fresh.address, balance: state.freshBalance,
      privacy: RECEIVE_NOTES.fresh,
      notes: kaspa ? [RECEIVE_NOTES.quantum, RECEIVE_NOTES.kaspaOnly] : [RECEIVE_NOTES.kaspaAndKusdt, RECEIVE_NOTES.receiveUse],
    };
  };

  const kaspaChoices = () => RECEIVE_KASPA_CHOICES.map((c) => ({ ...c, iconHtml: c.icon === "quantum" ? ICONS.lockShieldSmall : '<img src="icons/kaspa-logo.png" alt="" />' }));
  const choiceHtml = () => `<section class="rcv rcv-choice swap-step">
      ${state.page === "kaspa-where" ? stepQuestionHtml(RECEIVE_TEXT.kaspaQuestion) : stepQuestionHtml(RECEIVE_TEXT.question)}
      ${startChoicesHtml(state.page === "kaspa-where" ? kaspaChoices() : RECEIVE_CHOICES)}
    </section>`;
  const isChoice = () => state.page == null || state.page === "kaspa-where";

  const addressHtml = (page) => (page ? `<section class="rcv rcv-fit" id="qr-page" title="Click anywhere to copy">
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
      ${page.privacy === RECEIVE_NOTES.chatting ? WHAT_IS_THIS_HTML : ""}
      <div class="rcv-notes">${page.notes.map((n) => receiveNoteHtml(n, "rcv-note")).join("")}</div>
    </section>` : `<section class="rcv rcv-waiting">
      ${state.failed
        ? `<p class="rcv-pending">${esc(state.page === "kaspa" ? RECEIVE_TEXT.kaspaFailed : RECEIVE_TEXT.kusdtFailed)}</p>
          <button type="button" class="bar-text accent strong" id="rcv-retry">Try Again</button>`
        : `<span class="spinner"></span><p class="rcv-pending">${esc(RECEIVE_TEXT.preparing)}</p>`}
    </section>`);

  const paint = () => {
    const page = shown();
    render(`
      <div class="receive-screen">
        <header class="receive-head">
          ${state.page ? `<button type="button" class="receive-back" id="rcv-back" aria-label="Back">${ICONS.back}</button>` : ""}
          <h2>Receive</h2>
        </header>
        ${isChoice() ? choiceHtml() : addressHtml(page)}
        <div class="receive-foot"><button type="button" class="ss-continue" id="rcv-done">Done</button></div>
      </div>`, "receive");
    $("#rcv-done").onclick = close;
    const back = $("#rcv-back");
    if (back) back.onclick = () => leavePage();
    for (const row of app.querySelectorAll("[data-start-choice]")) row.onclick = () => openPage(row.dataset.startChoice);
    const retry = $("#rcv-retry");
    if (retry) retry.onclick = () => openPage(state.page);
    const body = $("#qr-page");
    if (body) body.onclick = (event) => {
      // a selection of the address being made isn't a click to copy
      if (String(window.getSelection?.() || "").trim() || event.target.closest("button, a")) return;
      if (state.page === "chatting") copyText(page.address);
      else copyShown(page.address);
    };
    if (page) drawKaspaQr($("#qr"), page.address, { dark: "#000000", light: "#ffffff" }).catch(() => { /* the address text is still there */ });
    scheduleReveal();
  };

  /** Back to the choice before it: nothing on the page left is handed out. */
  const leavePage = () => {
    clearTimeout(state.revealTimer);
    if (state.page === "kusdt") releaseRegular();
    state.page = state.page === "kaspa" || state.page === "chatting" ? "kaspa-where" : null;
    state.pageSeq += 1;
    state.fresh = null;
    state.failed = false;
    state.freshBalance = null;
    paint();
  };

  const openPage = (page) => {
    if (page === "kaspa-where" || page === "chatting") {
      clearTimeout(state.revealTimer);
      state.page = page;
      state.pageSeq += 1;
      state.fresh = null;
      state.failed = false;
      paint();
      if (page === "chatting") loadChattingBalance(state.pageSeq);
      return;
    }
    if (page !== "kaspa" && page !== "kusdt") return;
    clearTimeout(state.revealTimer);
    state.page = page;
    state.pageSeq += 1;
    state.fresh = null;
    state.failed = false;
    state.freshBalance = null;
    paint();
    loadFresh(page, state.pageSeq);
  };

  /** Copied: handed out now, before it's on the clipboard, so what's copied is really this account's -
   *  and only the address that's on screen: one handed out in its place is shown first, to be copied
   *  with another click (audit 2026-12-13 M3; money L5). */
  const copyShown = async (address) => {
    const handed = await handOut();
    if (!handed) return;
    if (handed !== address) { toast(RECEIVE_TEXT.changed); return; }
    copyText(handed);
  };

  // on screen a moment: handed out; leaving it sooner hands out nothing
  const scheduleReveal = () => {
    clearTimeout(state.revealTimer);
    if (!state.page || !state.fresh || state.fresh.revealed) return;
    const { page, pageSeq } = state;
    state.revealTimer = setTimeout(() => { if (onPage(page, pageSeq)) handOut(); }, RECEIVE_REVEAL_MS);
  };

  // one hand-out at a time per page: Kaspa's waits on the network, and kUSDT's page, opened meanwhile,
  // must not get its answer (audit 2026-12-13 M3)
  let handing = null;
  /** -> the address handed out (the one shown, or another in its place), or null. */
  const handOut = () => {
    if (handing?.seq === state.pageSeq) return handing.promise;
    const seq = state.pageSeq;
    const promise = handOutNow().finally(() => { if (handing?.promise === promise) handing = null; });
    handing = { seq, promise };
    return promise;
  };
  const handOutNow = async () => {
    const picked = state.fresh;
    const { page, pageSeq } = state;
    if (!picked) return null;
    if (picked.revealed) return picked.address;
    if (page === "kaspa") {
      let result;
      try { result = await wallet.handOutQuantumReceive(picked); } catch { result = { status: "notNow" }; }
      if (result.status === "handedOut") {
        picked.revealed = true;
        noteFreshAddress(main, result.address);
        // something else took the one shown, or it turned out used: the QR changes to the one handed out
        if (result.address !== picked.address && onPage(page, pageSeq) && state.fresh === picked) {
          state.fresh = { ...picked, index: result.index, address: result.address, label: null, revealed: true };
          state.freshBalance = null;
          paint();
        }
        return result.address;
      }
      // taken or used meanwhile, and no other could be checked: off the screen, never left to be scanned
      if (result.status === "shownLost" && onPage(page, pageSeq) && state.fresh === picked) {
        state.fresh = null;
        state.failed = true;
        paint();
      }
      // not done now (it couldn't be checked): tried again while it shows, never left on screen
      // unrecorded (money audit L6)
      if (result.status === "notNow" && onPage(page, pageSeq) && state.fresh === picked) scheduleReveal();
      return null;
    }
    let ok = false;
    try { ok = await wallet.revealReceive(picked); } catch { ok = false; }
    // handed out: a payment before the bell's first look at it still rings (audit 2026-12-05 C1)
    if (ok) { noteFreshAddress(main, picked.address); return picked.address; }
    // another window handed it out: a QR nobody should be paid on goes, and a new one is worked out
    if (onPage(page, pageSeq) && state.fresh === picked) { state.fresh = null; paint(); loadFresh(page, pageSeq); }
    return null;
  };

  const loadChattingBalance = async (pageSeq) => {
    if (!main) return;
    let balance = null;
    try { balance = (await wallet.balancesFor([main]))[main] ?? null; } catch { return; }
    state.chattingBalance = balance;
    if (onPage("chatting", pageSeq)) paint();
  };

  const loadFresh = async (page, pageSeq) => {
    let fresh = null;
    if (page === "kaspa") {
      try { fresh = await wallet.freshQuantumReceive(); } catch { fresh = null; }
      if (fresh) fresh.revealed = false;
    } else {
      releaseRegular();
      try { fresh = await wallet.freshReceive({ reveal: false }); } catch { fresh = null; }
      if (!onPage(page, pageSeq)) { if (mine !== openSeq || state.page !== "kusdt") releaseRegular(); return; }
    }
    if (!onPage(page, pageSeq)) return;
    if (!fresh?.address || fresh.accountId !== accountId) { state.failed = true; paint(); return; }
    state.fresh = fresh;
    paint();
    try { state.freshBalance = (await wallet.balancesFor([fresh.address]))[fresh.address] ?? null; } catch { return; }
    if (onPage(page, pageSeq) && state.fresh === fresh && state.freshBalance > 0n) paint();
  };

  paint();
}
