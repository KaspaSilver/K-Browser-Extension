// Background worker. The wallet itself runs in the popup and the full-tab view (they have the
// DOM, localStorage and a steady WebSocket); this worker does two small jobs: auto-lock, and
// the website-connect broker.
//
// Auto-lock: every interaction in the popup sends "activity", which re-arms a one-shot alarm
// for the user's auto-lock delay. When the alarm fires, the unlock key in storage.session is
// cleared, and the next time the popup opens it asks for the password. storage.session is also
// empty after a browser restart, so a restart always locks.
//
// Website connect: pages call window.kachat (public/inpage.js), the content script
// (public/content.js) forwards each call here, and this worker - which learns the calling site
// from the browser (sender), never from the page - answers the harmless ones and sends the rest
// to an approval window (approve.js). The approval window does the signing and hands the answer
// back. Nothing is approved without the user seeing the site's origin.

import { ext } from "./browser.js";
import {
  isTrestlySiteOrigin, isTrestlySiteForNetwork, TRESTLY_ANY_NETWORK_METHODS, TRESTLY_SITE_METHODS, TRESTLY_TRADE_METHODS, TRESTLY_CODE, TRESTLY_TEXT,
  trestlyNetworkName, trestlyParams, switchNetworkAnswer,
} from "./trestly-site.js";
import { parsePermit, permitCapUnits, smallUint, ETH_CHAIN_ID, PERMIT_TEXT } from "./ethereum.js";
import {
  rejected, maybeSent, approvalAnswer, claimDecision, sitePriorityFee, openCooldownLeft,
  connectionChangeEvents, networkSwitchEvents, openStateEvents,
} from "./site-rules.js";

const ALARM = "kachat.autolock";
const CLIPBOARD_ALARM = "kachat.clear-clipboard";
const SETTINGS_KEY = "kachat.settings";
const DEFAULT_AUTOLOCK_MINUTES = 15;

async function autoLockMinutes() {
  const settings = (await ext.storage.local.get(SETTINGS_KEY))?.[SETTINGS_KEY] || {};
  const minutes = Number(settings.autoLockMinutes);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_AUTOLOCK_MINUTES;
}

async function armAutoLock() {
  await ext.alarms.create(ALARM, { delayInMinutes: await autoLockMinutes() });
}

// Locking removes the unlock key only: the site-tab registry (also in storage.session) has to
// outlive a lock, or open dApp tabs stop hearing account and network events (audit EXT-009).
const UNLOCK_KEY = "kachat.unlockKey";

async function lockNow() {
  await ext.alarms.clear(ALARM);
  await ext.storage.session.remove(UNLOCK_KEY);
}
const NETWORK_MIRROR_KEY = "kachat.network"; // net.js mirrors the pages' choice here (no localStorage in a worker)

// Log Out in KaPay (onboarding.js LOGGED_OUT_KEY) leaves the vault unlocked; for websites it counts
// as locked (audit 2026-11-07): no address, no approvals, no events carrying the address.
const LOGGED_OUT_KEY = "kachat.loggedOut";

async function onTestnet() {
  return (await ext.storage.local.get(NETWORK_MIRROR_KEY))?.[NETWORK_MIRROR_KEY] === "testnet";
}
/** Who a connection is: its account and, for a regular address picked for Trestly, that address. */
function connectedAs(connection) {
  return connection ? `${connection.accountId}|${Number.isInteger(connection.spendingIndex) ? connection.spendingIndex : "main"}` : null;
}
/** Connections are kept per network, like the pages' net.js netKey. */
async function connectionsKey() {
  return (await onTestnet()) ? "kachat.connections.testnet" : "kachat.connections";
}
const MAX_MESSAGE_LENGTH = 4096;

// rejected() and maybeSent() (4002, audit EXT-012) live in site-rules.js with the approval answers.
const unauthorized = () => ({ error: { code: 4100, message: "Connect first: call kachat.requestAccounts()." } });
const invalid = (message) => ({ error: { code: -32602, message } });

/** Approvals waiting on the user: id -> { id, origin, kind, params, resolve, windowId, done }.
 *  Kept in memory only, on purpose: the site's call is an open message channel that dies with
 *  this worker, so after a restart there is no one left to answer - the approval window claims
 *  the request before acting ("approval-claim") and shows it expired (audit 2026-11-07). */
const approvals = new Map();
/** origin -> when its last request was rejected (the cooldown, audit 2026-11-07). */
const lastRejected = new Map();
/** When any site's last request was rejected: a Connect, from a site not connected, waits it out
 *  too (audit 2026-12-05 K4). */
let lastRejectedAnySite = null;

/** Answers the site once; later answers (a second click, the window closing) are dropped. */
function settle(entry, answer) {
  if (entry.done) return;
  entry.done = true;
  entry.resolve(answer);
}

async function connections() {
  return (await ext.storage.local.get(await connectionsKey()))?.[await connectionsKey()] || {};
}

async function isUnlocked() {
  return Boolean((await ext.storage.session.get(UNLOCK_KEY))?.[UNLOCK_KEY]);
}

async function isLoggedOut() {
  return Boolean((await ext.storage.local.get(LOGGED_OUT_KEY))?.[LOGGED_OUT_KEY]);
}

/** What websites may see: unlocked and signed in (audit 2026-11-07). */
async function openForSites() {
  return (await isUnlocked()) && !(await isLoggedOut());
}

/** The calling site, from the browser's own record of the sender: top frame, http(s) only. */
function siteOrigin(sender) {
  if (sender?.id !== ext.runtime.id || !sender.tab) return null;
  if (sender.frameId != null && sender.frameId !== 0) return null;
  try {
    const url = new URL(sender.origin || sender.url);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

// The popup, the tab view and the approval window (which, being a window, has a tab too). A
// content script's sender URL is the website's, so it never passes.
function fromExtensionPage(sender) {
  return sender?.id === ext.runtime.id && String(sender.url || "").startsWith(ext.runtime.getURL(""));
}

async function restApi() {
  const settings = (await ext.storage.local.get(SETTINGS_KEY))?.[SETTINGS_KEY] || {};
  const testnet = await onTestnet();
  const configured = testnet ? settings.restApiTestnet : settings.restApi;
  return String(configured || (testnet ? "https://api-tn10.kaspa.org" : "https://api.kaspa.org")).replace(/\/+$/, "");
}

async function balanceOf(address) {
  const response = await fetch(`${await restApi()}/addresses/${encodeURIComponent(address)}/balance`, { headers: { Accept: "application/json" } });
  if (!response.ok) return { error: { code: 4900, message: `Balance unavailable (HTTP ${response.status}).` } };
  const json = await response.json();
  const total = Number(json?.balance ?? 0);
  return { result: { confirmed: total, unconfirmed: 0, total } };
}

// Where a site's request is answered: K's own toolbar popup, over the site's window (owner
// 2026-11-30: "it should remain in the browser extension" - a window of its own came up full
// screen when the browser was). The popup's page is pointed at the request just for that one
// opening, then set back. A browser that can't open the popup itself (Firefox without a click,
// Chromium before 127) gets the small window as before.
const POPUP_PAGE = "popup.html";
async function resetActionPopupNow() {
  try { await ext.action?.setPopup?.({ popup: POPUP_PAGE }); } catch { /* as it was */ }
}
// The popup page is one setting for the whole browser: pointing it at a request, opening it and
// setting it back take turns through one chain, and the next request waits until this one's page
// is up (or POPUP_LOAD_MS), so two sites asking at once can't open B's request in A's popup
// (audit 2026-12-05 K5).
let popupChain = Promise.resolve();
function resetActionPopup() {
  popupChain = popupChain.then(resetActionPopupNow).catch(() => {});
  return popupChain;
}
// a worker that restarted holds no requests: the popup is K's own again
resetActionPopup();
/** Opens `entry`'s request in K's toolbar popup: true once it opened. `entry.popupLoaded()` (its
 *  page connected, or it was answered) lets the next request have the popup. */
function openInToolbarPopup(entry, windowId) {
  if (typeof ext.action?.openPopup !== "function" || typeof ext.action?.setPopup !== "function") return Promise.resolve(false);
  let opened;
  const result = new Promise((resolve) => { opened = resolve; });
  popupChain = popupChain.then(async () => {
    try {
      await ext.action.setPopup({ popup: `${POPUP_PAGE}?view=approve&id=${encodeURIComponent(entry.id)}` });
      await ext.action.openPopup(Number.isInteger(windowId) ? { windowId } : {});
    } catch {
      await resetActionPopupNow();
      opened(false);
      return;
    }
    opened(true);
    await new Promise((resolve) => {
      if (entry.port || entry.done) { resolve(); return; }
      entry.popupLoaded = resolve;
      setTimeout(resolve, POPUP_LOAD_MS);
    });
    await resetActionPopupNow();
  }).catch(() => opened(false));
  return result;
}
// The page answering a request connects a port named for it (approve.js): the popup closing - a
// click elsewhere closes it - is a rejection, or "may have been sent" once it was sending, as
// closing the window is.
const POPUP_LOAD_MS = 15_000;
const MAX_PENDING_APPROVALS = 3;
ext.runtime.onConnect?.addListener((port) => {
  if (!String(port?.name || "").startsWith("approval:") || !fromExtensionPage(port.sender)) return;
  const entry = approvals.get(port.name.slice("approval:".length));
  if (!entry) { try { port.disconnect(); } catch { /* gone */ } return; }
  entry.port = port;
  entry.popupLoaded?.();
  port.onDisconnect.addListener(() => {
    if (entry.port === port) settle(entry, entry.sending ? maybeSent() : rejected());
  });
});

async function openApproval(origin, kind, params, windowId = null) {
  for (const entry of approvals.values()) {
    if (entry.origin === origin) return { error: { code: -32002, message: "A request from this site is already waiting in K." } };
  }
  // a few at once across every site (audit 2026-11-30 #4): a page hopping subdomains can't stack up
  // windows, each a new origin
  if (approvals.size >= MAX_PENDING_APPROVALS) return { error: { code: -32002, message: "K is already waiting on other requests. Answer those first." } };
  // just rejected: the site waits a moment before it can open another window (audit 2026-11-07);
  // a Connect waits after any site's rejection too (audit 2026-12-05 K4)
  if (openCooldownLeft({ kind, originRejectedAt: lastRejected.get(origin), anyRejectedAt: lastRejectedAnySite, now: Date.now() }) > 0) {
    const own = openCooldownLeft({ kind: "", originRejectedAt: lastRejected.get(origin), now: Date.now() }) > 0;
    return { error: { code: 4001, message: own
      ? "The last request from this site was just rejected in K. Wait a few seconds before asking again."
      : "A request was just rejected in K. Wait a few seconds before asking again." } };
  }
  const id = crypto.randomUUID();
  const entry = { id, origin, kind, params, createdAt: Date.now(), windowId: null, done: false, keepWindow: false };
  // what it was asked under: the network, and the account and address the site is connected to - a
  // switch of either before it's approved leaves it expired, never acted on for another one (audit
  // 2026-12-13 S2, S4)
  entry.testnet = await onTestnet();
  entry.connectedAs = connectedAs((await connections())[origin]);
  const answer = new Promise((resolve) => { entry.resolve = resolve; });
  approvals.set(id, entry);
  entry.inPopup = await openInToolbarPopup(entry, windowId);
  if (entry.inPopup) {
    // a popup that closed before its page could say so: the request ends as rejected
    setTimeout(() => { if (!entry.port && !entry.done) settle(entry, rejected()); }, POPUP_LOAD_MS);
  } else {
    try {
      const win = await ext.windows.create({
        url: ext.runtime.getURL(`${POPUP_PAGE}?view=approve&id=${encodeURIComponent(id)}`),
        type: "popup", width: 380, height: 640, focused: true,
      });
      entry.windowId = win?.id ?? null;
    } catch {
      approvals.delete(id);
      return { error: { code: 4900, message: "Couldn't open K." } };
    }
  }
  const result = await answer;
  approvals.delete(id);
  if (entry.inPopup) entry.popupLoaded?.();
  if (result?.error?.code === 4001) {
    lastRejected.set(origin, Date.now());
    lastRejectedAnySite = Date.now();
  }
  // a "Not confirmed" send stays on screen until the user closes it
  if (entry.windowId != null && !entry.keepWindow) ext.windows.remove(entry.windowId).catch(() => {});
  return result;
}

// A connection on a regular address (Trestly's Connect lets you pick one) is for Trestly's trades:
// sends and signatures use the chatting key, which isn't the address the site was given (audit
// 2026-11-30 #3), so they are refused, nothing asked.
function regularAddressOnly() {
  return { error: { code: 4200, message: "This site is connected with a regular address, which K uses for kUSDT trades only. Connect with the Chatting Address to send or sign." } };
}

async function handleSiteRequest(method, params, origin, windowId = null) {
  let connection = (await connections())[origin] || null;
  // A connection to an account no longer in the vault is no connection (audit EXT-002).
  const accountIds = (await ext.storage.local.get("kachat.accountIds"))["kachat.accountIds"];
  if (connection && Array.isArray(accountIds) && !accountIds.includes(connection.accountId)) connection = null;
  const open = connection && (await openForSites());
  switch (method) {
    case "getNetwork":
      // Only a connected site learns the network (audit EXT-013): anyone else could fingerprint it.
      return { result: connection ? ((await onTestnet()) ? "testnet-10" : "mainnet") : null };
    case "getAccounts":
      return { result: open ? [connection.address] : [] };
    case "requestAccounts":
      if (open) return { result: [connection.address] };
      return openApproval(origin, "connect", [], windowId);
    case "getPublicKey":
      return open ? { result: connection.publicKey } : unauthorized();
    case "getBalance":
      return open ? balanceOf(connection.address) : unauthorized();
    case "disconnect": {
      // on both networks, as Settings' Disconnect (audit 2026-12-05 K6)
      for (const key of Object.keys(CONNECTION_KEYS)) {
        const all = (await ext.storage.local.get(key))?.[key] || {};
        if (!(origin in all)) continue;
        delete all[origin];
        await ext.storage.local.set({ [key]: all });
      }
      return { result: true };
    }
    case "sendKaspa": {
      if (!connection) return unauthorized();
      if (Number.isInteger(connection.spendingIndex)) return regularAddressOnly();
      const [to, sompi, options] = params;
      const prefix = (await onTestnet()) ? "kaspatest:" : "kaspa:";
      if (typeof to !== "string" || !to.trim().toLowerCase().startsWith(prefix) || !/^[a-z]+:[a-z0-9]{50,90}$/.test(to.trim().toLowerCase())) return invalid(`sendKaspa: a ${prefix} address is required.`);
      if (!/^\d{1,19}$/.test(String(sompi)) || BigInt(sompi) <= 0n) return invalid("sendKaspa: the amount is a whole number of sompi above zero.");
      // capped (audit 2026-11-07): the approval window shows it as its own "set by this site" row
      const priorityFee = sitePriorityFee(options?.priorityFee);
      if (priorityFee.error) return invalid(priorityFee.error);
      return openApproval(origin, "sendKaspa", [to.trim().toLowerCase(), String(sompi), priorityFee.sompi], windowId);
    }
    case "signMessage": {
      if (!connection) return unauthorized();
      if (Number.isInteger(connection.spendingIndex)) return regularAddressOnly();
      const [message] = params;
      if (typeof message !== "string" || !message.length) return invalid("signMessage: the message is required.");
      if (message.length > MAX_MESSAGE_LENGTH) return invalid(`signMessage: messages are limited to ${MAX_MESSAGE_LENGTH} characters.`);
      return openApproval(origin, "signMessage", [message], windowId);
    }
    default:
      return { error: { code: 4200, message: `K does not support ${String(method).slice(0, 40)}.` } };
  }
}

// --- Trestly's site (K iOS TrestlyProvider, src/trestly-site.js) ------------------------------
// trestly.io looks for a kUSDT wallet at window.kusdt (public/inpage.js puts K there on Trestly's
// origins only); its requests come here as "trestly-request". Connecting is K's usual Connect
// window (the account's Chatting Address); the balances are read in the offscreen page; each trade
// opens K's approval window, where Trestly's own code builds it and the key is used only on Approve.

/** The site's connection to an account still in the vault, and whether K is open for sites now. */
async function siteConnection(origin) {
  let connection = (await connections())[origin] || null;
  // A connection to an account no longer in the vault is no connection (audit EXT-002).
  const accountIds = (await ext.storage.local.get("kachat.accountIds"))["kachat.accountIds"];
  if (connection && Array.isArray(accountIds) && !accountIds.includes(connection.accountId)) connection = null;
  return { connection, open: Boolean(connection) && (await openForSites()) };
}

const trestlyError = (code, message) => ({ error: { code, message } });

async function handleTrestlyRequest(method, rawParams, origin, windowId = null) {
  const { connection, open } = await siteConnection(origin);
  const testnet = await onTestnet();
  // the other network's Trestly site: which network K is on, and nothing more (W4)
  if (!isTrestlySiteForNetwork(origin, testnet) && !TRESTLY_ANY_NETWORK_METHODS.includes(method)) {
    return trestlyError(TRESTLY_CODE.unsupported, TRESTLY_TEXT.otherNetwork);
  }
  const checked = trestlyParams(rawParams);
  if (checked.error) return checked;
  const params = checked.params;
  switch (method) {
    case "kaspa_requestAccounts":
      if (open) return { result: [connection.address] };
      return openApproval(origin, "connect", [], windowId);
    case "kaspa_getAccounts":
      return { result: open ? [connection.address] : [] };
    case "kaspa_getNetwork":
      return { result: trestlyNetworkName(testnet) };
    case "kaspa_switchNetwork":
      if (!open) return trestlyError(TRESTLY_CODE.unauthorized, TRESTLY_TEXT.connectFirst);
      return switchNetworkAnswer(params, testnet);
    case "kusdt_capabilities":
      return { result: [...TRESTLY_SITE_METHODS] };
    case "kusdt_getBalances":
      if (!open) return trestlyError(TRESTLY_CODE.unauthorized, TRESTLY_TEXT.connectFirst);
      return trestlyBalances(connection.address);
    default:
      if (TRESTLY_TRADE_METHODS.includes(method)) {
        if (!open) return trestlyError(TRESTLY_CODE.unauthorized, TRESTLY_TEXT.connectFirst);
        if (params == null || typeof params !== "object" || Array.isArray(params)) return trestlyError(TRESTLY_CODE.invalid, TRESTLY_TEXT.expectedParams);
        return openApproval(origin, "trestlyTrade", [method, params], windowId);
      }
      return trestlyError(TRESTLY_CODE.unsupported, TRESTLY_TEXT.unsupported(method));
  }
}

// --- K's Ethereum address on Trestly's buy page (K iOS bc0e6ba9 CardBuyEthereumProvider) -------
// Trestly sells USDC by card into the buyer's own Ethereum address, which signs one USDC permit
// for Trestly's bridge (src/ethereum.js). K is that wallet on https://trestly.io, mainnet only:
// the address (from the account's words, m/44'/60'/0'/0/0) after K's Connect window says so, the
// chain, and the permit - checked field by field here, against the order's amount when Trestly
// says it, then shown in K's popup and signed only on Approve. Everything else is 4200.
const ETH_ORIGIN = "https://trestly.io";
const ETH_CODE = Object.freeze({ rejected: 4001, unauthorized: 4100, unsupported: 4200, unknownChain: 4902, invalid: -32602, failed: -32603 });
const CARD_SESSIONS_KEY = "kachat.trestlyCardSessions"; // tabId -> the card order's session (storage.session)

/** The card order as Trestly's site says it, through the tab (content.js), when the page reported
 *  its session: `{ dollars, mismatch }` - its amount (null until known), and whether its kUSDT goes
 *  to an address other than the connected one. Null when there's no order to ask about. */
async function cardOrder(tabId, kaspaAddress) {
  if (tabId == null) return null;
  const sessions = (await ext.storage.session.get(CARD_SESSIONS_KEY))[CARD_SESSIONS_KEY] || {};
  // the order this page reported last, never a paid one still bridging: held to the earlier order's
  // amount, a second order in the same tab was refused at its permit (K iOS bf7867f7, audit 2026-12-07 M12)
  const session = sessions[tabId]?.page;
  if (!session) return null;
  let answer = null;
  try { answer = await ext.tabs.sendMessage(tabId, { type: "trestly-order", session }); } catch { answer = null; }
  if (!answer) return null;
  const mismatch = Boolean(answer.kaspaAddress) && String(answer.kaspaAddress).toLowerCase() !== String(kaspaAddress).toLowerCase();
  const dollars = Number(answer.dollars);
  return { dollars: Number.isFinite(dollars) && dollars > 0 && dollars <= 1_000_000 ? dollars : null, mismatch };
}

// The page reports its order's session several times in a row (saved, then paid): one write at a
// time, and a paid order still on its way isn't swapped for a new one nobody has paid (K iOS
// CardBuyTracker.follow).
let cardSessionsChain = Promise.resolve();
function noteCardSession(tabId, session, paid) {
  cardSessionsChain = cardSessionsChain.then(async () => {
    const all = (await ext.storage.session.get(CARD_SESSIONS_KEY))[CARD_SESSIONS_KEY] || {};
    const current = all[tabId];
    if (current?.session === session) {
      if ((!paid || current.paid) && current.page === session) return;
    } else if (current?.paid && !paid) {
      // the paid order is still followed; the permit is capped for the one the page is on now
      if (current.page === session) return;
      all[tabId] = { ...current, page: session };
      await ext.storage.session.set({ [CARD_SESSIONS_KEY]: all });
      return;
    }
    all[tabId] = { session, page: session, paid: Boolean(paid) || Boolean(current?.session === session && current.paid) };
    await ext.storage.session.set({ [CARD_SESSIONS_KEY]: all });
  }).catch(() => {});
  return cardSessionsChain;
}

/** The page's order has its permit: the next one isn't capped by it. */
function forgetCardPage(tabId) {
  if (tabId == null) return Promise.resolve();
  cardSessionsChain = cardSessionsChain.then(async () => {
    const all = (await ext.storage.session.get(CARD_SESSIONS_KEY))[CARD_SESSIONS_KEY] || {};
    if (!all[tabId]?.page) return;
    all[tabId] = { ...all[tabId], page: null };
    await ext.storage.session.set({ [CARD_SESSIONS_KEY]: all });
  }).catch(() => {});
  return cardSessionsChain;
}

async function handleTrestlyEthRequest(method, params, origin, windowId = null, tabId = null) {
  if (origin !== ETH_ORIGIN) return trestlyError(ETH_CODE.unauthorized, TRESTLY_TEXT.notThisSite);
  if (await onTestnet()) return trestlyError(ETH_CODE.unauthorized, "K's card buy is on mainnet only. Switch K to mainnet in Settings.");
  const text = (() => { try { return JSON.stringify(params ?? null); } catch { return null; } })();
  if (text == null || text.length > 16384) return trestlyError(ETH_CODE.invalid, "Params must be JSON of at most 16384 characters.");
  const { connection, open } = await siteConnection(origin);
  const ethAddress = open ? connection.ethAddress || null : null;
  switch (method) {
    case "eth_requestAccounts":
      if (ethAddress) return { result: [ethAddress] };
      return openApproval(origin, "ethConnect", [], windowId);
    case "eth_accounts":
      return { result: ethAddress ? [ethAddress] : [] };
    case "eth_chainId":
      return { result: `0x${ETH_CHAIN_ID.toString(16)}` };
    case "net_version":
      return { result: String(ETH_CHAIN_ID) };
    case "wallet_switchEthereumChain": {
      const asked = Array.isArray(params) ? params[0]?.chainId : null;
      if (smallUint(asked) !== BigInt(ETH_CHAIN_ID)) return trestlyError(ETH_CODE.unknownChain, "K's Ethereum address is on Ethereum only.");
      return { result: null };
    }
    case "k_session": {
      const session = params?.session;
      if (tabId != null && typeof session === "string" && /^[A-Za-z0-9_-]{6,200}$/.test(session)) {
        await noteCardSession(tabId, session, params?.paid === true);
      }
      return { result: null };
    }
    case "eth_signTypedData_v4": {
      if (!ethAddress) return trestlyError(ETH_CODE.unauthorized, TRESTLY_TEXT.connectFirst);
      let permit;
      try { permit = parsePermit(params, ethAddress); } catch (error) { return trestlyError(ETH_CODE.invalid, String(error?.message || error)); }
      // Never more than the order paid for (K iOS audit 2026-11-27 L2). Not refused when it isn't
      // known yet: the page asks for the permit before the card is charged, maybe before the order
      // is saved. The popup shows the amount and the spender before anything is signed.
      const order = await cardOrder(tabId, connection.address);
      // an order whose kUSDT Trestly says goes somewhere else: K won't sign for it (review 2026-11-30)
      if (order?.mismatch) return trestlyError(ETH_CODE.invalid, PERMIT_TEXT.otherAddress);
      const cap = permitCapUnits(order?.dollars ?? null);
      if (cap != null && permit.valueUnits > cap) return trestlyError(ETH_CODE.invalid, PERMIT_TEXT.moreThanOrder);
      const signed = await openApproval(origin, "ethPermit", [ethAddress, params[1]], windowId);
      // a later permit on this page is for a new order until the page reports it (K iOS bf7867f7 M12)
      if (signed?.result != null) await forgetCardPage(tabId);
      return signed;
    }
    default:
      return trestlyError(ETH_CODE.unsupported, "K signs only the bridge's USDC permit here.");
  }
}

// The offscreen page (offscreen.html): one per extension, opened for the clipboard clear or for
// Trestly's balance reads, and closed once neither needs it - Trestly's after 3 quiet minutes.
const OFFSCREEN_IDLE_MS = 180_000;
let offscreenUsers = 0;
let offscreenIdleTimer = null;
let offscreenOpening = null;
async function ensureOffscreen() {
  if (!ext.offscreen?.createDocument) return false;
  if (!offscreenOpening) {
    offscreenOpening = (async () => {
      try {
        await ext.offscreen.createDocument({
          url: "offscreen.html",
          reasons: ["CLIPBOARD", "LOCAL_STORAGE"],
          justification: "Clears copied 12 or 24 words or a private key from the clipboard after 30 seconds, and reads the connected address's KAS and kUSDT for Trestly's site from a Kaspa node.",
        });
      } catch { /* already open */ }
    })().finally(() => { offscreenOpening = null; });
  }
  await offscreenOpening;
  return true;
}
async function closeOffscreenIfIdle() {
  if (offscreenUsers > 0 || offscreenIdleTimer) return;
  try { await ext.offscreen?.closeDocument?.(); } catch { /* already closed */ }
}
function keepOffscreenForTrestly() {
  clearTimeout(offscreenIdleTimer);
  offscreenIdleTimer = setTimeout(() => { offscreenIdleTimer = null; closeOffscreenIfIdle(); }, OFFSCREEN_IDLE_MS);
}

/** `kusdt_getBalances`: the address's plain KAS and node-checked kUSDT, as decimal strings. */
async function trestlyBalances(address) {
  if (!(await ensureOffscreen())) return trestlyError(TRESTLY_CODE.failed, TRESTLY_TEXT.balancesFailed);
  offscreenUsers += 1;
  try {
    const lastNodeKey = (await onTestnet()) ? "kachat.lastNode.testnet" : "kachat.lastNode";
    const lastNode = (await ext.storage.local.get(lastNodeKey))?.[lastNodeKey] || null;
    const answer = await ext.runtime.sendMessage({ type: "offscreen-trestly-balances", address, lastNode });
    const kas = answer?.result?.kas;
    const kusdt = answer?.result?.kusdt;
    if (!/^\d+$/.test(String(kas ?? "")) || !/^\d+$/.test(String(kusdt ?? ""))) return trestlyError(TRESTLY_CODE.failed, TRESTLY_TEXT.balancesFailed);
    return { result: { kas: String(kas), kusdt: String(kusdt) } };
  } catch {
    return trestlyError(TRESTLY_CODE.failed, TRESTLY_TEXT.balancesFailed);
  } finally {
    offscreenUsers -= 1;
    keepOffscreenForTrestly();
  }
}

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message?.type) {
    // Only KaPay's own pages keep the wallet awake or lock it - a website's process can't hold off
    // the auto-lock (audit 2026-11-07).
    case "activity":
      if (fromExtensionPage(sender)) armAutoLock();
      return false;
    case "clear-clipboard-soon": {
      // A recovery phrase or private key was copied: clear the clipboard in 30 s (audit EXT-003).
      if (!fromExtensionPage(sender) || !ext.offscreen?.createDocument) { sendResponse({ supported: false }); return false; }
      ext.alarms.create(CLIPBOARD_ALARM, { when: Date.now() + 30_000 });
      // Chrome before 120 runs alarms a minute out at the soonest: a timer here clears it at
      // 30 s as the toast says, the alarm stays for a worker that slept (audit 2026-12-05 K7)
      clearTimeout(clipboardTimer);
      clipboardTimer = setTimeout(() => {
        clipboardTimer = null;
        Promise.resolve(ext.alarms.clear(CLIPBOARD_ALARM)).catch(() => {});
        clearClipboard();
      }, 30_000);
      sendResponse({ supported: true });
      return false;
    }
    case "lock":
      if (fromExtensionPage(sender)) lockNow();
      return false;
    case "site-hello":
      rememberSiteTab(sender).catch(() => {});
      return false;
    case "trestly-request": {
      rememberSiteTab(sender).catch(() => {});
      const origin = siteOrigin(sender);
      // Trestly's own site only (K iOS: the bridge answers only the Trestly origin's main frame)
      if (!origin || !isTrestlySiteOrigin(origin)) { sendResponse(trestlyError(TRESTLY_CODE.unauthorized, TRESTLY_TEXT.notThisSite)); return false; }
      const method = String(message.method || "");
      if (!method || method.length > 64) { sendResponse(trestlyError(TRESTLY_CODE.invalid, TRESTLY_TEXT.expectedParams)); return false; }
      handleTrestlyRequest(method, message.params ?? null, origin, sender?.tab?.windowId ?? null)
        .then(sendResponse, () => sendResponse(trestlyError(TRESTLY_CODE.failed, "K hit an error.")));
      return true;
    }
    case "trestly-eth-request": {
      rememberSiteTab(sender).catch(() => {});
      const origin = siteOrigin(sender);
      if (!origin) { sendResponse(trestlyError(ETH_CODE.unauthorized, TRESTLY_TEXT.notThisSite)); return false; }
      const method = String(message.method || "");
      if (!method || method.length > 64) { sendResponse(trestlyError(ETH_CODE.invalid, TRESTLY_TEXT.expectedParams)); return false; }
      handleTrestlyEthRequest(method, message.params ?? null, origin, sender?.tab?.windowId ?? null, sender?.tab?.id ?? null)
        .then(sendResponse, () => sendResponse(trestlyError(ETH_CODE.failed, "K hit an error.")));
      return true;
    }
    case "dapp-request": {
      rememberSiteTab(sender).catch(() => {});
      const origin = siteOrigin(sender);
      if (!origin) { sendResponse({ error: { code: 4100, message: "Requests are only accepted from the page itself." } }); return false; }
      handleSiteRequest(String(message.method || ""), Array.isArray(message.params) ? message.params : [], origin, sender?.tab?.windowId ?? null)
        .then(sendResponse, () => sendResponse({ error: { code: 4900, message: "K hit an error." } }));
      return true;
    }
    case "approval-get": {
      if (!fromExtensionPage(sender)) return false;
      const entry = approvals.get(message.id);
      sendResponse(entry ? { id: entry.id, origin: entry.origin, kind: entry.kind, params: entry.params } : null);
      return false;
    }
    case "approval-claim": {
      // The window asks before it connects, signs or sends: is the request still waiting here, and
      // is KaPay unlocked and signed in? After a worker restart the site has already been told
      // "KaPay is unavailable", so nothing may happen for it (audit 2026-11-07).
      if (!fromExtensionPage(sender)) return false;
      const entry = approvals.get(message.id);
      Promise.all([isUnlocked(), isLoggedOut(), connections(), onTestnet()])
        .then(([unlocked, loggedOut, all, testnet]) => sendResponse(claimDecision({
          entry, unlocked, loggedOut,
          connected: Boolean(entry && all[entry.origin]),
          sameNetwork: !entry || entry.testnet === testnet,
          sameConnection: !entry || entry.connectedAs == null || entry.connectedAs === connectedAs(all[entry.origin]),
        })))
        .catch(() => sendResponse({ ok: false, reason: "expired" }));
      return true;
    }
    case "approval-result": {
      if (!fromExtensionPage(sender)) return false;
      const entry = approvals.get(message.id);
      if (!entry) return false;
      // "Not confirmed" (SEND_OUTCOME_UNKNOWN), or a Trestly trade's error: the window stays up with
      // only Close
      if (message.outcomeUnknown || message.keepWindow === true) entry.keepWindow = true;
      settle(entry, approvalAnswer(entry, message));
      return false;
    }
    case "approval-sending": {
      // An approved payment is being built and submitted from the approval window.
      if (!fromExtensionPage(sender)) return false;
      const entry = approvals.get(message.id);
      // (a send that failed before reaching the node clears it again)
      if (entry) entry.sending = message.sending !== false;
      return false;
    }
    case "approval-ping": {
      // The approval window keeps this worker awake while the user decides, and learns when the
      // request is gone (a restarted worker has none).
      if (!fromExtensionPage(sender)) return false;
      const entry = approvals.get(message.id);
      sendResponse({ alive: Boolean(entry && !entry.done) });
      return false;
    }
    default:
      return false;
  }
});

// Closing the approval window is a rejection - unless it was already sending an approved payment.
ext.windows?.onRemoved?.addListener((windowId) => {
  for (const entry of approvals.values()) if (entry.windowId === windowId) settle(entry, entry.sending ? maybeSent() : rejected());
});

ext.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) lockNow();
  if (alarm.name === CLIPBOARD_ALARM) clearClipboard();
});

let clipboardTimer = null;

/** Empties the clipboard from an offscreen page - it needs no focus and outlives the popup. It
 *  writes an empty string without reading first, so a copy made in the 30 s is cleared too. */
async function clearClipboard() {
  if (!(await ensureOffscreen())) return;
  offscreenUsers += 1;
  try { await ext.runtime.sendMessage({ type: "offscreen-clear-clipboard" }); } catch { /* the page wasn't ready */ }
  finally { offscreenUsers -= 1; }
  // kept while Trestly's site still reads balances through it
  await closeOffscreenIfIdle();
}

// --- Storage stays with the extension (audit EXT-006) ---------------------------------------
// Content scripts run inside web pages' processes, so they get no access to storage.local (the
// encrypted vault, connections, cached addresses, settings). Where the browser can't restrict it,
// the website script still never reads it.
//
// Chrome documents setAccessLevel on every storage area, but the browser may still refuse it for
// storage.local (Chromium first shipped it for storage.session only). A refusal is logged, never
// swallowed, so the worker's console says whether storage.local is closed to content scripts here
// (audit 2026-11-07). The sealed vault itself is no longer here: it lives in KaPay's own IndexedDB,
// which a web page's process is never given (vault-store.js, audit 2026-11-13).
function lockStorageToExtension() {
  const failed = (error) => console.warn("[KaPay] storage.local could not be limited to K's own pages:", error?.message || error);
  if (typeof ext.storage.local.setAccessLevel !== "function") { failed(new Error("setAccessLevel is not available in this browser")); return; }
  try {
    const result = ext.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    result?.catch?.(failed);
  } catch (error) { failed(error); }
}
lockStorageToExtension();
ext.runtime.onInstalled?.addListener(lockStorageToExtension);

// --- Telling sites what changed (audits EXT-006, EXT-007) -----------------------------------
// A site hears accountsChanged / disconnect when its connection changes, and networkChanged when
// the wallet switches to a network it is connected on - sent only to tabs of that site's origin.
// Which events go to whom is site-rules.js.

// Which tabs show which site: each page's script says hello (and every request carries its tab);
// the origin comes from the browser, never the page. Kept in storage.session (extension-only).
const SITE_TABS_KEY = "kachat.siteTabs";

// Every change to the registry goes through one chain, so tabs saying hello together (a browser
// restore, several dApp tabs opened at once) never overwrite each other (audit EXT-009).
let siteTabsChain = Promise.resolve();
function updateSiteTabs(change) {
  siteTabsChain = siteTabsChain.then(async () => {
    const map = (await ext.storage.session.get(SITE_TABS_KEY))[SITE_TABS_KEY] || {};
    if (change(map) === false) return;
    await ext.storage.session.set({ [SITE_TABS_KEY]: map });
  }).catch(() => {});
  return siteTabsChain;
}

async function rememberSiteTab(sender) {
  const origin = siteOrigin(sender);
  const tabId = sender?.tab?.id;
  if (!origin || tabId == null) return;
  await updateSiteTabs((map) => {
    if (map[tabId] === origin) return false;
    map[tabId] = origin;
    return true;
  });
}

ext.tabs?.onRemoved?.addListener((tabId) => {
  ext.storage.session.get(CARD_SESSIONS_KEY).then((got) => {
    const all = got?.[CARD_SESSIONS_KEY];
    if (all && tabId in all) { delete all[tabId]; return ext.storage.session.set({ [CARD_SESSIONS_KEY]: all }); }
    return null;
  }).catch(() => {});
  updateSiteTabs((map) => {
    if (!(tabId in map)) return false;
    delete map[tabId];
    return true;
  });
});

async function tellSite(origin, event, payload) {
  const map = (await ext.storage.session.get(SITE_TABS_KEY))[SITE_TABS_KEY] || {};
  for (const [tabId, tabOrigin] of Object.entries(map)) {
    if (tabOrigin !== origin) continue;
    try {
      await ext.tabs.sendMessage(Number(tabId), { type: "kachat-site-event", origin, event, payload });
    } catch { /* the tab navigated away or closed */ }
  }
}

const CONNECTION_KEYS = { "kachat.connections": "mainnet", "kachat.connections.testnet": "testnet" };

function tellAll(events) {
  for (const [origin, event, payload] of events) tellSite(origin, event, payload);
}

// Events follow the same test as getAccounts (audit 2026-11-07): while KaPay is locked or logged
// out no event carries an address, and locking, unlocking, Log Out and signing in tell the current
// network's sites accountsChanged.
ext.storage.onChanged.addListener(async (changes, area) => {
  if (area === "session") {
    const unlock = changes[UNLOCK_KEY];
    // (a password change rewrites the key: still unlocked, nothing to tell)
    if (!unlock || Boolean(unlock.oldValue) === Boolean(unlock.newValue)) return;
    if (await isLoggedOut()) return;
    tellAll(openStateEvents(await connections(), Boolean(unlock.newValue)));
    return;
  }
  if (area !== "local") return;
  const testnet = await onTestnet();
  const open = await openForSites();
  for (const [key, network] of Object.entries(CONNECTION_KEYS)) {
    // Only the network the wallet is on: the other one's sites aren't answered now.
    if (!changes[key] || (network === "testnet") !== testnet) continue;
    tellAll(connectionChangeEvents(changes[key].oldValue || {}, changes[key].newValue || {}, open));
  }
  const loggedOutChange = changes[LOGGED_OUT_KEY];
  if (loggedOutChange && Boolean(loggedOutChange.oldValue) !== Boolean(loggedOutChange.newValue) && (await isUnlocked())) {
    tellAll(openStateEvents(await connections(), !loggedOutChange.newValue));
  }
  const networkChange = changes[NETWORK_MIRROR_KEY];
  if (networkChange && networkChange.oldValue !== networkChange.newValue) {
    const nowTestnet = networkChange.newValue === "testnet";
    const all = await ext.storage.local.get(Object.keys(CONNECTION_KEYS));
    tellAll(networkSwitchEvents({ nowTestnet, mainnet: all["kachat.connections"], testnet: all["kachat.connections.testnet"], open }));
  }
});

// A browser restart already empties storage.session; this also clears a leftover alarm.
ext.runtime.onStartup?.addListener(() => { lockNow(); });
