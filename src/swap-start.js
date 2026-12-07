// The Wallet's Swap (K iOS 5d9bb760, owner 2026-12-01; K-Desktop d0adeed ui/swap-start.js): ChangeNOW's
// order itself - a coin on either side, Kaspa always one of them, then where the Kaspa lands or, selling
// Kaspa, From on the order. Its "What do you want to swap?" (Kaspa with kUSDT or with Other Cryptos)
// and the Wallet's card-only Buy went when Trestly closed (K iOS cf8b57dd, K-Desktop b9fb0de, owner
// 2026-12-07): Buy is Buy Kaspa with Crypto. Pure, so tools/test-ios-5d9bb760-swap.mjs runs it in
// plain node; src/swaps.js draws it.

/** K's words, as K has them. */
export const WALLET_SWAP_TEXT = Object.freeze({
  title: "Swap",
});

/** A coin picked for one side of the Wallet's Swap (K SwapView.pickCoin). Kaspa is always one side:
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
