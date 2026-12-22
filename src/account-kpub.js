// Settings > Account > Extended Public Key (K iOS 5.6 f17b8a63 AccountKpubView; K-Desktop 46afccf
// ui/account-kpub.js): this account's kpub, to watch it in another wallet. Behind the password, as the
// 12 or 24 words. The QR and Copy kpub, never the kpub as text. Two pages when the account has both:
// the chatting chain and Manage Addresses' regular addresses (engine deriveAccountKpubs, each checked
// against the account's own address before it shows).

import * as vault from "./vault.js";
import * as wallet from "./wallet.js";
import { app, esc, render, $, toast, navHeader, passwordGate, pageCycleHtml, receiveNoteHtml, ICONS } from "./ui.js";
import { deriveAccountKpubs } from "../shared/engine/wallet.js";
import { NETWORK_ID } from "./net.js";

export const ACCOUNT_KPUB_TEXT = Object.freeze({
  title: "Extended Public Key",
  gate: "Enter your wallet password to view your extended public key.",
  none: "Couldn't make this account's extended public key.",
  copy: "Copy kpub",
  copied: "kpub copied to clipboard.",
  pages: Object.freeze({
    chatting: Object.freeze({ title: "Chatting Address", blurb: "The account other wallets open with your words. It holds your Chatting Address.", path: "m/44'/111111'/0'" }),
    addresses: Object.freeze({ title: "Other Addresses", blurb: "Your regular addresses in Manage Addresses.", path: "m/44'/111111'/1'" }),
  }),
  notes: Object.freeze([
    Object.freeze({ kind: "allowed", text: "Paste or scan it into another wallet to watch these addresses there. It can't spend." }),
    Object.freeze({ kind: "warning", text: "Whoever has it sees every address, balance and payment on it. Never share it with a private key of this account: the two together can spend everything." }),
    Object.freeze({ kind: "quantum", text: "Quantum-protected addresses aren't in it: a kpub would show the keys they hide." }),
  ]),
});

/** The pages to show, in order: the branches that have a kpub. */
export function accountKpubPages(kpubs) {
  return ["chatting", "addresses"].filter((id) => Boolean(kpubs?.[id]));
}

/** `accountId`: the account the Account page is for; `onBack`: back to it. */
export function showAccountKpub({ accountId, onBack }) {
  passwordGate({
    title: ACCOUNT_KPUB_TEXT.title,
    message: ACCOUNT_KPUB_TEXT.gate,
    verify: (password) => vault.verifyPassword(password),
    onBack,
    onUnlocked: (password) => openKpubScreen({ accountId, password, onBack }),
  });
}

async function openKpubScreen({ accountId, password, onBack }) {
  const T = ACCOUNT_KPUB_TEXT;
  const screen = "account-kpub";
  const body = (html) => render(`
    ${navHeader({ title: T.title })}
    <section class="screen account-kpub">${html}</section>`, screen);
  body('<div class="center-text" id="kpub-loading"><span class="spinner"></span></div>');
  $("#back").onclick = onBack;

  let kpubs = { chatting: null, addresses: null };
  try {
    const account = (await vault.readAccounts()).accounts.find((a) => a.id === accountId);
    const secrets = await vault.revealSecrets(accountId, password);
    const chattingAddress = (await wallet.cachedAddresses(accountId))?.main || "";
    kpubs = deriveAccountKpubs(await wallet.kaspa(), secrets.mnemonic, secrets.passphrase, {
      sourceFamily: account?.family || "kaspaStandard",
      chattingIndex: account?.identityIndex || 0,
      chattingAddress,
      networkId: NETWORK_ID,
    });
  } catch { kpubs = { chatting: null, addresses: null }; }
  // left (Back, or the wallet locked) while the keys were worked out: nothing is drawn over what's there
  if (app.dataset.screen !== screen || !app.querySelector("#kpub-loading")) return;

  const pages = accountKpubPages(kpubs);
  let page = pages[0] || null;
  const paint = () => {
    if (!page) {
      body(`<p class="muted center-text">${esc(T.none)}</p>`);
      $("#back").onclick = onBack;
      return;
    }
    const info = T.pages[page];
    body(`
      ${pages.length > 1 ? pageCycleHtml(pages.map((id) => [id, T.pages[id].title]), page, { attr: "data-kpub-page" }) : `<p class="kpub-branch strong">${esc(info.title)}</p>`}
      <p class="muted small kpub-blurb">${esc(info.blurb)}<br><span class="mono tiny">${esc(info.path)}</span></p>
      <button type="button" class="kpub-qr" id="kpub-qr" aria-label="${esc(T.copy)}"><canvas class="req-qr-code" id="kpub-canvas"></canvas></button>
      <button type="button" class="with-icon soft" id="kpub-copy">${ICONS.copy}<span>${esc(T.copy)}</span></button>
      <div class="rcv-notes kpub-notes">${T.notes.map((n) => receiveNoteHtml(n, "rcv-note")).join("")}</div>`);
    $("#back").onclick = onBack;
    const copy = async () => {
      try { await navigator.clipboard.writeText(kpubs[page]); toast(T.copied); } catch { toast("Couldn't copy - try again."); }
    };
    $("#kpub-copy").onclick = copy;
    $("#kpub-qr").onclick = copy;
    const cycle = document.querySelector("[data-kpub-page]");
    if (cycle) cycle.onclick = () => { if (pages.includes(cycle.dataset.kpubPage)) { page = cycle.dataset.kpubPage; paint(); } };
    // "L" correction, as K-Desktop's: a kpub is long, and a lower level scans better on screen
    import("qrcode")
      .then(({ default: QRCode }) => QRCode.toCanvas($("#kpub-canvas"), kpubs[page], { errorCorrectionLevel: "L", width: 520, margin: 1, color: { dark: "#000000", light: "#ffffff" } }))
      .catch(() => toast("Couldn't draw the QR code."));
  };
  paint();
}
