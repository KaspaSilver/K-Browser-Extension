// Raise the Fee (K iOS 5.6 RaiseFeeView, K-Desktop ui/raise-fee.js; owner 2026-12-17): a payment still
// waiting, on its Review again with the fee controls of any send - only the fee can change. Swiped, the
// same payment goes out again with the same coins, and the network takes whichever pays more: never both.

import * as wallet from "./wallet.js";
import { esc, toast, unitText, ICONS } from "./ui.js";
import { KAS_UNIT } from "./net.js";
import { showSwipeUp, showFeeEditor, reviewAmountHtml, reviewCardHtml, reviewRowHtml, HIGH_FEE_SOMPI, SWIPE_UP_LABELS } from "./send-steps.js";
import { reviewPartyHtml, fillReviewParties } from "./review-party.js";
import { feeControlsHtml, trimmedKas } from "./send-pieces.js";
import { askInPanel } from "./action-panel.js";
import { slowSends, slowSendName, showStillWaiting } from "./slow-send-watch.js";
import { LANDING_MS } from "./slow-sends.js";
import {
  slowSendFee, slowSendSompi, slowSendOutputsAtFee, slowSendAmountIsFixed, slowSendReplaces, slowSendWaitingText, slowSendShownId,
  SLOW_SEND_FAILURES,
} from "../shared/engine/slow-sends.js";

const MULTIPLIERS = { normal: 1n, fast: 2n, priority: 5n };
const HOURGLASS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3h10M7 21h10M8 3c0 5 8 6 8 9s-8 4-8 9M16 3c0 5-8 6-8 9s8 4 8 9"/></svg>';
const INFO = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.1"/></svg>';
export const RAISE_FEE_TEXT = Object.freeze({
  fromAmount: "Nothing was left over from this payment, so the extra fee comes out of the amount.",
  paysNow: (kas) => `It pays ${kas} now. Pick a higher fee.`,
  highFeeRefused: "Nothing was sent. Pick a lower fee, or swipe again to pay this one.",
});

/** `id`: the payment's first id. `onClose()`: Cancel, Done and Leave It. */
export async function showRaiseFee({ id, onClose }) {
  // as it was when this opened: it may land, and go from the list, while the screen is up
  let item = slowSends.pending(id);
  if (!item) { toast(SLOW_SEND_FAILURES.gone); onClose?.(); return; }
  const kaspa = await wallet.kaspa();
  const firstId = item.id;
  let quote = null;
  let tier = "normal";
  let typedFee = null;
  let acceptedHighFee = null;
  let loading = true;
  let sending = false;
  let errorText = "";
  let swipe = null;
  slowSends.hold(firstId);
  const close = () => { slowSends.leave(firstId); onClose?.(); };
  const kas = (sompi) => `${trimmedKas(sompi)} ${KAS_UNIT}`;

  /** A speed scales what the network asks now (the suggestion), never the stuck fee, which can't replace itself. */
  const fee = () => {
    if (typedFee != null) return typedFee;
    if (!quote) return slowSendFee(item) * MULTIPLIERS[tier];
    const scaled = quote.suggested * MULTIPLIERS[tier];
    return scaled < quote.least ? quote.least : scaled > quote.most ? quote.most : scaled;
  };
  const takesFromAmount = () => item.outputs.length < 2;
  const amount = () => {
    const outputs = takesFromAmount() ? slowSendOutputsAtFee(item, fee()) : null;
    return outputs ? BigInt(outputs[0].sompi) : slowSendSompi(item);
  };
  const problem = () => {
    if (loading) return null;
    if (item.isSpentOn) return SLOW_SEND_FAILURES.dependedOn;
    const f = fee();
    if ((!quote || !slowSendOutputsAtFee(item, f)) && f > slowSendFee(item)) return slowSendAmountIsFixed(item) ? SLOW_SEND_FAILURES.amountFixed : SLOW_SEND_FAILURES.notEnough;
    return slowSendReplaces(kaspa, item, f) ? null : RAISE_FEE_TEXT.paysNow(kas(slowSendFee(item)));
  };
  const canSend = () => !loading && !sending && !problem();

  const reviewHtml = () => {
    const f = fee();
    const shown = problem() || (sending ? "" : errorText);
    const from = [...new Set(item.coins.map((coin) => coin.address))].sort();
    return `
      ${reviewAmountHtml({ eyebrow: "You're sending", amountText: loading ? null : kas(amount()) })}
      <p class="raise-fee-note">${HOURGLASS}<span>${esc(slowSendWaitingText(quote?.seconds))}</span></p>
      ${reviewCardHtml([
        reviewPartyHtml({ label: "To", fallbackName: nameOrNull(item.recipient), address: item.recipient }),
        ...from.map((address) => reviewPartyHtml({ label: "From", fallbackName: nameOrNull(address), address })),
        reviewRowHtml("Total", loading ? '<span class="spinner small-spin"></span>' : `<strong>${esc(kas(amount() + f))}</strong>`),
      ])}
      ${feeControlsHtml({ tier, custom: typedFee != null, estimating: loading, feeText: loading ? null : kas(f), showsCoinControl: false, editPill: true })}
      ${takesFromAmount() ? `<p class="raise-fee-note">${INFO}<span>${esc(RAISE_FEE_TEXT.fromAmount)}</span></p>` : ""}
      ${shown ? `<p class="error-text small center-text" role="alert">${esc(unitText(shown))}</p>` : ""}`;
  };
  const nameOrNull = (address) => { const name = slowSendName(address); return /^kaspa(test)?:/i.test(name) ? null : name; };

  const draw = (direction = null) => {
    const mine = showSwipeUp({
      screen: "raise-fee", title: "Raise the Fee", direction,
      onCancel: close, onDone: close, barTitle: "Swipe up to Send", labels: SWIPE_UP_LABELS.send,
      bodyHtml: reviewHtml(), enabled: canSend(),
      getPreview: () => ({ amountSompi: amount(), recipient: slowSendName(item.recipient) }),
      getFailureMessage: () => errorText,
      onAction: send,
    });
    swipe = mine;
    bind();
  };
  const paint = () => {
    if (!swipe?.body?.isConnected || (swipe.sending && sending)) return;
    swipe.setBody(reviewHtml());
    swipe.setEnabled(canSend());
    bind();
  };
  const bind = () => {
    const body = swipe.body;
    fillReviewParties(body);
    for (const button of body.querySelectorAll("[data-tier]")) button.onclick = () => { tier = button.dataset.tier; typedFee = null; errorText = ""; paint(); };
    const edit = body.querySelector("#fee-edit");
    if (edit) edit.onclick = () => showFeeEditor({
      screen: "raise-fee-edit", feeSompi: fee(), minimumSompi: quote?.least ?? null,
      onCancel: () => draw("back"),
      // past 1 KAS the editor asked already
      onConfirm: (sompi) => { typedFee = BigInt(sompi); if (typedFee > HIGH_FEE_SOMPI) acceptedHighFee = typedFee; errorText = ""; draw("back"); },
    });
  };
  const load = async () => {
    loading = true;
    paint();
    quote = await slowSends.quote(item);
    loading = false;
    paint();
  };

  async function send() {
    if (!canSend()) return;
    const f = fee();
    const mine = swipe;
    // past 1 KAS it's asked, whichever way the fee was set (K audit 2026-12-17-2): back on the Review first
    if (f > HIGH_FEE_SOMPI && acceptedHighFee !== f) {
      errorText = RAISE_FEE_TEXT.highFeeRefused;
      mine.returnToForm();
      paint();
      askInPanel({
        title: "Use a High Fee?", note: "This is much more than the network needs.",
        choices: [{ title: "Use It", icon: ICONS.checkmark, action: () => { acceptedHighFee = f; errorText = ""; paint(); } }],
      });
      return;
    }
    sending = true;
    errorText = "";
    mine.setBusy(true);
    const name = slowSendName(item.recipient);
    const sompi = amount();
    const first = item;
    const sentAs = (txid, amountSompi = sompi) => ({ txid, amountSompi, recipient: name, explorerUrl: wallet.explorerTxUrl(txid) });
    try {
      const txid = await slowSends.raise(firstId, f);
      const result = await slowSends.landing(txid, LANDING_MS);
      if (result === "waiting") {
        const now = slowSends.pending(txid) || first;
        showStillWaiting(mine, {
          item: now, txid, sent: sentAs(txid), onLeave: onClose,
          onRaise: () => { sending = false; typedFee = null; item = slowSends.pending(firstId) || now; draw(); load(); },
        });
      } else {
        const landed = result?.landed || txid;
        mine.setSent(sentAs(landed, slowSends.landedSompi(landed) ?? sompi));
      }
    } catch (error) {
      if (error?.slowSend === "landed") {
        // the try that landed and what it paid, which may be an earlier one (K iOS 38e3570e)
        const landed = slowSends.landedTry(firstId);
        mine.setSent(sentAs(landed?.txid ?? slowSendShownId(first), landed?.sompi ?? slowSendSompi(first)));
      } else {
        errorText = String(error?.message || error || "").trim() || "Send failed.";
        item = slowSends.pending(firstId) || item;
        sending = false;
        load();
      }
    } finally {
      sending = false;
      mine.setBusy(false);
    }
  }

  draw("forward");
  load();
}
