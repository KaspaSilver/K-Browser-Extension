// Starter tips (K iOS 63daa3ed StarterTipsPresenter, K-Desktop 43b153e; owner 2026-12-10): when K opens,
// an account with no username is told one makes it easier for people to recognize it, in K's panel.
// Don't Show Again (per account), at most once a day (20 hours), never over another panel, and never in
// the popup where the account was just created or imported. The extension has no chats, so iOS's second
// tip, Find People to Talk To, isn't here.
//
// popup.js hands in what it knows (`runStarterTips(deps)`); the rest is here, so node tests drive it.

export const TIP_USERNAME = "username";
const DAY_MS = 20 * 60 * 60 * 1000;

const neverKey = (tip, account) => `kachat_tip_never_${tip}_${String(account || "").toLowerCase()}`;
const shownKey = (tip, account) => `kachat_tip_shown_${tip}_${String(account || "").toLowerCase()}`;

/** Not turned off for this account, and not shown in the last 20 hours. */
export function tipIsDue(tip, account, { storage = globalThis.localStorage, now = Date.now() } = {}) {
  if (!account) return false;
  try {
    if (storage.getItem(neverKey(tip, account)) === "1") return false;
    const last = Number(storage.getItem(shownKey(tip, account)) || 0);
    return !(now - last <= DAY_MS);
  } catch { return false; }
}
/** Counted as today's showing. */
export function markTipShown(tip, account, { storage = globalThis.localStorage, now = Date.now() } = {}) {
  if (!account) return;
  try { storage.setItem(shownKey(tip, account), String(now)); } catch { /* shows again tomorrow anyway */ }
}
/** Don't Show Again, for this account. */
export function neverShowTip(tip, account, { storage = globalThis.localStorage } = {}) {
  if (!account) return;
  try { storage.setItem(neverKey(tip, account), "1"); } catch { /* best effort */ }
}

const icon = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const USERNAME_TIP = Object.freeze({
  title: "Get a Username",
  note: "A username makes it easier for people to recognize you and find you on K.",
  choices: [
    { id: "claim", title: "Claim a Username", icon: icon('<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94"/>') },
    { id: "never", title: "Don't Show Again", icon: icon('<path d="M3 3l18 18"/><path d="M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>') },
    { id: "later", title: "Not Now", icon: icon('<path d="M6 6l12 12M18 6 6 18"/>') },
  ],
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One popup's tip. deps:
 * - `account()`: the account open now ("" when none or locked);
 * - `held()`: the account was made in this popup;
 * - `screenIsFree()`: nothing over the screen (no panel, sheet or alert);
 * - `lacksUsername(account)`: true only once a complete read says it owns no name (false when unknown);
 * - `ask(tip)`: the panel, resolving with the choice's id;
 * - `claimUsername()`: where Claim a Username goes.
 * Resolves with the tips shown (for tests).
 */
export async function runStarterTips(deps, { settleMs = 3000, storage = globalThis.localStorage, now = () => Date.now() } = {}) {
  const shown = [];
  if (deps.held()) return shown;
  // the screen settles first
  await pause(settleMs);
  const account = deps.account();
  if (!account || deps.held()) return shown;
  if (!tipIsDue(TIP_USERNAME, account, { storage, now: now() })) return shown;
  if (!(await deps.lacksUsername(account))) return shown;
  if (deps.account() !== account || deps.held() || !deps.screenIsFree()) return shown;
  markTipShown(TIP_USERNAME, account, { storage, now: now() });
  shown.push(TIP_USERNAME);
  const answer = await deps.ask(USERNAME_TIP);
  if (answer === "claim") deps.claimUsername();
  else if (answer === "never") neverShowTip(TIP_USERNAME, account, { storage });
  return shown;
}
