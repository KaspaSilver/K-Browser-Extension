// The Ethereum pieces for Trestly's card buy (K iOS bc0e6ba9 EthereumAccount.swift,
// EthereumCrypto.swift and CardBuy.swift's PermitRequest; owner 2026-11-30: port it).
//
// Trestly's buy page sells USDC on Ethereum by card into the buyer's own Ethereum address, which
// then signs ONE EIP-2612 permit so Trestly's bridge can deposit it to Kaspa as kUSDT (no ETH
// needed: Trestly's gas wallet sends the bridge transaction). K is that wallet. Its address comes
// from the account's own words at the standard path m/44'/60'/0'/0/0 (with the account's
// passphrase, if it has one) - the address MetaMask or any Ethereum wallet shows for the same
// words - so USDC that ever stays there (a refund) can be reached with the words alone. K never
// shows it as a wallet of its own, sends no Ethereum transaction and signs nothing but that
// permit: USDC on Ethereum mainnet, from this address, ending within a day (parsePermit).
//
// Pure: no storage, no key kept. The key is derived only to sign and its bytes are zeroed after.
// Tested by tools/test-ethereum-card-buy.mjs (the standard BIP-39/BIP-44 test vector, EIP-55,
// EIP-712's own example, a recovered signature).

import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";

/** Ethereum mainnet: Trestly sells by card on mainnet only. */
export const ETH_CHAIN_ID = 1;
/** USDC's contract on Ethereum mainnet: the only token K signs a permit for. */
export const USDC_CONTRACT = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48";
/** A permit for more than this (1,000,000 USDC) is refused outright (K iOS). */
export const MAX_PERMIT_UNITS = 1_000_000_000_000n;
/** The typed data a page may send, as K iOS: at most this many characters. */
export const MAX_TYPED_DATA = 16384;

export class EthereumError extends Error {}

const encoder = new TextEncoder();
const N = secp256k1.Point.Fn.ORDER;

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export function fromHex(text) {
  let hex = String(text ?? "").toLowerCase();
  if (hex.startsWith("0x")) hex = hex.slice(2);
  if (hex.length % 2 || !/^[0-9a-f]*$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const keccak = (bytes) => keccak_256(bytes);

// --- the key: BIP-39 seed, BIP-32 at m/44'/60'/0'/0/0 ------------------------------------------

/** The BIP-39 seed of `words` and `passphrase` (both NFKD, as every wallet does). */
export function mnemonicSeed(words, passphrase = "") {
  const phrase = encoder.encode(String(words || "").trim().split(/\s+/).join(" ").normalize("NFKD"));
  const salt = encoder.encode(`mnemonic${String(passphrase || "")}`.normalize("NFKD"));
  try { return pbkdf2(sha512, phrase, salt, { c: 2048, dkLen: 64 }); } finally { phrase.fill(0); salt.fill(0); }
}

const bigFrom = (bytes) => BigInt(`0x${toHex(bytes) || "0"}`);
const bytes32 = (n) => fromHex(n.toString(16).padStart(64, "0"));

/** BIP-32's private child key derivation, along `path` from the seed's master key. */
export function derivePrivateKey(seed, path = [0x8000002c, 0x8000003c, 0x80000000, 0, 0]) {
  // every intermediate key, chain code and HMAC output is zeroed as soon as it's used (review
  // 2026-11-30: the master one derives the account's Kaspa keys too); BigInts can't be, so the
  // fewest are made
  let I = hmac(sha512, encoder.encode("Bitcoin seed"), seed);
  let key = I.slice(0, 32);
  let chain = I.slice(32);
  I.fill(0);
  try {
    const k0 = bigFrom(key);
    if (k0 === 0n || k0 >= N) throw new EthereumError("This account's words give no usable key.");
    for (const index of path) {
      const indexBytes = new Uint8Array([index >>> 24, (index >>> 16) & 255, (index >>> 8) & 255, index & 255]);
      const data = index >= 0x80000000
        ? concat(new Uint8Array([0]), key, indexBytes)
        : concat(secp256k1.getPublicKey(key, true), indexBytes);
      I = hmac(sha512, chain, data);
      data.fill(0);
      chain.fill(0);
      const left = I.slice(0, 32);
      chain = I.slice(32);
      I.fill(0);
      const tweak = bigFrom(left);
      left.fill(0);
      const child = (tweak + bigFrom(key)) % N;
      if (tweak >= N || child === 0n) throw new EthereumError("This account's words give no usable key.");
      key.fill(0);
      key = bytes32(child);
    }
    return key;
  } catch (error) {
    key.fill(0);
    throw error;
  } finally {
    chain.fill(0);
  }
}

/** The Ethereum key of an account's words (m/44'/60'/0'/0/0). The caller zeroes it after use. */
export function ethereumPrivateKey(words, passphrase = "") {
  const seed = mnemonicSeed(words, passphrase);
  try { return derivePrivateKey(seed); } finally { seed.fill(0); }
}

/** EIP-55 mixed-case form of a 20-byte address. */
export function checksumAddress(addressBytes) {
  const lower = toHex(addressBytes);
  const hash = toHex(keccak(encoder.encode(lower)));
  let out = "0x";
  for (let i = 0; i < lower.length; i += 1) {
    const c = lower[i];
    out += /[a-f]/.test(c) && parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c;
  }
  return out;
}

/** "0x" and 40 hex digits. */
export function isEthAddress(text) {
  return typeof text === "string" && text.length === 42 && /^0x[0-9a-fA-F]{40}$/.test(text);
}

/** The address of a key: the last 20 bytes of keccak256 of its uncompressed public key. */
export function addressOfKey(privateKey) {
  const point = secp256k1.getPublicKey(privateKey, false);
  if (point.length !== 65 || point[0] !== 4) throw new EthereumError("Bad public key.");
  return checksumAddress(keccak(point.slice(1)).slice(12));
}

/** Signs a 32-byte digest as Ethereum does: r ‖ s ‖ v (65 bytes, v = 27 + the recovery id), the
 *  low-s form USDC's ecrecover needs. -> "0x…" */
export function signDigest(digest, privateKey) {
  if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new EthereumError("The digest isn't 32 bytes.");
  const sig = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered", lowS: true });
  // noble's recovered form is the recovery id, then r and s
  const recovery = sig[0];
  if (sig.length !== 65 || recovery > 1) throw new EthereumError("The signature came out malformed.");
  return `0x${toHex(concat(sig.slice(1, 65), new Uint8Array([27 + recovery])))}`;
}

// --- EIP-712 typed data (eth_signTypedData_v4) --------------------------------------------------

/** A non-negative whole number: a JSON number (safe), a decimal string or a 0x hex string. */
function uintValue(value) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) throw new EthereumError("A number field isn't a whole number K can sign.");
    return BigInt(value);
  }
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new EthereumError("A number field is empty.");
  let n;
  if (/^0x[0-9a-f]+$/i.test(text)) n = BigInt(text);
  else if (/^[0-9]+$/.test(text)) n = BigInt(text);
  else throw new EthereumError("A number field isn't a number.");
  if (n >= 1n << 256n) throw new EthereumError("A number field is too large.");
  return n;
}
/** A small whole number (USDC amounts, deadlines, chain ids), or null. */
export function smallUint(value) {
  try {
    if (typeof value === "boolean" || value == null) return null;
    const n = uintValue(value);
    return n < 10n ** 18n ? n : null;
  } catch { return null; }
}

export function parseTypes(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new EthereumError("The typed data has no types.");
  const types = {};
  for (const [name, fields] of Object.entries(raw)) {
    if (!Array.isArray(fields)) throw new EthereumError(`Type ${name} is malformed.`);
    types[name] = fields.map((f) => {
      if (typeof f?.name !== "string" || typeof f?.type !== "string") throw new EthereumError(`Type ${name} has a malformed field.`);
      return { name: f.name, type: f.type };
    });
  }
  return types;
}

const baseType = (type) => (type.includes("[") ? type.slice(0, type.indexOf("[")) : type);
function collect(type, types, found) {
  const base = baseType(type);
  if (!types[base] || found.has(base)) return;
  found.add(base);
  for (const f of types[base]) collect(f.type, types, found);
}
export function encodeType(type, types) {
  const found = new Set();
  collect(type, types, found);
  found.delete(type);
  return [type, ...[...found].sort()].map((name) => {
    if (!types[name]) throw new EthereumError(`Unknown type ${name}.`);
    return `${name}(${types[name].map((f) => `${f.type} ${f.name}`).join(",")})`;
  }).join("");
}
const typeHash = (type, types) => keccak(encoder.encode(encodeType(type, types)));

function encodeValue(type, value, types) {
  if (type.endsWith("]")) {
    const at = type.lastIndexOf("[");
    const item = type.slice(0, at);
    const size = type.slice(at + 1, -1);
    if (!Array.isArray(value)) throw new EthereumError(`${type} needs a list.`);
    if (size && Number(size) !== value.length) throw new EthereumError(`${type} has the wrong length.`);
    return keccak(concat(...value.map((v) => encodeValue(item, v, types))));
  }
  if (types[type]) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new EthereumError(`${type} needs an object.`);
    return hashStruct(type, value, types);
  }
  if (type === "string") {
    if (typeof value !== "string") throw new EthereumError("A string field isn't text.");
    return keccak(encoder.encode(value));
  }
  if (type === "bytes") {
    const b = typeof value === "string" ? fromHex(value) : null;
    if (!b) throw new EthereumError("A bytes field isn't hex.");
    return keccak(b);
  }
  if (type === "bool") {
    let flag;
    if (typeof value === "boolean") flag = value;
    else if (value === "true" || value === "false") flag = value === "true";
    else throw new EthereumError("A bool field isn't true or false.");
    return bytes32(flag ? 1n : 0n);
  }
  if (type === "address") {
    if (!isEthAddress(value)) throw new EthereumError("An address field isn't an address.");
    return concat(new Uint8Array(12), fromHex(value));
  }
  if (/^u?int\d*$/.test(type)) return bytes32(uintValue(value)); // negative ints: refused
  const fixed = /^bytes(\d+)$/.exec(type);
  if (fixed && Number(fixed[1]) >= 1 && Number(fixed[1]) <= 32) {
    const b = typeof value === "string" ? fromHex(value) : null;
    if (!b || b.length !== Number(fixed[1])) throw new EthereumError(`A ${type} field has the wrong length.`);
    return concat(b, new Uint8Array(32 - b.length));
  }
  throw new EthereumError(`K can't sign the type ${type}.`);
}

function encodeData(type, value, types) {
  const fields = types[type];
  if (!fields) throw new EthereumError(`Unknown type ${type}.`);
  const parts = [typeHash(type, types)];
  for (const f of fields) {
    if (!(f.name in value)) throw new EthereumError(`${type} has no ${f.name}.`);
    parts.push(encodeValue(f.type, value[f.name], types));
  }
  return concat(...parts);
}
export const hashStruct = (type, value, types) => keccak(encodeData(type, value, types));

/** The 32 bytes a wallet signs: keccak256(0x19 0x01 ‖ domainSeparator ‖ hashStruct(message)). */
export function typedDataDigest(typed) {
  const types = parseTypes(typed?.types);
  const primary = typed?.primaryType;
  if (typeof primary !== "string" || !types[primary]) throw new EthereumError("The typed data has no primary type.");
  if (!typed.domain || typeof typed.domain !== "object" || !types.EIP712Domain) throw new EthereumError("The typed data has no domain.");
  if (!typed.message || typeof typed.message !== "object") throw new EthereumError("The typed data has no message.");
  return keccak(concat(new Uint8Array([0x19, 0x01]), hashStruct("EIP712Domain", typed.domain, types), hashStruct(primary, typed.message, types)));
}

// --- the one thing K signs: a USDC permit (K iOS PermitRequest.parse) ---------------------------

export const PERMIT_TEXT = Object.freeze({
  expectedParams: "Expected [address, typedData].",
  notOwn: "K signs only for its own address.",
  notJson: "The typed data isn't JSON.",
  missing: "The typed data is missing.",
  onlyPermit: "K signs only a USDC permit here.",
  notStandard: "This isn't a standard permit.",
  notUsdcDomain: "This permit's domain isn't USDC's.",
  notUsdc: "K signs a permit only for USDC on Ethereum.",
  malformed: "This permit is malformed.",
  withinDay: "K signs only a permit that ends within a day.",
  moreThanOrder: "This permit is for more than the order.",
  otherAddress: "This order's kUSDT doesn't go to the address connected in K.",
});

/**
 * `[address, typedData]` (typed data as JSON text or an object), checked field by field: exactly an
 * EIP-2612 permit for USDC on Ethereum mainnet, owner `owner`, a spender address, a value above 0
 * and at most 1,000,000 USDC, a deadline within the next day. Throws EthereumError with K's words.
 * -> { valueUnits (BigInt, 6 decimals), spender, deadline (ms), digest (Uint8Array) }
 */
export function parsePermit(params, owner, now = Date.now()) {
  if (!Array.isArray(params) || params.length !== 2 || typeof params[0] !== "string") throw new EthereumError(PERMIT_TEXT.expectedParams);
  if (params[0].toLowerCase() !== String(owner || "").toLowerCase()) throw new EthereumError(PERMIT_TEXT.notOwn);
  let typed = params[1];
  if (typeof typed === "string") {
    if (typed.length > MAX_TYPED_DATA) throw new EthereumError(PERMIT_TEXT.notJson);
    try { typed = JSON.parse(typed); } catch { throw new EthereumError(PERMIT_TEXT.notJson); }
  }
  if (!typed || typeof typed !== "object" || Array.isArray(typed)) throw new EthereumError(PERMIT_TEXT.missing);
  if (typed.primaryType !== "Permit") throw new EthereumError(PERMIT_TEXT.onlyPermit);
  const types = parseTypes(typed.types);
  const names = Object.keys(types).sort();
  if (names.length !== 2 || names[0] !== "EIP712Domain" || names[1] !== "Permit") throw new EthereumError(PERMIT_TEXT.onlyPermit);
  const permitFields = types.Permit.map((f) => `${f.type} ${f.name}`).join(",");
  if (permitFields !== "address owner,address spender,uint256 value,uint256 nonce,uint256 deadline") throw new EthereumError(PERMIT_TEXT.notStandard);
  const allowedDomain = new Set(["string name", "string version", "uint256 chainId", "address verifyingContract"]);
  const domainFields = types.EIP712Domain.map((f) => `${f.type} ${f.name}`);
  if (!domainFields.every((f) => allowedDomain.has(f)) || !domainFields.includes("uint256 chainId") || !domainFields.includes("address verifyingContract")) {
    throw new EthereumError(PERMIT_TEXT.notUsdcDomain);
  }
  const domain = typed.domain;
  if (!domain || smallUint(domain.chainId) !== BigInt(ETH_CHAIN_ID) || String(domain.verifyingContract || "").toLowerCase() !== USDC_CONTRACT) {
    throw new EthereumError(PERMIT_TEXT.notUsdc);
  }
  const message = typed.message;
  const value = smallUint(message?.value);
  const deadline = smallUint(message?.deadline);
  // The spender is the deposit address Trestly's factory names for the Kaspa address; K can't check
  // it (the fee caps aren't in the typed data), so it's shown in full before anything is signed.
  if (!message || String(message.owner || "").toLowerCase() !== String(owner).toLowerCase() || !isEthAddress(message.spender)
    || value == null || value <= 0n || value > MAX_PERMIT_UNITS || deadline == null || smallUint(message.nonce) == null) {
    throw new EthereumError(PERMIT_TEXT.malformed);
  }
  const nowSeconds = BigInt(Math.floor(now / 1000));
  if (deadline <= nowSeconds || deadline > nowSeconds + 86_400n) throw new EthereumError(PERMIT_TEXT.withinDay);
  return { valueUnits: value, spender: message.spender, deadline: Number(deadline) * 1000, digest: typedDataDigest(typed) };
}

/** "52.00 USDC" */
export function usdcText(units) {
  const n = BigInt(units);
  return `${n / 1_000_000n}.${String((n % 1_000_000n) / 10_000n).padStart(2, "0")} USDC`;
}

/** Never more than the order paid for (K iOS audit 2026-11-27 L2, C6): its dollars plus 1% and a
 *  dollar, in USDC units; null when the order's amount isn't a usable number. */
export function permitCapUnits(dollars) {
  const d = typeof dollars === "number" ? dollars : Number(dollars);
  if (!Number.isFinite(d) || d <= 0 || d > 1_000_000) return null;
  return BigInt(Math.floor((d * 1.01 + 1) * 1_000_000));
}
