// The approval window for website requests (popup.html?view=approve&id=...). background.js opens
// it for anything a site can't do on its own - connect, send Kaspa, sign a message - and waits
// for this page's answer. Closing the window rejects.
//
// Before it connects, signs or sends, the window claims the request from the worker, so nothing
// happens for a request the site was already told failed; the approve buttons arm only after the
// screen has been visible a moment; and a send the network never confirmed ends on "Not confirmed"
// with only Close (audit 2026-11-07).
//
// Every screen leads with the site's origin as the browser reported it, so a look-alike page name
// or title can't stand in for it. The page's own words (a message to sign) are shown as plain
// text, never markup.

import { netKey, reencodeAddress } from "./net.js";
import * as vault from "./vault.js";
import * as wallet from "./wallet.js";
import { ext, getLocal, setLocal, removeLocal } from "./browser.js";
import { esc, render, $, toast, noteActivity, resetActivityPing, ICONS } from "./ui.js";
import { SEND_OUTCOME_UNKNOWN } from "../shared/engine/transactions.js";
import { approvalTotals, armDelayLeft, signerMatches, SIGNER_CHANGED_MESSAGE } from "./site-rules.js";
import { confirmSpend } from "./spend-auth.js";
import { SEND_FEE_CHANGED } from "./send-coins.js";
import { carryAccountData } from "./account-data.js";
import { TRESTLY_CODE, isTrestlySiteOrigin } from "./trestly-site.js";
import { formatKusdt } from "../shared/engine/kusdt.js";
import { ethereumPrivateKey, addressOfKey, parsePermit, signDigest, usdcText } from "./ethereum.js";
import {
  TRESTLY_APPROVAL_TEXT, trestlyApprovalTitle, trestlyApprovalRows, trestlyFeeText, trestlyApprovalWarnings,
  trestlyApprovalNote, trestlyApprovalBlocked, trestlyTradeResult,
} from "./trestly-approve.js";

// Per network: a site connected on mainnet knows the kaspa: address, on testnet the kaspatest: one.
export const CONNECTIONS_KEY = netKey("kachat.connections");

export async function connections() {
  return (await getLocal(CONNECTIONS_KEY)) || {};
}

// Both networks' connection maps, with the address prefix each one hands out.
const NETWORK_CONNECTIONS = [["kachat.connections", "kaspa"], ["kachat.connections.testnet", "kaspatest"]];

/** Disconnect: the site goes on both networks, so switching networks doesn't leave it connected
 *  to the account there (audit 2026-12-05 K6). */
export async function removeConnection(origin) {
  for (const [key] of NETWORK_CONNECTIONS) {
    const all = (await getLocal(key)) || {};
    if (!(origin in all)) continue;
    delete all[origin];
    await setLocal(key, all);
  }
}

/** Drops every site connected to an account (the account was removed) - on BOTH networks, so the
 *  other network can't keep serving a removed account (audit EXT-002). null drops them all. */
export async function removeConnectionsFor(accountId) {
  for (const [key] of NETWORK_CONNECTIONS) {
    const all = (await getLocal(key)) || {};
    for (const [origin, entry] of Object.entries(all)) if (!accountId || entry.accountId === accountId) delete all[origin];
    await setLocal(key, all);
  }
}

/**
 * Sites follow the account, not a frozen address (audit EXT-001): after Change Chatting Address
 * every connection of `accountId` (both networks) gets the account's current chatting address and
 * public key, and content.js tells each site with accountsChanged.
 */
/** Accounts whose chatting address the passphrase migration changed (EXT-010, vault.js
 *  CONNECTIONS_TO_FOLLOW_KEY): their website connections move to the new address. Run on every
 *  wallet home and after an approval window's unlock; kept until it succeeds. */
export async function followOwedConnections() {
  await carryOwedData();
  const owed = await getLocal(vault.CONNECTIONS_TO_FOLLOW_KEY).catch(() => null);
  if (!Array.isArray(owed) || !owed.length) return;
  const ids = new Set(((await vault.readAccounts().catch(() => null))?.accounts || []).map((a) => a.id));
  if (!ids.size) return;
  const left = [];
  for (const id of owed) {
    if (!ids.has(id)) continue;
    try { await followAccount(id); } catch { left.push(id); }
  }
  if (left.length) await setLocal(vault.CONNECTIONS_TO_FOLLOW_KEY, left).catch(() => {});
  else await removeLocal([vault.CONNECTIONS_TO_FOLLOW_KEY]).catch(() => {});
}

/** The passphrase migration moved these accounts to new chatting addresses: what was kept under the
 *  old ones (backup owed, contacts, the bell) is carried to the new ones, on each network. */
async function carryOwedData() {
  const owed = await getLocal(vault.DATA_TO_CARRY_KEY).catch(() => null);
  if (!owed || typeof owed !== "object" || !Object.keys(owed).length) return;
  const ids = new Set(((await vault.readAccounts().catch(() => null))?.accounts || []).map((a) => a.id));
  if (!ids.size) return;
  const left = {};
  for (const [id, olds] of Object.entries(owed)) {
    if (!ids.has(id)) continue;
    try {
      const { address } = await wallet.identityFor(id);
      for (const old of olds || []) {
        const hrp = String(old).startsWith("kaspatest:") ? "kaspatest" : "kaspa";
        await carryAccountData(old, reencodeAddress(address, hrp) || address);
      }
    } catch {
      left[id] = olds;
    }
  }
  if (Object.keys(left).length) await setLocal(vault.DATA_TO_CARRY_KEY, left).catch(() => {});
  else await removeLocal([vault.DATA_TO_CARRY_KEY]).catch(() => {});
}

export async function followAccount(accountId, identity = null) {
  const current = identity || await wallet.identityFor(accountId);
  for (const [key, hrp] of NETWORK_CONNECTIONS) {
    const all = (await getLocal(key)) || {};
    let changed = false;
    for (const entry of Object.values(all)) {
      if (entry.accountId !== accountId) continue;
      // a regular address picked for Trestly keeps it: only the chatting address follows the account
      if (Number.isInteger(entry.spendingIndex)) continue;
      const address = reencodeAddress(current.address, hrp) || current.address;
      if (entry.address !== address || entry.publicKey !== current.publicKey) {
        entry.address = address;
        entry.publicKey = current.publicKey;
        changed = true;
      }
    }
    if (changed) await setLocal(key, all);
  }
  return current;
}

function siteHeader(origin) {
  let host = origin;
  try { host = new URL(origin).host; } catch { /* keep the origin */ }
  const insecure = origin.startsWith("http:") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return `
    <div class="approve-site">
      <div class="site-badge">${esc(host.replace(/^www\./, "").charAt(0).toUpperCase() || "?")}</div>
      <div class="site-host">${esc(host)}</div>
      <div class="muted tiny mono">${esc(origin)}</div>
      ${insecure ? '<div class="status bad">This site is not using a secure (https) connection.</div>' : ""}
    </div>`;
}

// Log Out leaves the vault unlocked, so for websites it counts as locked (audit 2026-11-07). The
// key is onboarding.js's LOGGED_OUT_KEY, read here directly: onboarding.js imports this file.
const LOGGED_OUT_KEY = "kachat.loggedOut";

/** A screen with a title, a line of text and only Close. */
function showNotice(request, title, text, extra = "") {
  render(`
    <section class="screen approve">
      ${siteHeader(request.origin)}
      <h2 class="center-text">${esc(title)}</h2>
      <p class="muted center-text">${esc(text)}</p>
      ${extra}
      <div class="spacer"></div>
      <button id="close">Close</button>
    </section>`, "approve");
  $("#close").onclick = () => window.close();
}

/** Logged out: the site waits until you sign in to KaPay (audit 2026-11-07). */
function showSignedOut(request, reject) {
  render(`
    <section class="screen approve">
      ${siteHeader(request.origin)}
      <h2 class="center-text">Sign in to K first</h2>
      <p class="muted center-text">You're logged out of K. Open K, choose your account, then try again on the site.</p>
      <div class="spacer"></div>
      <div class="screen-actions">
        <button id="open">Open K</button>
        <button id="cancel" class="soft">Cancel</button>
      </div>
    </section>`, "approve");
  $("#open").onclick = async () => { await ext.tabs.create({ url: ext.runtime.getURL("popup.html?view=tab") }); reject(); };
  $("#cancel").onclick = reject;
}

export async function showApproval(id) {
  const request = await ext.runtime.sendMessage({ type: "approval-get", id }).catch(() => null);
  if (!request) {
    render(`
      <section class="screen approve center">
        <p class="center-text">This request has expired or was already answered.</p>
        <button id="close">Close</button>
      </section>`, "approve");
    $("#close").onclick = () => window.close();
    return;
  }

  // Tells the worker this page is up, and - by going away - that it closed: in K's toolbar popup a
  // click elsewhere closes it, and that ends the request as closing the window does (rejected, or
  // "may have been sent" once sending).
  try { ext.runtime.connect({ name: `approval:${id}` }); } catch { /* the window's own close still counts */ }

  let answered = false;
  // An approved payment on its way: closing the window now must not tell the site "rejected" - the
  // browser asks "Leave site?" first, and the worker answers "may have been sent" (audit EXT-012).
  let sending = false;
  const markSending = (on) => {
    sending = on;
    ext.runtime.sendMessage({ type: "approval-sending", id, sending: on }).catch(() => {});
  };
  const respond = (result) => {
    answered = true;
    ext.runtime.sendMessage({ type: "approval-result", id, result }).catch(() => {});
    setTimeout(() => window.close(), 150);
  };
  const reject = () => {
    answered = true;
    ext.runtime.sendMessage({ type: "approval-result", id, error: true }).catch(() => {});
    setTimeout(() => window.close(), 150);
  };
  // A trade Trestly's site asked for that ended in its own error (its code and words go back to the
  // site): `keepOpen` leaves the window up to say what happened, with only Close.
  const fail = (siteError, { keepOpen = false } = {}) => {
    answered = true;
    ext.runtime.sendMessage({ type: "approval-result", id, siteError, keepWindow: keepOpen }).catch(() => {});
    if (!keepOpen) setTimeout(() => window.close(), 150);
  };
  window.addEventListener("beforeunload", (event) => {
    if (answered) return;
    if (sending) { event.preventDefault(); event.returnValue = ""; return; }
    ext.runtime.sendMessage({ type: "approval-result", id, error: true }).catch(() => {});
  });

  // Which screen is up: a decision screen's late work (a fee arriving, its buttons arming) never
  // paints over the screen that replaced it.
  let screenToken = 0;
  const leaveScreen = () => { screenToken += 1; };
  const screen = () => { const token = screenToken; return () => token === screenToken; };

  // Connect / Sign / Approve arm once the screen has been visible and focused APPROVE_ARM_MS
  // (audit 2026-11-07): a window that pops up under a click the site timed can't take it as a yes.
  // They disarm whenever this window loses focus and arm again APPROVE_ARM_MS after it comes back
  // (audit 2026-11-13): a site's own window laid over this one can't turn a click into a yes.
  const inView = () => document.visibilityState === "visible" && document.hasFocus();
  let visibleSince = inView() ? Date.now() : null;
  const armChecks = new Set();
  const viewChanged = () => {
    if (!inView()) visibleSince = null;
    else if (visibleSince == null) visibleSince = Date.now();
    for (const check of [...armChecks]) check();
  };
  document.addEventListener("visibilitychange", viewChanged);
  window.addEventListener("focus", viewChanged);
  window.addEventListener("blur", viewChanged);
  const armWhenSeen = (onArmed, onDisarmed = () => {}) => {
    const shownAt = Date.now();
    const onScreen = screen();
    let armed = false;
    let timer = null;
    const check = () => {
      clearTimeout(timer);
      if (!onScreen()) { armChecks.delete(check); return; }
      const left = armDelayLeft({ visibleSince, shownAt, now: Date.now() });
      if (left === 0) {
        if (!armed) { armed = true; onArmed(); }
        return;
      }
      if (armed) { armed = false; onDisarmed(); }
      // hidden or unfocused: looked at again now and then as well as on focus
      timer = setTimeout(check, left ?? 250);
    };
    armChecks.add(check);
    check();
  };

  const showExpired = () => {
    answered = true;
    leaveScreen();
    showNotice(request, "This request expired", "Nothing was sent or signed. Go back to the site and try again.");
  };

  // Keeps the background worker (which holds the site's pending call) awake while you decide, and
  // notices when it no longer has the request (it restarted).
  setInterval(async () => {
    const answer = await ext.runtime.sendMessage({ type: "approval-ping", id }).catch(() => null);
    if (answer?.alive === false && !answered && !sending) showExpired();
  }, 20_000);

  const proceed = () => {
    if (request.kind === "connect") return showConnect(request, ctx);
    if (request.kind === "sendKaspa") return showSendApproval(request, ctx);
    if (request.kind === "signMessage") return showSignApproval(request, ctx);
    if (request.kind === "trestlyTrade") return showTrestlyTradeApproval(request, ctx);
    if (request.kind === "ethConnect") return showConnect(request, ctx);
    if (request.kind === "ethPermit") return showEthPermitApproval(request, ctx);
    return reject();
  };

  /** Before connecting, signing or sending: the worker must still hold the request, with KaPay
   *  unlocked and signed in (audit 2026-11-07). False: another screen has taken over. */
  const claim = async () => {
    const answer = await ext.runtime.sendMessage({ type: "approval-claim", id }).catch(() => null);
    if (answer?.ok) return true;
    leaveScreen();
    if (answer?.reason === "signedOut") showSignedOut(request, reject);
    else if (answer?.reason === "disconnected") {
      answered = true;
      ext.runtime.sendMessage({ type: "approval-result", id, error: true }).catch(() => {});
      showNotice(request, "This site is no longer connected", "Nothing was sent or signed. Connect the site again to continue.");
    }
    else if (answer?.reason === "locked") showApprovalUnlock(request, proceed, reject);
    else showExpired();
    return false;
  };

  /** The network never confirmed an approved payment (SEND_OUTCOME_UNKNOWN): it may still land.
   *  The site hears "may have been sent" (4002, with the txid when known) and this window says
   *  "Not confirmed" with only Close - no Reject, no second Approve that could pay twice. */
  const notConfirmed = (error) => {
    answered = true;
    leaveScreen();
    ext.runtime.sendMessage({ type: "approval-result", id, outcomeUnknown: true, txid: error?.txid || "" }).catch(() => {});
    const txid = /^[0-9a-f]{64}$/i.test(String(error?.txid || "")) ? String(error.txid) : "";
    showNotice(request, "Not confirmed", String(error?.message || error),
      txid ? `<div class="glass list"><div class="list-row stack-tight"><span class="muted small">Transaction</span><span class="mono tiny break">${esc(txid)}</span></div></div>` : "");
  };

  const ctx = { respond, reject, fail, markSending, claim, notConfirmed, armWhenSeen, screen, isAnswered: () => answered };

  if (!(await vault.hasVault())) {
    render(`
      <section class="screen approve">
        ${siteHeader(request.origin)}
        <h2 class="center-text">Set up K first</h2>
        <p class="muted center-text">This site wants to connect, but there is no wallet in this browser yet. Create or import an account in K, then try again on the site.</p>
        <div class="spacer"></div>
        <div class="screen-actions">
          <button id="setup">Open K</button>
          <button id="cancel" class="soft">Cancel</button>
        </div>
      </section>`, "approve");
    $("#setup").onclick = async () => { await ext.tabs.create({ url: ext.runtime.getURL("popup.html?view=tab") }); reject(); };
    $("#cancel").onclick = reject;
    return;
  }
  if (await getLocal(LOGGED_OUT_KEY)) return showSignedOut(request, reject);
  if (!(await vault.isUnlocked())) return showApprovalUnlock(request, proceed, reject);
  // a site opening this window isn't you using KaPay: auto-lock is pushed back only by your own
  // clicks and keys here (audit 2026-11-13)
  proceed();
}

function showApprovalUnlock(request, onUnlocked, reject) {
  render(`
    <section class="screen approve">
      ${siteHeader(request.origin)}
      <p class="muted center-text">Unlock K to continue.</p>
      <form id="form" class="stack">
        <input id="pw" type="password" autocomplete="current-password" placeholder="Password" aria-label="Password" autofocus />
        <p class="error" id="error"></p>
        <button id="unlock" type="submit">Unlock</button>
        <button id="cancel" type="button" class="soft">Cancel</button>
      </form>
    </section>`, "approve");
  $("#cancel").onclick = reject;
  $("#form").onsubmit = async (event) => {
    event.preventDefault();
    const button = $("#unlock");
    button.disabled = true;
    try {
      await vault.unlock($("#pw").value);
      // an unlock here may have run the passphrase migration (EXT-010): its connections follow
      // before this request reads one
      await followOwedConnections();
      resetActivityPing();
      noteActivity();
      onUnlocked();
    } catch (error) {
      $("#error").textContent = error.message;
      button.disabled = false;
      $("#pw").select();
    }
  };
}

// --- connect ----------------------------------------------------------------------------------

async function showConnect(request, ctx) {
  // Trestly's buy page asking for K's Ethereum address (K iOS bc0e6ba9): the same Connect, saying
  // what it's for, and the account's Ethereum address joins its connection
  const ethereum = request.kind === "ethConnect";
  const view = await vault.readAccounts();
  const rows = await Promise.all(view.accounts.map(async (account) => ({
    ...account,
    address: (await wallet.cachedAddresses(account.id))?.main || null,
  })));
  const onScreen = ctx.screen();
  // the account already connected here, else the one open in K
  const existing = (await connections())[request.origin];
  let chosen = ethereum && existing && rows.some((r) => r.id === existing.accountId) ? existing.accountId : view.activeAccountId;
  // Trestly's site: which address it connects, the Chatting Address or a regular one (owner
  // 2026-11-30: "I should be able to choose the address"); quantum-protected ones can't hold kUSDT
  const picksAddress = isTrestlySiteOrigin(request.origin);
  // As K iOS's Open Trestly (TrestlyConnectSheet, owner 2026-11-20 / 2026-11-30): the Chatting
  // Address, every address holding kUSDT, every regular address holding KAS (hidden ones too), and
  // a Fresh Address - each with its KAS and kUSDT. The account open in K is the one whose kUSDT K
  // knows; another account offers its Chatting Address (switch to it in K for the rest).
  // { index (null: Chatting), label, address, kasSompi, units, fresh }
  let choices = [];
  let choicesLoading = false;
  let choicesToken = 0;
  const loadChoices = async (accountId) => {
    if (!picksAddress) return;
    const token = ++choicesToken;
    const current = () => token === choicesToken && chosen === accountId;
    const cached = await wallet.cachedAddresses(accountId).catch(() => null);
    choices = cached?.main ? [{ index: null, label: "Chatting Address", address: cached.main, kasSompi: null, units: null }] : [];
    if (accountId !== view.activeAccountId) {
      try { const b = await wallet.balancesFor(choices.map((c) => c.address)); if (current() && choices[0]) choices[0].kasSompi = b[choices[0].address] ?? null; } catch { /* "--" */ }
      if (current()) paint();
      return;
    }
    choicesLoading = true;
    if (current()) paint();
    try {
      const { kusdtFromChoices, kusdtHoldingsFresh } = await import("./swap-kusdt.js");
      const { kusdt } = await import("./kusdt.js");
      const apply = async () => {
        const list = await kusdtFromChoices().catch(() => null);
        if (!list || !current()) return;
        const next = list.map((c) => ({ index: c.spendingIndex ?? null, label: c.label, address: c.address, kasSompi: c.kasSompi ?? null, units: c.units ?? 0n }));
        // and a fresh regular address, never used, held while this shows (K freshReceiveAddress(for: .trestlyOpen))
        let fresh = null;
        try { fresh = kusdt().freshReceive?.({ hold: true }) || null; } catch { fresh = null; }
        if (fresh?.address && !next.some((c) => c.address === fresh.address)) next.push({ index: fresh.index, label: "Fresh Address", address: fresh.address, kasSompi: 0n, units: 0n, fresh: true });
        choices = next;
        if (pickedIndex != null && !choices.some((c) => c.index === pickedIndex)) pickedIndex = null;
        paint();
        // checked on chain in the background: one used elsewhere is passed over and the next shown in
        // its place, a pick of it let go (K audit 2026-12-08-2 L13)
        if (fresh?.address && !checked.has(fresh.index) && checked.size < 5) {
          checked.add(fresh.index);
          const { kusdtAccountId } = await import("./kusdt.js");
          wallet.checkFreshRegularSlot(kusdtAccountId(), fresh.index)
            .then((used) => { if (used === true && current()) return apply(); return null; })
            .catch(() => {});
        }
      };
      const checked = new Set();
      // what's known at once, then again once the kUSDT is looked up
      await apply();
      await kusdtHoldingsFresh().catch(() => {});
      await apply();
    } finally {
      if (current()) { choicesLoading = false; paint(); }
    }
  };
  // the address connected before, on the same account; else the Chatting Address
  let pickedIndex = existing && existing.accountId === chosen && Number.isInteger(existing.spendingIndex) ? existing.spendingIndex : null;
  let armed = false;
  let busy = false;
  const paint = () => {
    if (!onScreen()) return;
    render(`
      <section class="screen approve">
        ${siteHeader(request.origin)}
        <h2 class="center-text">${ethereum ? "Use K for the card buy?" : "Connect to this site?"}</h2>
        <p class="muted small center-text">${ethereum
          ? "Trestly's buy page will see this account's Ethereum address, where the card's USDC lands, and the Kaspa address you pick, where the kUSDT lands. K signs only the bridge's USDC permit there, and only after you approve it here. K sends no Ethereum transaction."
          : picksAddress
            ? "Trestly will see the address you pick and its KAS and kUSDT. It can ask K to swap or use its pool, and each one opens K for your approval."
            : "It will see this account's chatting address and balance, and it can ask you to send Kaspa or sign messages. Nothing is sent or signed without your approval here."}</p>
        <div class="glass list" role="radiogroup" aria-label="Account">
          ${rows.map((row) => `
            <button class="list-row" role="radio" data-account="${esc(row.id)}" aria-checked="${row.id === chosen}">
              <span class="source-radio">${row.id === chosen ? ICONS.circleCheck : ICONS.circle}</span>
              <span class="tx-meta"><span>${esc(row.name)}</span><span class="mono tiny muted">${esc(row.address ? wallet.shortAddress(row.address) : "")}</span></span>
            </button>`).join("")}
        </div>
        ${picksAddress && choices.length ? `
          <div class="section-header">Which address should Trestly use?${choicesLoading ? ' <span class="spinner small-spin"></span>' : ""}</div>
          <div class="glass list" role="radiogroup" aria-label="Address">
            ${choices.map((c) => `
              <button class="list-row" role="radio" data-pick-address="${c.index ?? "main"}" aria-checked="${c.index === pickedIndex}">
                <span class="source-radio">${c.index === pickedIndex ? ICONS.circleCheck : ICONS.circle}</span>
                <span class="tx-meta"><span>${esc(c.label)}</span><span class="mono tiny muted">${esc(wallet.shortAddress(c.address))}</span></span>
                <span class="connect-balances">
                  <span class="small">${esc(c.kasSompi == null ? "-- KAS" : `${wallet.formatKas(c.kasSompi, 8)} KAS`)}</span>
                  <span class="muted tiny">${esc(c.units == null ? "-- kUSDT" : formatKusdt(BigInt(c.units)))}</span>
                </span>
              </button>`).join("")}
          </div>
          ${choices.length === 1 && chosen !== view.activeAccountId ? '<p class="muted tiny">Switch to this account in K to pick another of its addresses.</p>' : ""}
          <p class="muted tiny">Trestly's swaps, pool and card buy use this address. To change it later, disconnect trestly.io in K's Settings › Connected Sites and connect again.</p>` : ""}
        <p class="error" id="error"></p>
        <div class="spacer"></div>
        <div class="approve-buttons">
          <button id="cancel" class="soft">Cancel</button>
          <button id="ok" ${armed && !busy ? "" : "disabled"}>${busy ? '<span class="spinner"></span>' : "Connect"}</button>
        </div>
      </section>`, "approve");
    for (const row of document.querySelectorAll("[data-account]")) {
      row.onclick = async () => {
        if (chosen === row.dataset.account) return;
        chosen = row.dataset.account;
        pickedIndex = null;
        loadChoices(chosen);
      };
    }
    for (const row of document.querySelectorAll("[data-pick-address]")) {
      row.onclick = () => { pickedIndex = row.dataset.pickAddress === "main" ? null : Number(row.dataset.pickAddress); paint(); };
    }
    $("#cancel").onclick = ctx.reject;
    $("#ok").onclick = async () => {
      if (!armed || busy) return;
      busy = true;
      paint();
      // still waiting in the worker, KaPay unlocked and signed in (audit 2026-11-07)
      if (!(await ctx.claim())) return;
      try {
        const account = rows.find((r) => r.id === chosen);
        // the picked regular address, derived again from the account's words (never the cache)
        const identity = picksAddress && Number.isInteger(pickedIndex)
          ? await wallet.spendingIdentityFor(chosen, pickedIndex)
          : await wallet.identityFor(chosen);
        // a Fresh Address goes on the account's list now that it's handed out, waiting off
        // Manage Addresses until it's paid (K revealFreshReceiveAddress)
        const pickedChoice = choices.find((c) => c.index === pickedIndex);
        if (pickedChoice?.fresh && pickedChoice.address === identity.address) await wallet.revealFreshReceiveSlot(pickedIndex, { accountId: chosen });
        // K's Ethereum address: from this account's words at m/44'/60'/0'/0/0, the key dropped at once
        let ethAddress = null;
        if (ethereum) ethAddress = await ethereumAddressOf(chosen);
        const all = await connections();
        all[request.origin] = {
          accountId: chosen, accountName: account?.name || "", address: identity.address, publicKey: identity.publicKey, connectedAt: Date.now(),
          ...(picksAddress && Number.isInteger(pickedIndex) ? { spendingIndex: pickedIndex } : {}),
          ...(ethAddress ? { ethAddress } : {}),
        };
        await setLocal(CONNECTIONS_KEY, all);
        ctx.respond(ethereum ? [ethAddress] : [identity.address]);
      } catch (error) {
        busy = false;
        paint();
        const shown = $("#error");
        if (shown) shown.textContent = error.message;
      }
    };
  };
  paint();
  loadChoices(chosen);
  ctx.armWhenSeen(() => { armed = true; paint(); }, () => { armed = false; paint(); });
}

/** The Ethereum address of an account's words (m/44'/60'/0'/0/0, with its passphrase). Throws
 *  when the account has no words on this device. */
async function ethereumAddressOf(accountId) {
  const secrets = await vault.accountSecretsById(accountId);
  if (!secrets?.mnemonic) throw new Error("This account has no 12 or 24 words in K, so it has no Ethereum address.");
  const key = ethereumPrivateKey(secrets.mnemonic, secrets.passphrase || "");
  try { return addressOfKey(key); } finally { key.fill(0); }
}

async function connectionFor(request, reject) {
  const connection = (await connections())[request.origin];
  if (!connection) { toast("This site is no longer connected."); reject(); return null; }
  const view = await vault.readAccounts();
  if (!view.accounts.some((a) => a.id === connection.accountId)) { toast("The connected account was removed."); reject(); return null; }
  // The address and key the request will really use: the account's chatting address now. A
  // connection still on an older one is brought up to date first (audit EXT-001).
  const identity = await followAccount(connection.accountId);
  const accountName = view.accounts.find((a) => a.id === connection.accountId)?.name || connection.accountName;
  // A regular address picked for Trestly: derived again, and it must still be the one the site has.
  if (Number.isInteger(connection.spendingIndex)) {
    const own = await wallet.spendingIdentityFor(connection.accountId, connection.spendingIndex).catch(() => null);
    if (!own || own.address !== connection.address) { toast("The connected address isn't this account's any more. Connect again."); reject(); return null; }
    const state = await wallet.spendingState(connection.accountId).catch(() => null);
    return {
      ...connection, address: own.address, publicKey: own.publicKey, main: identity.address, accountName,
      addressLabel: state ? wallet.labelFor(state, connection.spendingIndex) : `Address #${connection.spendingIndex}`,
    };
  }
  return { ...connection, address: identity.address, publicKey: identity.publicKey, main: identity.address, spendingIndex: null, accountName, addressLabel: "Chatting Address" };
}

// --- a trade Trestly's site asked for (K iOS TrestlyProvider.trade / TrestlyApprovalSheet) -------
// The connected address trades (the Chatting Address or the regular one picked at Connect): Trestly's own pinned code prepares it (nothing
// signed), this window shows it, and only on Approve - once the worker still holds the request and
// K is unlocked - is that one address's key handed to their `execute`. A pool that moved to a worse
// quote asks again. One that may have gone out without an answer says so, with only Close.

async function showTrestlyTradeApproval(request, ctx) {
  const connection = await connectionFor(request, ctx.reject);
  if (!connection) return;
  const [method, params] = request.params;
  const onScreen = ctx.screen();
  let closed = false;
  window.addEventListener("beforeunload", () => { closed = true; });
  const notice = (title, text) => {
    render(`
      <section class="screen approve">
        ${siteHeader(request.origin)}
        <h2 class="center-text">${esc(title)}</h2>
        <p class="muted center-text">${esc(text)}</p>
        <div class="spacer"></div>
        <button id="close">Close</button>
      </section>`, "approve");
    $("#close").onclick = () => window.close();
  };
  // the key is the active account's: the connected one has to be the one open in K
  const view = await vault.readAccounts();
  if (view.activeAccountId !== connection.accountId) {
    ctx.fail({ code: TRESTLY_CODE.unauthorized, message: `Switch to ${connection.accountName} in K, then try again.` }, { keepOpen: true });
    notice("Switch accounts first", `This site is connected to ${connection.accountName}. Open K, switch to that account, then try again on the site.`);
    return;
  }
  const { runTrestlyTrade } = await import("./swap-kusdt.js");
  const { syncKusdtAccount, kusdtAccount } = await import("./kusdt.js");
  await syncKusdtAccount();
  if (kusdtAccount() !== connection.main) {
    ctx.fail({ code: TRESTLY_CODE.unauthorized, message: "The connected account isn't the one open in K. Connect again." }, { keepOpen: true });
    notice("Connect again", "The connected account isn't the one open in K. Disconnect the site in Settings › Connected Sites and connect it again.");
    return;
  }
  const target = { label: connection.addressLabel, address: connection.address, spendingIndex: connection.spendingIndex };
  const checking = () => {
    if (!onScreen()) return;
    render(`
      <section class="screen approve">
        ${siteHeader(request.origin)}
        <h2 class="center-text">${esc(TRESTLY_APPROVAL_TEXT.asks)}…</h2>
        <p class="muted center-text">Trestly's own code is checking this with the pool. Nothing is signed or sent yet.</p>
        <div class="center-text"><span class="spinner"></span></div>
      </section>`, "approve");
  };
  checking();

  // the approval: resolves true on Approve, false on Decline. `approving`: the one Approved, for
  // the password and the "sending" screen after it
  let approving = null;
  const askApproval = (req) => new Promise((resolve) => {
    ctx.markSending(false);
    if (!onScreen()) { resolve(false); return; }
    const blocked = trestlyApprovalBlocked(req.prepared);
    let armed = false;
    let decided = false;
    const rows = trestlyApprovalRows({ method: req.method, prepared: req.prepared, seen: req.seen });
    const warnings = trestlyApprovalWarnings(req.prepared);
    const paint = () => {
      if (!onScreen() || decided) return;
      render(`
        <section class="screen approve">
          ${siteHeader(request.origin)}
          <p class="muted small center-text">${esc(TRESTLY_APPROVAL_TEXT.asks)}</p>
          <h2 class="center-text">${esc(trestlyApprovalTitle(req.method, req.prepared))}</h2>
          ${req.seen ? `<p class="warning-text small">${esc(TRESTLY_APPROVAL_TEXT.requote)}</p>` : ""}
          <div class="glass list">
            ${rows.map((r) => `<div class="list-row"><span class="${r.bold ? "strong" : ""}">${esc(r.label)}</span><span class="${r.bold ? "strong" : ""}">${esc(r.value)}</span></div>`).join("")}
            <div class="list-row stack-tight"><span class="muted small">From</span><span>${esc(connection.accountName)} · ${esc(connection.addressLabel)}</span><span class="mono tiny muted break">${esc(connection.address)}</span></div>
            <div class="list-row"><span>Network Fee</span><span>${esc(trestlyFeeText(req.prepared))}</span></div>
          </div>
          ${warnings.map((w) => `<p class="warning-text small">${ICONS.warning} ${esc(w)}</p>`).join("")}
          <p class="muted tiny">${esc(trestlyApprovalNote(req.method))}</p>
          <p class="muted tiny">${esc(TRESTLY_APPROVAL_TEXT.nodes)}</p>
          <div class="spacer"></div>
          <div class="approve-buttons">
            <button id="cancel" class="soft">Decline</button>
            <button id="ok" ${armed && !blocked ? "" : "disabled"}>Approve</button>
          </div>
        </section>`, "approve");
      $("#cancel").onclick = () => resolve(false);
      $("#ok").onclick = () => {
        if (!armed || blocked || decided) return;
        decided = true;
        approving = { ...req, rows };
        resolve(true);
      };
    };
    paint();
    ctx.armWhenSeen(() => { armed = true; paint(); }, () => { armed = false; paint(); });
  });

  // claim() can put up another screen (unlock, expired): that one takes over, and this run ends
  // without answering the site
  let claimTookOver = false;
  try {
    const done = await runTrestlyTrade({
      method, params,
      target,
      askApproval,
      isClosed: () => closed || !onScreen(),
      beforeKey: async () => {
        // a trade a website asked for asks the wallet password before the key is fetched, as its
        // sendKaspa does (spend-auth.js; audit 2026-12-05 K1): Cancel declines, nothing signed.
        // K's own Swap (no beforeKey) asks none.
        const first = approving?.rows?.[0];
        const title = approving ? trestlyApprovalTitle(approving.method, approving.prepared) : "Approve";
        if (!(await confirmSpend({
          title,
          amountText: first ? `${first.label} ${first.value}` : "",
          message: "Enter your wallet password to approve what this site asked for.",
          confirmLabel: "Approve",
        })) || !onScreen()) return false;
        render(`
          <section class="screen approve">
            ${siteHeader(request.origin)}
            <h2 class="center-text">${esc(title)}</h2>
            <p class="muted center-text">Trestly's code is building, signing and sending it. Keep this window open.</p>
            <div class="center-text"><span class="spinner"></span></div>
          </section>`, "approve");
        if (!(await ctx.claim())) { claimTookOver = true; return false; }
        // from here, closing the window tells the site "it may have gone through"
        ctx.markSending(true);
        return true;
      },
    });
    // a swap goes where one of K's own goes (K iOS TrestlyTrade.recordSwap): the address's kUSDT
    // history, the bell, and Buy/Sell History
    if (method === "kusdt_swap") {
      try {
        const [{ swapRecord }, { noteKusdtSwap }, { recordSiteKusdtSwap }, bell] = await Promise.all([
          import("../shared/engine/kusdt-trade.js"), import("./swap-kusdt.js"), import("./swaps.js"), import("./bell.js"),
        ]);
        const record = swapRecord(done);
        bell.useAccount(connection.main);
        noteKusdtSwap({ record, target, owner: connection.main });
        recordSiteKusdtSwap(record, connection.address, connection.main);
      } catch { /* the trade stands; only its records are missing */ }
    }
    ctx.respond(trestlyTradeResult(done.result));
  } catch (error) {
    if (claimTookOver || ctx.isAnswered()) return;
    if (error?.code === TRESTLY_CODE.rejected) { ctx.reject(); return; }
    const message = String(error?.message || error);
    if (error?.maybeSent) {
      ctx.fail({ code: error.code ?? TRESTLY_CODE.failed, message }, { keepOpen: true });
      // in that account's bell too (K iOS 46bde0ad recordMaybeSent)
      if (method === "kusdt_swap") import("./swap-kusdt.js").then((m) => m.noteMaybeSentSwap({ owner: connection.main, message })).catch(() => {});
      notice("Not confirmed", message);
      return;
    }
    ctx.markSending(false);
    ctx.fail({ code: Number.isInteger(error?.code) ? error.code : TRESTLY_CODE.failed, message }, { keepOpen: true });
    notice("This didn't go through", message);
  }
}

// --- the card buy's USDC permit (K iOS bc0e6ba9 CardBuySignSheet) -----------------------------
// "Approve the Bridge": what the permit lets Trestly's bridge take from K's Ethereum address, where
// the kUSDT lands, when the permit ends, and the bridge's whole address (K can't check it: Trestly
// names it from fee caps the permit doesn't carry). Checked again here; signed only on Approve,
// with the connected account's own key, which must still make the address the page was given.

async function showEthPermitApproval(request, ctx) {
  const connection = await connectionFor(request, ctx.reject);
  if (!connection) return;
  const [ethAddress, typed] = request.params;
  const onScreen = ctx.screen();
  let permit;
  try {
    if (String(connection.ethAddress || "").toLowerCase() !== String(ethAddress).toLowerCase()) throw new Error("K's Ethereum address for this site changed. Connect again.");
    permit = parsePermit([ethAddress, typed], ethAddress);
  } catch (error) {
    ctx.fail({ code: TRESTLY_CODE.invalid, message: String(error?.message || error) }, { keepOpen: true });
    showNotice(request, "K won't sign this", String(error?.message || error));
    return;
  }
  const ends = new Date(permit.deadline).toLocaleString(undefined, { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" });
  let armed = false;
  let busy = false;
  const paint = (error = "") => {
    if (!onScreen()) return;
    render(`
      <section class="screen approve">
        ${siteHeader(request.origin)}
        <h2 class="center-text">Approve the Bridge</h2>
        <p class="muted small center-text">One signature lets Trestly's bridge take up to this much USDC from K's Ethereum address and deposit it to Kaspa as kUSDT. No ETH is needed, and no Kaspa leaves your wallet.</p>
        <div class="glass list">
          <div class="list-row"><span>Up to</span><span class="strong">${esc(usdcText(permit.valueUnits))}</span></div>
          <div class="list-row stack-tight"><span class="muted small">kUSDT lands on</span><span>${esc(connection.accountName)} · ${esc(connection.addressLabel)}</span><span class="mono tiny muted break">${esc(connection.address)}</span></div>
          <div class="list-row"><span>Ends</span><span>${esc(ends)}</span></div>
          <div class="list-row stack-tight"><span class="muted small">Bridge</span><span class="mono tiny break">${esc(permit.spender)}</span></div>
          <div class="list-row stack-tight"><span class="muted small">From K's Ethereum address</span><span class="mono tiny muted break">${esc(ethAddress)}</span></div>
        </div>
        <p class="muted tiny">K's Ethereum address comes from this account's words, as any Ethereum wallet would make it.</p>
        ${error ? `<p class="error">${esc(error)}</p>` : ""}
        <div class="spacer"></div>
        <div class="approve-buttons">
          <button id="cancel" class="soft" ${busy ? "disabled" : ""}>Decline</button>
          <button id="ok" ${armed && !busy ? "" : "disabled"}>${busy ? '<span class="spinner"></span>' : "Approve"}</button>
        </div>
      </section>`, "approve");
    $("#cancel").onclick = ctx.reject;
    $("#ok").onclick = async () => {
      if (!armed || busy) return;
      busy = true;
      paint();
      // the wallet password before the permit is signed, as a site's sendKaspa asks it
      // (spend-auth.js; audit 2026-12-05 K1): Cancel declines, nothing signed
      if (!(await confirmSpend({
        title: "Approve the Bridge",
        amountText: `Up to ${usdcText(permit.valueUnits)}`,
        message: "Enter your wallet password to sign the bridge's USDC permit.",
        confirmLabel: "Approve",
      }))) { ctx.reject(); return; }
      // still waiting in the worker, K unlocked and signed in, the site still connected
      if (!(await ctx.claim())) return;
      let key = null;
      try {
        // the permit as it is now (its deadline may have passed while the popup waited)
        const fresh = parsePermit([ethAddress, typed], ethAddress);
        const secrets = await vault.accountSecretsById(connection.accountId);
        if (!secrets?.mnemonic) throw new Error("K couldn't read this account's words.");
        key = ethereumPrivateKey(secrets.mnemonic, secrets.passphrase || "");
        // the key must still make the address the page was given
        if (addressOfKey(key).toLowerCase() !== String(ethAddress).toLowerCase()) throw new Error("K's Ethereum address changed. Connect again on the site.");
        ctx.respond(signDigest(fresh.digest, key));
      } catch (error) {
        busy = false;
        paint(String(error?.message || error));
      } finally {
        key?.fill(0);
      }
    };
  };
  paint();
  ctx.armWhenSeen(() => { armed = true; paint(); }, () => { armed = false; paint(); });
}

// --- send Kaspa -------------------------------------------------------------------------------

async function showSendApproval(request, ctx) {
  const connection = await connectionFor(request, ctx.reject);
  if (!connection) return;
  const onScreen = ctx.screen();
  const [to, sompiText, priorityFeeText] = request.params;
  const amount = BigInt(sompiText);
  // the site's own extra fee, shown on its own row (audit 2026-11-07; capped by background.js)
  const siteFee = BigInt(priorityFeeText || "0");
  // feeRise: the whole fee (network + site) a send said it would pay, more than this window showed
  // (SEND_FEE_CHANGED): shown from then on, and the next Approve pays exactly that
  const state = { fee: null, feeRise: null, available: null, validTo: null, sending: false, error: "", armed: false };
  const shownNetworkFee = () => {
    if (state.feeRise != null) return state.feeRise - siteFee;
    return state.fee != null ? wallet.kasToSompi(state.fee.toFixed(8)) : null;
  };

  const paint = () => {
    if (!onScreen()) return;
    const networkFee = shownNetworkFee();
    const { total } = approvalTotals({ amount, networkFeeSompi: networkFee, siteFeeSompi: siteFee });
    const short = state.available != null && total != null && total > state.available;
    render(`
      <section class="screen approve">
        ${siteHeader(request.origin)}
        <h2 class="center-text">Send Kaspa</h2>
        <div class="approve-amount">${esc(wallet.formatKas(amount, 8))} <span>KAS</span></div>
        <p class="center-text strong">Total ${total != null ? `${esc(wallet.formatKas(total, 8))} KAS` : "—"}</p>
        <div class="glass list">
          <div class="list-row stack-tight"><span class="muted small">To</span><span class="mono small break">${esc(to)}</span></div>
          ${state.validTo === false ? '<div class="list-row error-text">This is not a valid Kaspa address.</div>' : ""}
          <div class="list-row stack-tight"><span class="muted small">From</span><span>${esc(connection.accountName)}</span><span class="mono tiny muted break">${esc(connection.address)}</span></div>
          <div class="list-row"><span>Network Fee</span><span>${networkFee != null ? `${esc(wallet.formatKas(networkFee, 8))} KAS` : '<span class="spinner small-spin"></span>'}</span></div>
          ${siteFee > 0n ? `<div class="list-row"><span>Extra fee set by this site</span><span class="strong">${esc(wallet.formatKas(siteFee, 8))} KAS</span></div>` : ""}
          <div class="list-row"><span class="strong">Total</span><span class="strong">${total != null ? `${esc(wallet.formatKas(total, 8))} KAS` : "—"}</span></div>
          ${state.available != null ? `<div class="list-row"><span class="muted small">Available</span><span class="muted small">${esc(wallet.formatKas(state.available, 8))} KAS</span></div>` : ""}
        </div>
        ${short ? '<p class="error">Not enough Kaspa for this amount plus the fees.</p>' : ""}
        ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
        <div class="spacer"></div>
        <div class="approve-buttons">
          <button id="cancel" class="soft" ${state.sending ? "disabled" : ""}>Reject</button>
          <button id="ok" ${state.sending || !state.armed || state.validTo !== true || networkFee == null || short ? "disabled" : ""}>${state.sending ? '<span class="spinner"></span>' : "Approve"}</button>
        </div>
      </section>`, "approve");
    $("#cancel").onclick = ctx.reject;
    $("#ok").onclick = async () => {
      if (!state.armed || state.sending) return;
      state.sending = true;
      state.error = "";
      paint();
      // still waiting in the worker, KaPay unlocked and signed in (audit 2026-11-07)
      if (!(await ctx.claim())) return;
      try {
        const tip = Math.max(0, state.fee - state.sdkBase) + Number(siteFee) / 1e8;
        const result = await wallet.send({
          source: { kind: "main", accountId: connection.accountId },
          // the From this window showed: a different key (the chatting address changed in another
          // window) is refused before anything is built (SOURCE_CHANGED)
          fromAddress: connection.address,
          fromAccountId: connection.accountId,
          destination: to,
          amountKas: wallet.sompiToKasText(amount),
          tipKas: tip.toFixed(8),
          // the fee this window shows (network + the site's extra): a send rebuilt from other
          // coins that would pay more stops before anything is signed, as the Send screen's does
          expectedFeeSompi: networkFee + siteFee,
          // the password prompt shows what leaves the wallet, the site's own extra fee named
          totalText: total != null ? `${wallet.formatKas(total, 8)} KAS` : null,
          extraFeeText: siteFee > 0n ? `${wallet.formatKas(siteFee, 8)} KAS` : null,
          // asked again after the password, which can sit open while the worker restarts
          beforeBuild: () => ctx.claim(),
          // "may have been sent" (EXT-012) only once the password let it go: closing the window at
          // the password prompt is a plain rejection
          onAuthorized: () => ctx.markSending(true),
        });
        const txid = (result?.txids || [])[result?.txids?.length - 1] || "";
        if (!txid) throw new Error("The node did not return a transaction id.");
        ctx.respond(txid);
      } catch (error) {
        // no answer from the network: it may be on chain, so never Approve or Reject again
        if (error?.code === SEND_OUTCOME_UNKNOWN) return ctx.notConfirmed(error);
        // the request was gone after the password: the claim already shows why, nothing was sent
        if (error?.code === wallet.SEND_ABORTED) return;
        state.sending = false;
        ctx.markSending(false);
        // nothing was sent: built from today's coins it would pay more than shown. The new fee is
        // shown with why, and Approve pays exactly that.
        if (error?.code === SEND_FEE_CHANGED) {
          state.feeRise = error.feeSompi;
          state.error = String(error.message);
          paint();
          return;
        }
        // the password prompt was cancelled: nothing was sent; Approve or Reject again
        state.error = error?.code === wallet.SEND_CANCELLED ? "" : String(error?.message || error);
        paint();
      }
    };
  };
  paint();
  ctx.armWhenSeen(() => { state.armed = true; paint(); }, () => { state.armed = false; paint(); });
  state.validTo = await wallet.isValidAddress(to);
  paint();
  try {
    state.available = (await wallet.balancesFor([connection.address]))[connection.address] ?? 0n;
  } catch { /* shown as unknown */ }
  // No made-up fee when the estimate fails (KaPay iOS 0799cec): Approve stays off and says why.
  try {
    const estimate = await wallet.estimateFee({ address: connection.address, destination: to, amountKas: wallet.sompiToKasText(amount) });
    if (estimate?.policyKas == null) throw new Error("no estimate");
    state.fee = estimate.policyKas;
    state.sdkBase = estimate?.sdkBaseKas ?? 0.00002;
  } catch {
    state.fee = null;
    state.error = "Couldn't work out the network fee. Close this window and try again from the site.";
  }
  paint();
}

// --- sign message -----------------------------------------------------------------------------

async function showSignApproval(request, ctx) {
  const connection = await connectionFor(request, ctx.reject);
  if (!connection) return;
  const [message] = request.params;
  render(`
    <section class="screen approve">
      ${siteHeader(request.origin)}
      <h2 class="center-text">Sign Message</h2>
      <div class="glass list">
        <div class="list-row stack-tight"><span class="muted small">Account</span><span>${esc(connection.accountName)}</span><span class="mono tiny muted break">${esc(connection.address)}</span></div>
      </div>
      <div class="sign-message" tabindex="0" aria-label="Message"></div>
      <p class="muted small">Only sign messages you understand. Signing proves you own this address; it does not send Kaspa.</p>
      <p class="error" id="error"></p>
      <div class="approve-buttons">
        <button id="cancel" class="soft">Reject</button>
        <button id="ok" disabled>Sign</button>
      </div>
    </section>`, "approve");
  // set after render: the testnet KAS -> TKAS relabel never changes the text you sign
  $(".sign-message").textContent = message;
  let armed = false;
  let busy = false;
  $("#cancel").onclick = ctx.reject;
  $("#ok").onclick = async () => {
    const button = $("#ok");
    if (!armed || busy) return;
    busy = true;
    button.disabled = true;
    // still waiting in the worker, KaPay unlocked and signed in (audit 2026-11-07)
    if (!(await ctx.claim())) return;
    try {
      // signed only with the key of the address this screen shows and the site was connected
      // to: a chatting address changed in another window since is refused, nothing signed (as
      // sends' SOURCE_CHANGED; audit 2026-12-05 K3)
      const [now, stored] = await Promise.all([wallet.identityFor(connection.accountId), connections().then((all) => all[request.origin])]);
      if (!signerMatches({ shown: connection.address, derived: now?.address, connected: stored?.accountId === connection.accountId ? stored?.address : null })) {
        // nothing can be signed for what was shown: the site hears no at once, the window says why
        // (audit 2026-12-13 S3: Sign stayed off and the request hung)
        $("#error").textContent = SIGNER_CHANGED_MESSAGE;
        ctx.fail({ code: 4001, message: SIGNER_CHANGED_MESSAGE }, { keepOpen: true });
        return;
      }
      ctx.respond(await wallet.signMessage(connection.accountId, message, { address: connection.address }));
    } catch (error) {
      $("#error").textContent = String(error?.message || error);
      busy = false;
      button.disabled = !armed;
    }
  };
  const setArmed = (on) => {
    armed = on;
    const button = $("#ok");
    if (button && !busy) button.disabled = !on;
  };
  ctx.armWhenSeen(() => setArmed(true), () => setArmed(false));
}
