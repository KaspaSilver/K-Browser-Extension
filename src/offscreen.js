// K's offscreen page: what the background worker can't do itself.
//
// 1. The clipboard, 30 s after a recovery phrase or private key was copied (audit EXT-003). An
//    offscreen page can't take focus, so it clears through a copy command whose copy event puts an
//    empty string on the clipboard.
// 2. Balances for Trestly's site (K iOS TrestlyProvider.balances, kusdt_getBalances): the connected
//    address's plain KAS and its kUSDT, each kUSDT coin believed only once a Kaspa node shows it at
//    its covenant (shared/engine/kusdt-balances.js verifiedCoins). A worker has no WebAssembly
//    node client of its own, so this page keeps one; the worker closes the page once Trestly's site
//    has gone quiet. Only the address the worker names is read, and nothing secret is here: no
//    vault, no key (an offscreen page has no extension storage at all, only runtime messages).
import { loadKaspaModule } from "../shared/engine/wasm-loader.js";
import { createRpc, probeRpc, disconnectRpc } from "../shared/engine/rpc.js";
import { getEndpoint } from "../shared/engine/endpoints.js";
import { checkedUtxoAnswer } from "../shared/engine/amounts.js";
import { verifiedCoins } from "../shared/engine/kusdt-balances.js";
import { NETWORK_ID } from "../shared/engine/network.js";
import { NETWORK, isValidKaspaAddress } from "./net.js";
import { plainUtxo } from "./utxo-shape.js";

const api = globalThis.chrome?.runtime ? globalThis.chrome : globalThis.browser;

function clearClipboard() {
  const onCopy = (event) => {
    event.clipboardData.setData("text/plain", "");
    event.preventDefault();
  };
  document.addEventListener("copy", onCopy);
  try { document.execCommand("copy"); } finally { document.removeEventListener("copy", onCopy); }
}

// --- the node, for Trestly's balance reads ---------------------------------------------------

let kaspaPromise = null;
let rpc = null;
let rpcPromise = null;

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/** The node the wallet used last (the worker reads it from extension storage), straight away. */
async function connectDirect(k, url) {
  const client = new k.RpcClient({ url, encoding: k.Encoding?.Borsh, networkId: NETWORK_ID });
  try {
    await withTimeout(client.connect({ blockAsyncConnect: true, strategy: k.ConnectStrategy?.Fallback ?? 1, timeoutDuration: 5000 }), 6000, "Connecting");
    const info = await withTimeout(client.getServerInfo(), 5000, "Node check");
    if (info?.isSynced === false) throw new Error("not synced");
    return client;
  } catch (error) {
    try { await client.disconnect(); } catch { /* never connected */ }
    throw error;
  }
}

/** A connected node: the one open while it answers; else the user's own node (Settings), the last
 *  one the wallet used, or the public resolver - as the wallet picks it. */
async function node(lastNode) {
  if (rpc && await probeRpc(rpc)) return rpc;
  if (!rpcPromise) {
    rpcPromise = (async () => {
      if (rpc) { await disconnectRpc(rpc); rpc = null; }
      kaspaPromise ||= loadKaspaModule();
      const k = await kaspaPromise;
      if (!getEndpoint("trustedNode") && typeof lastNode === "string" && /^wss?:\/\//.test(lastNode)) {
        try { rpc = await connectDirect(k, lastNode); return rpc; } catch { /* the resolver next */ }
      }
      rpc = await createRpc(k);
      return rpc;
    })().finally(() => { rpcPromise = null; });
  }
  return rpcPromise;
}

async function utxosOf(addresses, lastNode) {
  const client = await node(lastNode);
  const response = checkedUtxoAnswer(await client.getUtxosByAddresses(addresses));
  return (response?.entries || []).map(plainUtxo);
}

/** `{ kas, kusdt }` for `address`, decimal strings of sompi and kUSDT base units. */
async function trestlyBalances(address, lastNode) {
  if (!isValidKaspaAddress(address)) throw new Error("Not an address on this network.");
  // its own coins, less the covenant-bound ones (kUSDT coins sit at the token's script anyway)
  const own = await utxosOf([address], lastNode);
  const kas = own.filter((u) => !u.covenantId).reduce((sum, u) => sum + u.amount, 0n);
  const result = await verifiedCoins({
    getUtxos: (list) => utxosOf(list, lastNode),
    apiBase: getEndpoint("trestlyApi") || null,
    address,
    network: NETWORK,
  });
  return { kas: kas.toString(), kusdt: result.units.toString() };
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id !== api.runtime.id) return false;
  if (message?.type === "offscreen-clear-clipboard") {
    clearClipboard();
    sendResponse({ cleared: true });
    return false;
  }
  if (message?.type === "offscreen-trestly-balances") {
    trestlyBalances(String(message.address || ""), message.lastNode)
      .then((result) => sendResponse({ result }), (error) => sendResponse({ error: String(error?.message || error) }));
    return true;
  }
  return false;
});
