// A pretend Kaspa node: coins, a mempool that mines when told to, and replacement by fee. The wallet's real code
// (src/wallet.js, the engine, the Kaspa SDK's builds and signatures) runs against it - in node tests, and in a
// preview of the popup. Nothing reaches a network.
//
//   const node = createFakeNode(kaspa, { networkId }); node.fund(address, sompi); ...send...; node.mine();

export function createFakeNode(kaspa, { networkId = "mainnet", autoMine = false } = {}) {
  // the SDK's own submit only takes a live RpcClient: the pretend node gets the signed transaction instead
  kaspa.PendingTransaction.prototype.submit = async function submit(rpc) { return (await rpc.submitTransaction({ transaction: this.transaction, allowOrphan: false })).transactionId; };
  const coins = new Map(); // "txid:index" -> entry
  const pool = new Map(); // txid -> { spends, outputs, fee, mass }
  let funded = 0;
  let daa = 1_000n;
  const keyOf = (o) => `${String(o.transactionId).toLowerCase()}:${Number(o.index)}`;
  const addressOf = (spk) => String(kaspa.addressFromScriptPublicKey(spk, networkId));
  const read = (tx) => {
    const spends = [...tx.inputs].map((input) => keyOf(input.previousOutpoint));
    const outputs = [...tx.outputs].map((output) => ({ sompi: BigInt(output.value), spk: output.scriptPublicKey, address: addressOf(output.scriptPublicKey) }));
    const paid = spends.reduce((sum, key) => sum + (coins.get(key)?.amount ?? 0n), 0n);
    return { id: String(tx.id).toLowerCase(), spends, outputs, fee: paid - outputs.reduce((sum, o) => sum + o.sompi, 0n), signed: [...tx.inputs].every((input) => String(input.signatureScript || "").length > 0) };
  };
  const check = (seen, replacing) => {
    if (!seen.signed) throw new Error("Rejected transaction: signature script is empty");
    if (seen.spends.some((key) => !coins.has(key))) throw new Error(`Rejected transaction ${seen.id}: an input is an orphan`);
    if (seen.fee <= 0n) throw new Error(`Rejected transaction ${seen.id}: fee is under the minimum`);
    const rivals = [...pool.entries()].filter(([, other]) => other.spends.some((key) => seen.spends.includes(key)));
    if (rivals.length && !replacing) throw new Error(`RPC Server (remote error) -> Rejected transaction ${seen.id}: output ${seen.spends[0]} already spent by transaction ${rivals[0][0]} in the mempool`);
    if (replacing && !rivals.length) throw new Error("Rejected transaction: replacement found no double spend in the mempool");
    if (replacing && rivals.some(([, other]) => other.fee >= seen.fee)) throw new Error("Rejected transaction: replacement fee rate is too low");
    return rivals;
  };
  const node = {
    url: "fake://node", log: [], autoMine, isConnected: true,
    fund(address, sompi, { count = 1 } = {}) {
      for (let i = 0; i < count; i += 1) {
        funded += 1;
        const outpoint = { transactionId: funded.toString(16).padStart(64, "f"), index: 0 };
        coins.set(keyOf(outpoint), { address, outpoint, amount: BigInt(sompi), scriptPublicKey: kaspa.payToAddressScript(address), blockDaaScore: daa, isCoinbase: false });
      }
    },
    /** The mempool into a block. */
    mine() {
      daa += 1n;
      for (const [id, tx] of [...pool]) {
        pool.delete(id);
        for (const key of tx.spends) coins.delete(key);
        tx.outputs.forEach((o, index) => coins.set(`${id}:${index}`, { address: o.address, outpoint: { transactionId: id, index }, amount: o.sompi, scriptPublicKey: o.spk, blockDaaScore: daa, isCoinbase: false }));
      }
    },
    /** The mempool forgets everything, as a node drops what waited a day. */
    drop() { pool.clear(); },
    balance: (address) => [...coins.values()].filter((c) => c.address === address).reduce((sum, c) => sum + c.amount, 0n),
    pool,
    // --- what the wallet asks a node
    async getServerInfo() { return { isSynced: true, networkId, virtualDaaScore: daa }; },
    async getBlockDagInfo() { return { network: networkId, virtualDaaScore: daa, pastMedianTime: BigInt(Date.now()) }; },
    async getUtxosByAddresses(list) {
      const wanted = new Set((Array.isArray(list) ? list : list.addresses).map(String));
      return { entries: [...coins.values()].filter((c) => wanted.has(c.address)).map((c) => ({ ...c })) };
    },
    async getBalanceByAddress({ address }) { return { balance: node.balance(String(address)) }; },
    async getBalancesByAddresses(list) { return { entries: (Array.isArray(list) ? list : list.addresses).map((address) => ({ address: String(address), balance: node.balance(String(address)) })) }; },
    async getFeeEstimate() { return { estimate: { priorityBucket: { feerate: 300, estimatedSeconds: 1 }, normalBuckets: [{ feerate: 200, estimatedSeconds: 10 }], lowBuckets: [{ feerate: 1, estimatedSeconds: 600 }] } }; },
    async getMempoolEntry({ transactionId }) {
      const tx = pool.get(String(transactionId).toLowerCase());
      if (!tx) throw new Error(`RPC Server (remote error) -> Transaction ${transactionId} not found`);
      return { mempoolEntry: { isOrphan: false, fee: tx.fee } };
    },
    async submitTransaction({ transaction }) {
      const seen = read(transaction);
      check(seen, false);
      pool.set(seen.id, seen);
      node.log.push({ kind: "submit", ...seen });
      if (node.autoMine) node.mine();
      return { transactionId: seen.id };
    },
    async submitTransactionReplacement({ transaction }) {
      const seen = read(transaction);
      for (const [id] of check(seen, true)) pool.delete(id);
      pool.set(seen.id, seen);
      node.log.push({ kind: "replace", ...seen });
      return { transactionId: seen.id };
    },
    async disconnect() {},
  };
  return node;
}
