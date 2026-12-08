// The Wallet's Swap and Buy (K iOS 5d9bb760, owner 2026-12-01; K-Desktop d0adeed ui/swap-start.js;
// they replaced Buy and Sell): each opens first on a question, like Send's "What are you sending?".
// - Swap asks "What do you want to swap?": Kaspa with kUSDT (an address of yours, then KAS ⇄ kUSDT
//   on it through Trestly, with a flip) or Kaspa with Other Cryptos (ChangeNOW: a coin on either
//   side, Kaspa always one of them, then where the Kaspa lands or is sold from).
// - Buy asks "What do you want to buy?": only the card purchases, Buy Kaspa with Debit Card and Buy
//   kUSDT with Debit Card; on testnet it says card buying is mainnet only.
// Pure, so tools/test-ios-5d9bb760-swap.mjs runs it in plain node; src/swaps.js and src/buy-kaspa.js
// draw it.

/** K's words, as K has them. */
export const WALLET_SWAP_TEXT = Object.freeze({
  title: "Swap",
  question: "What do you want to swap?",
  kusdtTitle: "Kaspa with kUSDT",
  kusdtSubtitle: "Swap between Kaspa and kUSDT, right on one of your addresses.",
  otherTitle: "Kaspa with Other Cryptos",
  otherSubtitle: "Swap between Kaspa and Bitcoin, Ethereum, USDT and more.",
});

/** The card rows say Trestly's site: the extension opens it in a tab (owner, 2026-11-30), where K
 *  has its own steps. */
export const WALLET_BUY_TEXT = Object.freeze({
  title: "Buy",
  question: "What do you want to buy?",
  kaspaCardTitle: "Buy Kaspa with Debit Card",
  kaspaCardSubtitle: "Pay by card on Trestly's site. It lands as kUSDT, then you swap it for Kaspa.",
  kusdtCardTitle: "Buy kUSDT with Debit Card",
  kusdtCardSubtitle: "Pay by card on Trestly's site. The kUSDT lands on one of your addresses.",
  mainnetOnly: "Buying with a debit card is only available on mainnet.",
});

/** What the Wallet's Swap opens (K SwapView.Start .swapKusdt / .swapOther). */
export const WALLET_SWAP_STARTS = Object.freeze({ kusdt: "swapKusdt", other: "swapOther" });

/** Swap's choices: `{ id, title, subtitle, icon }`, `icon` "kusdt" or "kaspa" (K customIcon). */
export function walletSwapChoices() {
  return [
    { id: "kusdt", title: WALLET_SWAP_TEXT.kusdtTitle, subtitle: WALLET_SWAP_TEXT.kusdtSubtitle, icon: "kusdt" },
    { id: "other", title: WALLET_SWAP_TEXT.otherTitle, subtitle: WALLET_SWAP_TEXT.otherSubtitle, icon: "kaspa" },
  ];
}

/** Buy's choices where the card is offered (mainnet, K DebitCardBuy.isOffered); none elsewhere,
 *  where the screen says why (`walletBuyNote`). */
export function walletBuyChoices(cardOffered) {
  if (!cardOffered) return [];
  return [
    { id: "kaspaCard", title: WALLET_BUY_TEXT.kaspaCardTitle, subtitle: WALLET_BUY_TEXT.kaspaCardSubtitle, icon: "kaspa" },
    { id: "kusdtCard", title: WALLET_BUY_TEXT.kusdtCardTitle, subtitle: WALLET_BUY_TEXT.kusdtCardSubtitle, icon: "kusdt" },
  ];
}

/** The line in place of Buy's choices on testnet (K BuyKaspaSheet offersNothing). */
export function walletBuyNote(cardOffered) {
  return cardOffered ? "" : WALLET_BUY_TEXT.mainnetOnly;
}

/** A coin picked for one side of Other Cryptos (K SwapView.pickCoin). Kaspa is always one side:
 *  picking it moves it to that side, and picking another coin there moves Kaspa to the other.
 *  Answers `{ flip, otherCoin }`: whether the direction turns, and the coin to set (null: it
 *  stays). `side` "pay" | "get"; `kasIsSendSide` as the order stands. */
export function sideCoinPick({ coin, side, kasIsSendSide }) {
  const kasOnPickedSide = (side === "pay") === Boolean(kasIsSendSide);
  if (coin?.ticker === "kas") return { flip: !kasOnPickedSide, otherCoin: null };
  return { flip: kasOnPickedSide, otherCoin: coin || null };
}

/** The question over the side's coin list (K coinPickerSide). */
export function sideCoinQuestion(side) {
  return side === "pay" ? "What do you want to pay with?" : "What do you want to get?";
}

/** Buy/Sell History's Select (K 5d9bb760): the delete confirmation's title, one or many. */
export function deleteSwapsTitle(count) {
  return count === 1 ? "Delete this swap?" : `Delete ${count} Swaps?`;
}
export const DELETE_SWAPS_MESSAGE = "This only removes it from your local history - it doesn't affect the actual exchange.";
