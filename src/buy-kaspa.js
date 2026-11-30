// The Wallet's Buy (K iOS 824a30bb BuyKaspaSheet, as K-Desktop 31f8c41 openBuyKaspa has it): Buy
// Kaspa with Crypto, with Debit Card on mainnet (Trestly sells by card on mainnet only), and Buy
// kUSDT on every network (K 09c9e601, K-Desktop 6dfa609). Buy kUSDT asks first, where the card is
// offered, "How do you want to pay for kUSDT?" (K 7dcef32f, K-Desktop c739567): its row says so.
//
// Buy Kaspa with Debit Card (K bc0e6ba9 / 6d1971c8, K-Desktop 31f8c41): K runs Trestly's buy page
// inside the app and signs its one USDC permit as the buyer's Ethereum wallet. The extension, like
// Desktop, embeds no sites, so the page opens in a new tab and the buyer's own Ethereum wallet signs
// there. What K's first step asks stays: "Where should your kUSDT land?", Fresh Address (the
// default: the next regular address, kept apart from your username and chats) or Choose an Address
// (K 09c9e601: any regular address of the account, the Chatting Address too; quantum ones can't
// hold kUSDT). That address is copied before the tab opens, to paste into Trestly's Kaspa address
// field, and only once it's checked to be this account's (K e0ecf6ec, K-Desktop 53c3faa). Once the
// kUSDT is in, Buy Kaspa with kUSDT trades it for KAS. Buy kUSDT > Pay with Debit Card is the same
// purchase, kUSDT only, titled Buy kUSDT (K 7dcef32f).

import { esc, showSheet, toast } from "./ui.js";
import { openPanel } from "./kachat-ui.js";
import { stepQuestionHtml, stepNoteHtml, choicePillsHtml, mountOwnAddressList } from "./send-steps.js";
import { kusdtCoinIconHtml } from "./kusdt-icons.js";
import { ext } from "./browser.js";
import * as wallet from "./wallet.js";
import * as vault from "./vault.js";
import { kusdtListedIndices } from "./kusdt.js";
import { IS_TESTNET } from "./net.js";
import { NETWORK_ID } from "../shared/engine/network.js";
import { kusdtDeployment } from "../shared/engine/kusdt.js";
import { buyKusdtRowSubtitle, cardBuyTitle, isOwnRegularAddress, SWAP_GUARD_TEXT, SELL_FROM_TEXT } from "./swap-sell-from.js";

const line = (body) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICON = {
  // bitcoinsign.circle / creditcard
  crypto: line('<circle cx="12" cy="12" r="9"/><path d="M9.5 7.5v9M9.5 8h3.8a2 2 0 0 1 0 4H9.5h4.3a2 2 0 0 1 0 4H9.5M11 6v2M11 16v2"/>'),
  card: line('<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M2.5 10h19M6 14.5h4"/>'),
};
const CARD_BUY_MESSAGE = "Trestly's buy page opens in a new tab. Its card payment buys USDC into your own Ethereum wallet, which signs once, and Trestly's bridge sends it to this address as kUSDT. The address is copied for you to paste there.";
const FRESH_UNCHECKED = "K couldn't check a fresh address. Choose an Address instead.";

const openBuySell = (start) => import("./swaps.js").then((m) => m.showSwap({ start }));

/** The debit card buy is offered (K DebitCardBuy.isOffered, K-Desktop c739567 debitCardBuyOffered):
 *  mainnet only, Trestly sells by card there alone. Buy Kaspa with Debit Card and Buy kUSDT's Pay
 *  with Debit Card both follow it. */
export function cardBuyOffered() {
  return !IS_TESTNET;
}

/** Buy: with Crypto (Buy/Sell's steps), with Debit Card (Trestly's page) on mainnet, or Buy kUSDT
 *  (`offersKusdt`, the Wallet's Buy: on every network, K 09c9e601). Without Buy kUSDT on testnet,
 *  straight to crypto. */
export function openBuyKaspa({ offersKusdt = true } = {}) {
  if (IS_TESTNET && !offersKusdt) { openBuySell("buy"); return; }
  showSheet({
    title: "Buy Kaspa",
    rows: [
      { label: "Buy Kaspa with Crypto", subtitle: "Pay with another coin, like kUSDT or Bitcoin.", icon: ICON.crypto, onClick: () => openBuySell("buy") },
      cardBuyOffered() ? { label: "Buy Kaspa with Debit Card", subtitle: "Pay by card on Trestly's site. It lands as kUSDT, then you buy Kaspa with it.", icon: ICON.card, onClick: () => { openDebitCardBuy(); } } : null,
      // Buy kUSDT (K 09c9e601 SwapView(start: .buyKusdt)): where the card is offered it asks first,
      // Kaspa or a debit card (K 7dcef32f); else the address step, as Sell then kUSDT
      offersKusdt ? { label: SELL_FROM_TEXT.buyKusdtRowTitle, subtitle: buyKusdtRowSubtitle(cardBuyOffered()), icon: kusdtCoinIconHtml(20), onClick: () => openBuySell("buyKusdtHow") } : null,
    ].filter(Boolean),
  });
}

/** Trestly's buy page for this network (trestly.io on mainnet); only an https site is opened. */
export function trestlyBuyUrl() {
  try {
    const u = new URL(kusdtDeployment(NETWORK_ID).siteUrl);
    return u.protocol === "https:" ? `${u.origin}/buy` : "https://trestly.io/buy";
  } catch { return "https://trestly.io/buy"; }
}

/** "Where should your kUSDT land?" (K 09c9e601 BuyKaspaView.addressStep): Fresh Address or Choose
 *  an Address, then the address copied and Trestly's /buy in a new tab. `kusdtOnly` (K 7dcef32f,
 *  Buy kUSDT > Pay with Debit Card): titled Buy kUSDT, not Buy Kaspa. `stack`: over Buy/Sell, which
 *  stays under it. */
export async function openDebitCardBuy({ kusdtOnly = false, stack = false } = {}) {
  const accountId = (await vault.readAccounts()).activeAccountId;
  const owner = (await wallet.cachedAddresses(accountId))?.main || "";
  if (!owner) return;
  // { useFresh, fresh: { index, address } | null, checking, picked: { kind, index?, address } | null, note }
  const st = { useFresh: true, fresh: null, checking: true, picked: null, note: "", busy: false };
  const handle = openPanel({
    title: cardBuyTitle(kusdtOnly), leading: "Cancel", full: true, stack,
    body: '<div data-card-buy class="swap-step swap-card-buy"></div>',
    // the Fresh Address shown is held for this sheet (wallet.js nextCardBuyAddress, K e0ecf6ec
    // holdFreshRegularIndex(.cardBuy)): let go when it closes, handed out or not
    onClose: () => { try { wallet.releaseFreshSlot(wallet.FRESH_SLOT_PURPOSE.cardBuy, accountId); } catch { /* nothing held */ } },
  });
  const host = handle.panel.querySelector("[data-card-buy]");
  const canContinue = () => !st.busy && (st.useFresh ? Boolean(st.fresh?.address) && !st.checking : Boolean(st.picked));
  const draw = () => {
    if (!handle.isOpen()) return;
    const pills = [
      st.checking || st.fresh ? { id: "card-buy-fresh", title: "Fresh Address", on: st.useFresh } : null,
      { id: "card-buy-choose", title: "Choose an Address", on: !st.useFresh },
    ].filter(Boolean);
    const fresh = `<div class="sk-card swap-dest-fresh">
        <p class="small muted">A new address that has never been used, so this purchase stays apart from your username and chats.</p>
        ${st.checking ? '<div class="center-text"><span class="spinner small-spin"></span></div>' : `<span class="mono tiny swap-mono">${esc(st.fresh?.address || "")}</span>`}
      </div>`;
    host.innerHTML = `
      ${stepQuestionHtml("Where should your kUSDT land?")}
      ${choicePillsHtml(pills)}
      ${st.useFresh ? fresh : "<div data-card-buy-list></div>"}
      ${st.note ? stepNoteHtml(st.note) : ""}
      ${stepNoteHtml(CARD_BUY_MESSAGE)}
      <button class="big" data-card-buy-continue ${canContinue() ? "" : "disabled"}>Continue</button>`;
    const list = host.querySelector("[data-card-buy-list]");
    if (!list) return;
    // any regular address of the account, the Chatting Address too (K OwnAddressList excludeQuantum)
    const control = mountOwnAddressList(list, {
      selectedAddress: st.picked?.address || null,
      excludeQuantum: true,
      onPick: (source) => {
        if (!source?.address) return;
        st.picked = source.kind === "spending" ? { kind: "spending", index: source.index, address: source.address } : { kind: "chatting", address: source.address };
        control.setSelected(st.picked.address);
        const go = host.querySelector("[data-card-buy-continue]");
        if (go) go.disabled = !canContinue();
      },
    });
  };
  host.addEventListener("click", (event) => {
    if (event.target.closest("#card-buy-fresh")) { if (!st.useFresh) { st.useFresh = true; draw(); } return; }
    if (event.target.closest("#card-buy-choose")) { if (st.useFresh) { st.useFresh = false; draw(); } return; }
    const go = event.target.closest("[data-card-buy-continue]");
    if (go && !go.disabled && canContinue()) handOut();
  });
  draw();
  // the next regular address that has never been used (never a quantum one, nor one holding kUSDT,
  // nor one another screen holds, and checked on chain - K-Desktop 76d4a7f, 53c3faa), held while
  // shown; until it's checked, Continue waits, so the address shown is the one copied (K-Desktop caf31b5)
  try {
    st.fresh = await wallet.nextCardBuyAddress({ skip: kusdtListedIndices() });
  } catch (error) {
    // none could be checked: no unchecked address is offered, with K's words why
    st.fresh = null;
    st.note = String(error?.message || FRESH_UNCHECKED);
  }
  st.checking = false;
  if (!st.fresh?.address) {
    st.fresh = null;
    st.note = st.note || FRESH_UNCHECKED;
    st.useFresh = false;
  }
  if (!handle.isOpen()) { try { wallet.releaseFreshSlot(wallet.FRESH_SLOT_PURPOSE.cardBuy, accountId); } catch { /* nothing held */ } return; }
  draw();

  async function handOut() {
    st.busy = true;
    draw();
    try {
      // an account switched meanwhile does nothing
      if ((await vault.readAccounts()).activeAccountId !== accountId) { handle.close(); return; }
      let address = "";
      let index = null;
      if (st.useFresh) {
        // the fresh address is revealed (watched, and in kUSDT's lookups) now that it's handed out,
        // waiting off Manage Addresses until it's paid (wallet.js reserveCardBuyAddress, K 09c9e601);
        // another window took that slot, or none could be checked: K's words, nothing copied
        try {
          const reserved = await wallet.reserveCardBuyAddress(st.fresh, { skip: kusdtListedIndices() });
          address = reserved.address;
          index = reserved.index;
        } catch (error) {
          if (error?.code === wallet.PAYOUT_CHANGED) {
            // the new one is shown; none (PAYOUT_CHANGED may name none): Choose an Address
            st.fresh = error.next?.address ? error.next : null;
            if (!st.fresh) { st.useFresh = false; st.note = FRESH_UNCHECKED; }
          }
          toast(String(error?.message || FRESH_UNCHECKED));
          return;
        }
      } else {
        address = st.picked?.address || "";
        index = st.picked?.kind === "spending" ? st.picked.index : null;
      }
      // only an address of this account (K e0ecf6ec isOwnRegularAddress): the kUSDT lands where this
      // says, so a pick carried over from another account, or a stale one, is refused
      const derivedAddress = index == null ? "" : await wallet.swapPayoutAddressAt(index).catch(() => "");
      if ((await vault.readAccounts()).activeAccountId !== accountId) { handle.close(); return; }
      if (!isOwnRegularAddress({ address, spendingIndex: index, chatting: owner, derivedAddress })) {
        toast(SWAP_GUARD_TEXT.cardBuyNotOwn);
        return;
      }
      let copied = false;
      try { await navigator.clipboard.writeText(address); copied = true; } catch { copied = false; }
      handle.close();
      await ext.tabs.create({ url: trestlyBuyUrl() });
      toast(copied ? "Address copied. Paste it into Trestly's Kaspa address field." : `Paste ${wallet.shortAddress(address)} into Trestly's Kaspa address field.`);
    } finally {
      st.busy = false;
      draw();
    }
  }
}
