// KaPay's website provider: window.kachat, injected into the page's own JavaScript world.
//
// Websites talk to the wallet only through these calls; each one travels page -> content
// script -> extension background, and anything that reveals an address, moves Kaspa or signs
// opens a KaChat approval window first. Method names follow KasWare's where they overlap, so a
// Kaspa site can support both with little code.
//
//   await kachat.requestAccounts()            -> ["kaspa:..."]   (asks the user to connect)
//   await kachat.getAccounts()                -> [] until connected, unlocked and signed in
//   await kachat.getNetwork()                 -> "mainnet" | "testnet-10" (null until connected)
//   await kachat.getPublicKey()               -> "02..."
//   await kachat.getBalance()                 -> { confirmed, unconfirmed, total }  (sompi)
//   await kachat.sendKaspa(to, sompi, { priorityFee })  -> txid   (asks the user)
//     priorityFee: extra sompi on top of the network fee, at most 100000000 (1 KAS). An error with
//     code 4002 means the payment may have been sent (error.txid, when known): check before retrying.
//   await kachat.signMessage(text)            -> signature hex    (asks the user)
//   await kachat.disconnect()
//   kachat.on("accountsChanged" | "disconnect" | "networkChanged", handler) / kachat.removeListener(...)
//     networkChanged gets "mainnet" | "testnet-10" when the wallet switches networks.
(() => {
  if (window.kachat) return;
  const CHANNEL = "kachat-wallet";
  const pending = new Map();
  const listeners = { accountsChanged: new Set(), disconnect: new Set(), networkChanged: new Set() };
  let nextId = 1;

  class KaChatWalletError extends Error {
    constructor(message, code, txid) {
      super(message);
      this.name = "KaChatWalletError";
      this.code = code;
      // 4002 "may have been sent": the transaction to look up, when KaPay has one (audit 2026-11-07)
      if (typeof txid === "string" && /^[0-9a-f]{64}$/.test(txid)) this.txid = txid;
    }
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window || !data || data.channel !== CHANNEL || data.direction !== "to-page") return;
    if (data.event) {
      for (const handler of listeners[data.event] || []) {
        try { handler(data.payload); } catch (error) { console.error(error); }
      }
      return;
    }
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.error) entry.reject(new KaChatWalletError(data.error.message || "Request failed.", data.error.code, data.error.txid));
    else entry.resolve(data.result);
  });

  const call = (method, params = []) => new Promise((resolve, reject) => {
    const id = `${Date.now()}-${nextId++}`;
    pending.set(id, { resolve, reject });
    window.postMessage({ channel: CHANNEL, direction: "to-content", id, method, params }, window.location.origin);
  });

  const provider = Object.freeze({
    isKaChat: true,
    version: "1",
    requestAccounts: () => call("requestAccounts"),
    getAccounts: () => call("getAccounts"),
    getNetwork: () => call("getNetwork"),
    getPublicKey: () => call("getPublicKey"),
    getBalance: () => call("getBalance"),
    sendKaspa: (toAddress, sompi, options = {}) => call("sendKaspa", [String(toAddress), String(sompi), { priorityFee: options?.priorityFee != null ? String(options.priorityFee) : "0" }]),
    signMessage: (message) => call("signMessage", [String(message)]),
    disconnect: () => call("disconnect"),
    on(event, handler) { if (listeners[event] && typeof handler === "function") listeners[event].add(handler); return provider; },
    removeListener(event, handler) { listeners[event]?.delete(handler); return provider; },
  });

  Object.defineProperty(window, "kachat", { value: provider, writable: false, configurable: false, enumerable: true });
  window.dispatchEvent(new Event("kachat#initialized"));

  // --- K as the kUSDT wallet on Trestly's own site (K iOS TrestlyProvider, kusdt-open SPEC §14) ---
  // trestly.io finds Kaspa wallets by window.kusdt, kusdt#initialized and kusdt:announceProvider
  // (answered again on each kusdt:requestProvider), never by window.kachat. Only Trestly's origins
  // get it (src/trestly-site.js TRESTLY_SITE_ORIGINS); the extension checks the origin again from
  // the browser's own record of the sender. Requests are { method, params } with params plain JSON
  // of at most 4096 characters; what K answers is in `methods`.
  const TRESTLY_ORIGINS = ["https://trestly.io", "https://testnet.trestly.io"];
  if (!TRESTLY_ORIGINS.includes(window.location.origin) || window.kusdt) return;
  const METHODS = Object.freeze([
    "kaspa_requestAccounts", "kaspa_getNetwork", "kaspa_switchNetwork", "kusdt_getBalances",
    "kusdt_swap", "kusdt_addLiquidity", "kusdt_removeLiquidity",
  ]);
  const INFO = Object.freeze({
    // what Trestly's site shows on Connect; rdns is an id, as K iOS gives it
    name: "K",
    rdns: "com.kachat.wallet",
    icon: "data:image/png;base64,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",
    methods: METHODS,
  });
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const kusdtProvider = Object.freeze({
    isKaChat: true,
    info: INFO,
    methods: METHODS,
    request(args) {
      if (!args || typeof args !== "object" || typeof args.method !== "string" || args.method.length > 64) {
        return Promise.reject(fail(-32602, "Expected { method, params }."));
      }
      let text;
      try { text = JSON.stringify(args.params === undefined ? null : args.params); } catch { return Promise.reject(fail(-32602, "Params must be JSON.")); }
      if (text !== undefined && text.length > 4096) return Promise.reject(fail(-32602, "Params are too long."));
      return new Promise((resolve, reject) => {
        const id = `${Date.now()}-${nextId++}`;
        pending.set(id, { resolve, reject: (error) => reject(fail(error?.code ?? -32603, error?.message || "Request failed.")) });
        window.postMessage({ channel: CHANNEL, direction: "to-content", id, kusdt: true, method: args.method, params: text === undefined ? null : JSON.parse(text) }, window.location.origin);
      });
    },
    on(event, handler) { if (listeners[event] && typeof handler === "function") listeners[event].add(handler); return kusdtProvider; },
    removeListener(event, handler) { listeners[event]?.delete(handler); return kusdtProvider; },
    off(event, handler) { listeners[event]?.delete(handler); return kusdtProvider; },
  });
  Object.defineProperty(window, "kusdt", { value: kusdtProvider, writable: false, configurable: false, enumerable: true });
  const announce = () => {
    try { window.dispatchEvent(new CustomEvent("kusdt:announceProvider", { detail: Object.freeze({ provider: kusdtProvider, info: INFO }) })); } catch { /* nothing to tell */ }
  };
  window.addEventListener("kusdt:requestProvider", announce);
  announce();
  try { window.dispatchEvent(new Event("kusdt#initialized")); } catch { /* nothing to tell */ }

  // --- K's Ethereum address for Trestly's card buy (K iOS bc0e6ba9 CardBuyEthereumProvider) ---
  // On trestly.io only (Trestly sells by card on mainnet): announced the standard way (EIP-6963) as
  // "K", never as window.ethereum, so a MetaMask in this browser stays as it is. It answers the
  // account, the chain (Ethereum mainnet) and eth_signTypedData_v4 for one thing only - the bridge's
  // USDC permit from K's own address - which K shows before anything is signed. Everything else is
  // refused (K sends no Ethereum transaction). Params: plain JSON of at most 16384 characters.
  if (window.location.origin !== "https://trestly.io") return;
  const ethInfo = Object.freeze({
    uuid: (globalThis.crypto?.randomUUID?.() || `${Date.now()}-k`),
    name: "K",
    icon: INFO.icon,
    rdns: "com.kachat.wallet",
  });
  const ethListeners = Object.create(null);
  const ethSend = (method, params) => new Promise((resolve, reject) => {
    const id = `${Date.now()}-${nextId++}`;
    pending.set(id, { resolve, reject: (error) => reject(fail(error?.code ?? -32603, error?.message || "Request failed.")) });
    window.postMessage({ channel: CHANNEL, direction: "to-content", id, eth: true, method, params }, window.location.origin);
  });
  const ethProvider = Object.freeze({
    isKaChat: true,
    request(args) {
      if (!args || typeof args !== "object" || typeof args.method !== "string" || args.method.length > 64) {
        return Promise.reject(fail(-32602, "Expected { method, params }."));
      }
      let text;
      try { text = JSON.stringify(args.params === undefined ? null : args.params); } catch { return Promise.reject(fail(-32602, "Params must be JSON.")); }
      if (text !== undefined && text.length > 16384) return Promise.reject(fail(-32602, "Params are too long."));
      return ethSend(args.method, text === undefined ? null : JSON.parse(text));
    },
    on(event, handler) { if (typeof handler === "function") (ethListeners[event] ||= new Set()).add(handler); return ethProvider; },
    removeListener(event, handler) { ethListeners[event]?.delete(handler); return ethProvider; },
    off(event, handler) { ethListeners[event]?.delete(handler); return ethProvider; },
  });
  const ethDetail = Object.freeze({ info: ethInfo, provider: ethProvider });
  const ethAnnounce = () => {
    try { window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: ethDetail })); } catch { /* nothing to tell */ }
  };
  window.addEventListener("eip6963:requestProvider", ethAnnounce);
  ethAnnounce();

  // The card order's session, so K can check the permit against what the order costs (K iOS
  // CardBuyTracker.knownOrderDollars): the one the page saves when the order is made, the one it
  // marks paid, and the one it puts in its address once the payment went through.
  const report = (session, paid) => {
    if (typeof session === "string" && /^[A-Za-z0-9_-]{6,200}$/.test(session)) {
      ethSend("k_session", { session, paid: Boolean(paid) }).catch(() => {});
    }
  };
  const fromUrl = (url) => { try { report(new URL(url, window.location.href).searchParams.get("session"), true); } catch { /* not a URL */ } };
  try {
    fromUrl(window.location.href);
    for (const name of ["pushState", "replaceState"]) {
      const original = history[name];
      history[name] = function (state, title, url) {
        const result = original.apply(this, arguments);
        if (url != null) fromUrl(String(url));
        return result;
      };
    }
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      const result = setItem.apply(this, arguments);
      if (key === "kusdt.web.buy.last") {
        try { report(JSON.parse(value).session, false); } catch { /* not the page's record */ }
      } else if (typeof key === "string" && key.startsWith("kusdt.web.buy.paid:")) {
        report(key.slice("kusdt.web.buy.paid:".length), true);
      }
      return result;
    };
  } catch { /* the permit is still checked, only without the order's amount */ }
})();
