// K Explorer as an explorer choice (K iOS bfb902b7, K-Desktop's ui/explorer.js): the extension has no
// explorer screen, so its links open K Explorer on desktop.kachat.app in K-Desktop's own link form
// (owner 2026-11-30). Since K-Desktop build 386 (ff72a53) the site opens them with no account, so K
// Explorer is the default, as K iOS and K-Desktop; testnet still goes to tn10.kaspa.stream.
// Run: node tools/test-k-explorer-link.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url);
const wallet = readFileSync(new URL("src/wallet.js", root), "utf8");
const settings = readFileSync(new URL("src/settings.js", root), "utf8");

assert.match(wallet, /export const K_EXPLORER_SITE = "https:\/\/desktop\.kachat\.app\/";/);
assert.match(wallet, /k: \{ name: "K Explorer", tx: `\$\{K_EXPLORER_SITE\}#explorer\/tx\/`, address: `\$\{K_EXPLORER_SITE\}#explorer\/address\/` \},/);
// K Explorer first in the picker and the default, as on K iOS and K-Desktop
assert.ok(wallet.indexOf('k: { name: "K Explorer"') < wallet.indexOf('kaspaStream: { name: "kaspa.stream"'));
assert.match(wallet, /export const DEFAULT_EXPLORER = "k";\nlet explorerId = DEFAULT_EXPLORER;/);
assert.match(wallet, /export function useExplorer\(id\) \{ explorerId = EXPLORERS\[id\] \? id : DEFAULT_EXPLORER; \}/);
// testnet keeps tn10.kaspa.stream for every choice
assert.match(wallet, /IS_TESTNET \? `https:\/\/tn10\.kaspa\.stream\/transactions\/\$\{txid\}`/);
assert.match(wallet, /if \(IS_TESTNET\) return `https:\/\/tn10\.kaspa\.stream\/addresses\//);

// The links K-Desktop's internalExplorerRoute accepts: #explorer/(tx|address)/<encoded id>
const site = "https://desktop.kachat.app/";
const txid = "a".repeat(64);
const address = "kaspa:qpamkvhgh0kzx50gwvvp5xs8ktmqutcy3dfs9dc3w7lm9rq0zs76vf959mmrp";
const txLink = `${site}#explorer/tx/${encodeURIComponent(txid)}`;
const addressLink = `${site}#explorer/address/${encodeURIComponent(address)}`;
const route = (url) => {
  const match = /^#explorer\/(tx|address)\/([^/]+)$/.exec(new URL(url).hash);
  return match ? { type: match[1], id: decodeURIComponent(match[2]) } : null;
};
assert.deepEqual(route(txLink), { type: "tx", id: txid });
assert.deepEqual(route(addressLink), { type: "address", id: address });
assert.match(wallet, /explorerId === "k" \? encodeURIComponent\(String\(address \|\| ""\)\) : address/);

assert.match(settings, /K Explorer opens on K's website, desktop\.kachat\.app\./);
console.log("ok - K Explorer is the default; its links open on desktop.kachat.app");
