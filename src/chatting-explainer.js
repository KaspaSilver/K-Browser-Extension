// "What is this?" on a Chatting Address's QR page (K iOS f4e704f4 ChattingAddressQRView, owner 2026-12-25; the button is
// ui.js WHAT_IS_THIS_HTML). A text costs about 0.0018 KAS, so 1 KAS is some 500 of them.

import { askInPanel } from "./action-panel.js";
import { ICONS } from "./ui.js";
import { KAS_UNIT } from "./net.js";

export const CHATTING_EXPLAINER = Object.freeze({
  title: "What Is the Chatting Address?",
  note: [
    "It's the address you chat from. Your messages and posts come from it, so people know it's you.",
    `Each message is a Kaspa transaction with a small network fee: about 0.002 ${KAS_UNIT} for a text, more for photos and voice notes.`,
    `1 ${KAS_UNIT} is plenty to start. It covers hundreds of messages.`,
    "Keep only what you need for chatting here, and the rest on your other addresses in Wallet.",
  ].join("\n\n"),
});

// one listener for every page that shows the button
document.addEventListener("click", (event) => {
  if (!event.target?.closest?.("[data-what-chatting]")) return;
  askInPanel({ ...CHATTING_EXPLAINER, choices: [{ title: "OK", icon: ICONS.checkmark }], cancel: false });
});
