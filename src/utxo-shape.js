// A node UTXO entry as plain data, shared by the wallet (wallet.js namesNodeMethods) and the
// offscreen page that reads Trestly balances (offscreen.js): no imports, so either can load it.

/** A node UTXO entry as the plain object engine/kachat-names reads, with its covenant id (hex or
 *  null) - KaChat-Desktop's KaspaEngine plainUtxo. */
export function plainUtxo(e) {
  const inner = e?.entry ?? e?.utxoEntry ?? null;
  const pick = (k) => e?.[k] ?? inner?.[k];
  const outpoint = pick("outpoint") || {};
  const spk = pick("scriptPublicKey");
  let script = "";
  let scriptVersion = 0;
  if (spk && typeof spk === "object") {
    script = String(spk.script ?? spk.scriptPublicKey ?? "");
    scriptVersion = Number(spk.version ?? 0);
  } else if (typeof spk === "string") {
    // the SDK's string form is the 2-byte version (4 hex digits) followed by the script
    scriptVersion = parseInt(spk.slice(0, 4), 16) || 0;
    script = spk.slice(4);
  }
  const cov = inner?.covenantId ?? e?.covenantId ?? null;
  const covenantId = cov == null ? null : String(typeof cov === "string" ? cov : cov.toString()).toLowerCase();
  return {
    outpoint: { transactionId: String(outpoint.transactionId ?? "").toLowerCase(), index: Number(outpoint.index ?? 0) },
    amount: BigInt(pick("amount") ?? 0),
    scriptPublicKey: script.toLowerCase(),
    scriptVersion,
    blockDaaScore: BigInt(pick("blockDaaScore") ?? 0),
    isCoinbase: Boolean(pick("isCoinbase")),
    covenantId: covenantId || null,
  };
}
