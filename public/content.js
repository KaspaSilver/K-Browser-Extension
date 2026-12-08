// KaPay's bridge between a web page and the extension (the content script's isolated
// world). It passes window.kachat calls (and window.kusdt's on Trestly's site) to the background,
// which knows - from the browser, not from the page - which site is asking, and it tells the page
// when its connection changes.
(() => {
  const CHANNEL = "kachat-wallet";
  // `chrome` first: recent Chromium's separate `browser` namespace drops sendResponse answers.
  const api = globalThis.chrome?.runtime ? globalThis.chrome : globalThis.browser;
  const origin = window.location.origin;

  const toPage = (message) => window.postMessage({ channel: CHANNEL, direction: "to-page", ...message }, origin);

  window.addEventListener("message", (event) => {
    const data = event.data;
    // Only the page itself - never a frame posting into it.
    if (event.source !== window || !data || data.channel !== CHANNEL || data.direction !== "to-content") return;
    if (typeof data.id !== "string" || typeof data.method !== "string") return;
    let reply;
    try {
      if (data.eth === true) {
        // K's Ethereum address on Trestly's buy page: { method, params }, plain JSON
        let params = null;
        try { params = JSON.parse(JSON.stringify(data.params ?? null)); } catch { params = null; }
        reply = api.runtime.sendMessage({ type: "trestly-eth-request", method: data.method.slice(0, 64), params });
      } else if (data.kusdt === true) {
        // window.kusdt on Trestly's site: { method, params } with params plain JSON (the worker
        // checks the origin and the size again)
        let params = null;
        try { params = JSON.parse(JSON.stringify(data.params ?? null)); } catch { params = null; }
        reply = api.runtime.sendMessage({ type: "trestly-request", method: data.method.slice(0, 64), params });
      } else {
        const params = Array.isArray(data.params) ? data.params.slice(0, 4) : [];
        reply = api.runtime.sendMessage({ type: "dapp-request", method: data.method, params });
      }
    } catch {
      toPage({ id: data.id, error: { code: 4900, message: "K was updated - reload this page." } });
      return;
    }
    Promise.resolve(reply)
      .then((response) => toPage({ id: data.id, ...(response || { error: { code: 4900, message: "K did not answer." } }) }))
      .catch(() => toPage({ id: data.id, error: { code: 4900, message: "K is unavailable. Reload this page." } }));
  });

  // Connecting, disconnecting, switching account or network: the background worker tells this
  // tab (it only messages tabs of the origin concerned). This script never reads the wallet's
  // storage - it can't: storage is limited to the extension's own pages (audit EXT-006).
  const EVENTS = new Set(["accountsChanged", "disconnect", "networkChanged"]);
  // Introduces this tab to the background, which keeps which tabs show which site.
  const hello = () => { try { Promise.resolve(api.runtime.sendMessage({ type: "site-hello" })).catch(() => {}); } catch { /* reloaded */ } };
  hello();
  // a tab restored from the back/forward cache, or shown again, says hello again so the wallet
  // still knows it (audit EXT-009)
  addEventListener("pageshow", (event) => { if (event.persisted) hello(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") hello(); });
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // The card order's amount, for the permit check (K iOS CardBuyTracker.knownOrderDollars): read
    // from Trestly's own site, as its buy page reads it - same-origin, here on trestly.io only.
    if (sender?.id === api.runtime.id && message?.type === "trestly-order" && origin === "https://trestly.io"
      && typeof message.session === "string" && /^[A-Za-z0-9_-]{6,200}$/.test(message.session)) {
      fetch(`/buy-api/order?session=${encodeURIComponent(message.session)}`, { credentials: "omit", cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .then((json) => sendResponse({
          dollars: json?.purchase?.amount ?? null,
          kaspaAddress: typeof json?.order?.kaspaAddress === "string" ? json.order.kaspaAddress : null,
        }), () => sendResponse(null));
      return true;
    }
    if (sender?.id !== api.runtime.id || message?.type !== "kachat-site-event") return false;
    if (message.origin !== origin || !EVENTS.has(message.event)) return false;
    toPage({ event: message.event, payload: message.payload ?? null });
    return false;
  });
})();
