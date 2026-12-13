// K as the kUSDT wallet on Trestly's own site (K iOS TrestlyProvider.swift, kusdt-open SPEC §14):
// trestly.io finds Kaspa wallets by `window.kusdt`, `kusdt#initialized` and `kusdt:announceProvider`
// (public/inpage.js), never by `window.kachat`. The extension already lives in the browser, so
// Trestly's site connects to it there (owner, 2026-11-30) instead of K opening the site in a view of
// its own as K iOS does.
//
// What K answers, as K iOS: `kaspa_requestAccounts` (K's usual Connect window: the account's
// Chatting Address), `kaspa_getAccounts`, `kaspa_getNetwork`, `kaspa_switchNetwork` (only to the
// network K is on; K switches networks in its own Settings), `kusdt_getBalances` (the address's
// plain KAS and its node-checked kUSDT), `kusdt_capabilities`, and the trades `kusdt_swap`,
// `kusdt_addLiquidity`, `kusdt_removeLiquidity`: Trestly's own pinned code checks and quotes, K's
// approval window shows it, and only on Approve is that one address's key used. Everything else -
// `kusdt_send`, `kusdt_redeem`, `kusdt_buyPermitContext`, the pair pools - is 4200, and the site
// says "K does not support ...".
//
// No imports: background.js (the worker) reads this too.

/** Trestly's site on each network (shared/engine/kusdt.js kusdtDeployment siteUrl; the test checks
 *  they match). Only these origins get `window.kusdt`, and only their requests are answered. */
export const TRESTLY_SITE_ORIGINS = Object.freeze({
  mainnet: "https://trestly.io",
  "testnet-10": "https://testnet.trestly.io",
});

export function isTrestlySiteOrigin(origin) {
  return Object.values(TRESTLY_SITE_ORIGINS).includes(String(origin || ""));
}

/** Whether `origin` is Trestly's site for the network K is on: the other network's site may ask
 *  which network K is on (and to switch), never for accounts, balances or trades - on mainnet a
 *  testnet page traded real KAS (audit 2026-12-13 W4). */
export function isTrestlySiteForNetwork(origin, testnet) {
  return String(origin || "") === TRESTLY_SITE_ORIGINS[testnet ? "testnet-10" : "mainnet"];
}
/** What the other network's Trestly site is still answered. */
export const TRESTLY_ANY_NETWORK_METHODS = Object.freeze(["kaspa_getNetwork", "kaspa_switchNetwork", "kusdt_capabilities"]);

/** What K answers, as `methods` and `kusdt_capabilities` say (K iOS TrestlyProvider.methods). */
export const TRESTLY_SITE_METHODS = Object.freeze([
  "kaspa_requestAccounts", "kaspa_getNetwork", "kaspa_switchNetwork", "kusdt_getBalances",
  "kusdt_swap", "kusdt_addLiquidity", "kusdt_removeLiquidity",
]);

/** The trades: each one opens K's approval window. */
export const TRESTLY_TRADE_METHODS = Object.freeze(["kusdt_swap", "kusdt_addLiquidity", "kusdt_removeLiquidity"]);

/** SPEC §14 error codes. */
export const TRESTLY_CODE = Object.freeze({ rejected: 4001, unauthorized: 4100, unsupported: 4200, busy: -32002, invalid: -32602, failed: -32603 });

/** Requests' params as Trestly's page may send them: plain JSON, at most 4096 characters (K iOS). */
export const TRESTLY_MAX_PARAMS = 4096;

export const TRESTLY_TEXT = Object.freeze({
  connectFirst: "Connect K to this site first.",
  networkOnlyInSettings: "K changes networks only in its own Settings.",
  otherNetwork: "K is on the other network. Switch networks in K's Settings to use this site.",
  expectedNetwork: "Expected { network }.",
  expectedParams: "Expected { method, params }.",
  paramsTooLong: `Params must be JSON of at most ${TRESTLY_MAX_PARAMS} characters.`,
  notThisSite: "This page can't use K.",
  unsupported: (method) => `K doesn't support ${String(method).slice(0, 64)} here.`,
  balancesFailed: "K couldn't read this address's balances just now.",
});

/** The network K is on, as the provider names it. */
export const trestlyNetworkName = (testnet) => (testnet ? "testnet-10" : "mainnet");

/** Params as the worker passes them on: plain JSON (a copy), or an error answer. */
export function trestlyParams(params) {
  if (params === undefined || params === null) return { params: null };
  let text;
  try { text = JSON.stringify(params); } catch { return { error: { code: TRESTLY_CODE.invalid, message: TRESTLY_TEXT.paramsTooLong } }; }
  if (text === undefined || text.length > TRESTLY_MAX_PARAMS) return { error: { code: TRESTLY_CODE.invalid, message: TRESTLY_TEXT.paramsTooLong } };
  return { params: JSON.parse(text) };
}

/** `kaspa_switchNetwork`'s answer: the network K is on when that's the one asked for; 4200
 *  otherwise (K switches only in its own Settings). */
export function switchNetworkAnswer(params, testnet) {
  const network = params && typeof params === "object" ? params.network : null;
  if (!["mainnet", "testnet-10", "simnet"].includes(network)) return { error: { code: TRESTLY_CODE.invalid, message: TRESTLY_TEXT.expectedNetwork } };
  if (network !== trestlyNetworkName(testnet)) return { error: { code: TRESTLY_CODE.unsupported, message: TRESTLY_TEXT.networkOnlyInSettings } };
  return { result: network };
}

/** An error the approval window hands back for the site (a trade's own code and words), kept to a
 *  number and a short plain text. Null when it isn't one. */
export function siteErrorAnswer(raw) {
  if (!raw || typeof raw !== "object") return null;
  const code = Number.isInteger(raw.code) ? raw.code : TRESTLY_CODE.failed;
  const message = String(raw.message ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 400) || "K couldn't finish this.";
  return { error: { code, message } };
}
