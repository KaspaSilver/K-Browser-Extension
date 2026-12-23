// The .kachat Names Guide (K iOS KachatSetupGuideView), from Settings > Help & About: claim a name, how a name works,
// make it your name, keep it. One step a page, dots for how far along, Previous and Next always in the same place.

import { esc, render, $, ICONS } from "./ui.js";
import { SYMBOLS } from "./kachat-ui.js";

export const KACHAT_GUIDE_STEPS = [
  {
    icon: "atPlus", title: "Claim your .kachat name",
    subtitle: "It's the name people see you as across K and on your profile link. Without one, people see your address.",
    field: "yourname", caption: "Search for the name you want in the Usernames tab, then claim it.",
  },
  {
    icon: "seal", title: "How a name works",
    subtitle: "Your name lives on the Kaspa network, held by your chatting address. Nobody can take it or change it while it's yours.",
    bullets: [
      "Claiming takes two quick transactions: the first keeps your pick secret, the second registers it.",
      "You pay for one period at a time. Shorter names cost more.",
      "The price goes to the network's miners, not to K.",
    ],
  },
  {
    icon: "personFill", title: "Make it your name",
    subtitle: "Set it as your primary name and it's how you appear everywhere in K.",
    bullets: [
      "People can find you by typing your name.",
      "They can send you Kaspa to @yourname instead of a long address.",
      "Your profile link shows your name.",
    ],
  },
  {
    icon: "renew", title: "Keep it",
    subtitle: "Your names are in Wallet > Your Usernames.",
    bullets: [
      "Renew before it expires. It shows when, on each name.",
      "After it expires there's a grace period to renew it before anyone else can claim it.",
      "You can transfer it, list it for sale, or accept an offer for it.",
    ],
  },
  { icon: "seal", title: "You're all set", subtitle: "Claim your name in the Usernames tab whenever you're ready." },
];

export function showKachatGuide({ onBack, step = 0 }) {
  const steps = KACHAT_GUIDE_STEPS;
  const at = steps[step];
  const last = step === steps.length - 1;
  const go = (next) => showKachatGuide({ onBack, step: next });
  render(`
    <header class="navbar form-bar">
      <button class="bar-text" id="guide-close">Close</button>
      <div class="nav-title">.kachat Names</div>
      <span></span>
    </header>
    <div class="manage-scroll kachat-guide">
      <div class="guide-dots" aria-hidden="true">${steps.slice(0, -1).map((_, i) => `<span class="${i <= step ? "on" : ""}${i === step ? " here" : ""}"></span>`).join("")}</div>
      <div class="guide-head">
        <span class="guide-icon">${SYMBOLS[at.icon]}</span>
        <h2>${esc(at.title)}</h2>
        <p class="muted">${esc(at.subtitle)}</p>
      </div>
      ${at.field ? `<div><div class="guide-card muted">${esc(at.field)}</div><p class="muted tiny guide-caption">${esc(at.caption)}</p></div>` : ""}
      ${at.bullets ? `<div class="guide-card guide-bullets">${at.bullets.map((line) => `<div>${ICONS.checkCircle}<span>${esc(line)}</span></div>`).join("")}</div>` : ""}
    </div>
    <div class="guide-bar">
      <button class="big ghost" id="guide-previous" ${step === 0 ? "disabled" : ""}>Previous</button>
      <button class="big" id="guide-next">${last ? "Done" : "Next"}</button>
    </div>`, "kachat-guide"); // full screen, no dock (K iOS fullScreenCover), as the kUSDT Guide
  $("#guide-close").onclick = onBack;
  $("#guide-previous").onclick = () => go(step - 1);
  $("#guide-next").onclick = () => (last ? onBack() : go(step + 1));
}
