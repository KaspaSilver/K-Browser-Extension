// KaPay popup (and the same page opened as a full tab with ?view=tab): boot and the home
// screen, which is KaPay iOS's Wallet tab (ProfileView). Sign-in, create and import live in
// onboarding.js; Send and Manage in send.js / manage.js; Your Domains in domains.js; Settings (a
// dock tab) in settings.js.

// first: the theme is on <html> before anything is drawn (K iOS 63daa3ed)
import "./theme.js";
import { ext, isExtension, tellBackground } from "./browser.js";
import "./kachat-label.js";
import * as vault from "./vault.js";
import * as wallet from "./wallet.js";
import {
  app, isTab, esc, render, $, toast, copyText, copyChattingAddress, settings, noteActivity, ICONS, navHeader, showQr, showSheet, closeDialogs, RECEIVE_NOTES,
} from "./ui.js";
import { showSend } from "./send.js";
import { showRequestPayment } from "./request-payment.js";
import { loadOwnAddresses } from "./own-addresses.js";
import { showManageAddress, showManageAddresses, openSpendingAddress } from "./manage.js";
import { showWelcome, showUnlock, enterApp, setHandlers, setLoggedOut, deleteAccount, clearImportDraft, isLoggedOut, LOGGED_OUT_KEY } from "./onboarding.js";
import { showDomains } from "./domains.js";
import { showKachatMarket } from "./market.js";
import { watchRegistrations, scheduleLapse, showLiveNameDetail, hub as liveHub } from "./kachat-live.js";
import * as bell from "./bell.js";
import { watchSlowSendsOf, SLOW_SEND_TARGET } from "./slow-send-watch.js";
import { showRaiseFee } from "./raise-fee.js";
import * as addressBook from "./address-book.js";
import { installGroupedAmountInputs } from "./grouped-amount.js";
import { cachedOwnedCount } from "./kachat-owned-cache.js";

// Amount fields show thousands commas as you type ("12,345.5"), the value underneath plain (iOS 40c5258).
installGroupedAmountInputs();
import { startKachatNamesNotifier } from "./kachat-notifier.js";
import { kachatLive, kachatNames, kachatRegistry, forgetKachatSigner } from "./kachat-names.js";
import { KachatNamesRegistry } from "../shared/engine/kachat-names/registry.js";
import { faucetMenuItem, startFaucetClaim, noteFaucetBalance, faucetPending } from "./faucet.js";
import { showSettings, K_DONATION_ADDRESS } from "./settings.js";
import { setBackupContext, hygieneCardHtml, bindHygieneCard, clearBackupFlow, remindBackup } from "./account-backup.js";
import { showApproval, followOwedConnections } from "./approve.js";
import { confirmSpend, cancelSpendPrompt } from "./spend-auth.js";
import { setShownAccount, shownAccount, followsSwitch } from "./account-scope.js";

// The password prompt for the sends that ask for it (a website's, a .kas transfer; wallet.js says which).
wallet.setSpendAuthorizer(confirmSpend);
import * as dock from "./dock.js";
import { NETWORK, NETWORK_MIRROR_KEY, IS_TESTNET, syncNetworkMirror } from "./net.js";

import { showCameraPermissionPage } from "./camera.js";
import { startKusdt, kusdtCardHtml, watchKusdtCard, openWalletSend, openManageKusdt } from "./kusdt-screens.js";
import { kusdt, kusdtListedIndices } from "./kusdt.js";
import { kaspaCoinIconHtml } from "./kusdt-icons.js";
import { logWarn } from "./log.js";
import { revealedSpendingIndices } from "../shared/engine/quantum.js";
import {
  showsFundButton, FUND_BUTTON_TEXT, FUND_RECEIVE_OPTION, knownWalletTotal,
} from "./receive-waiting.js";
import { showReceive } from "./receive-screen.js";
import { bindActionPanel, askInPanel, actionPanelIsOpen, onActionPanelClosed } from "./action-panel.js";
import { HOME_ICONS, assetsWorthText, assetsRowHtml, squareHtml, transactPillHtml, walletEyeHtml, walletMasked, walletValuesHidden, setWalletValuesHidden, WALLET_MASKED } from "./wallet-home.js";
import { walletPriceCardHtml, bindWalletPriceCard } from "./wallet-price-card.js";

const params = new URLSearchParams(location.search);
const isApproval = params.get("view") === "approve";

// --- boot --------------------------------------------------------------------------------

async function boot() {
  if (!isExtension) {
    render('<section class="screen center"><p class="center-text">Open this page from the K extension.</p></section>');
    return;
  }
  await syncNetworkMirror();
  // Start the 12 MB WASM download/compile now, while the first screen is up.
  wallet.kaspa().catch(() => {});
  // Cold Storage is in the K app since 2026-12-07: what it saved here is deleted, once
  wallet.removeColdStorageData().catch(() => {});
  wallet.useExplorer((await settings()).explorer);
  // A website's request (background.js opened this window for it).
  if (isApproval) return showApproval(params.get("id") || "");
  // The one-time camera permission page the scanner opens from the popup.
  if (params.get("view") === "camera") return showCameraPermissionPage(app);
  if (!(await vault.hasVault())) return showWelcome();
  if (!(await vault.isUnlocked())) return showUnlock();
  noteActivity();
  return enterApp();
}

// The Wallet tab's screens keep the dock; sheets and full-screen flows (send, keys, QR) don't.
dock.showsDock("home", "assets", "manage-chat", "manage-list", "manage-spending", "domains", "domain-detail",
  "licenses", "kachat-name", "identity-picker", "identity-detail", "kusdt-manage", "kusdt-address");
dock.registerTab("profile", () => showHome());
// the Contacts square's count follows the book as it loads and changes (Portfolio's square before,
// owner 2026-12-13)
addressBook.onAddressBookChange(() => {
  const detail = document.querySelector("#address-book .wallet-square-detail");
  if (detail) detail.textContent = String(addressBook.addressBookEntries().length);
});
// Notifications took Portfolio's place in the dock (owner, 2026-12-13); the Wallet's bell before
dock.registerTab("notifications", () => openBell());
// the .kachat marketplace, its own tab right of Wallet
dock.registerTab("kachat", () => showKachatMarket());
// Settings as a dock tab (iOS 040f91a SettingsView(isDockTab: true)): no Back, Log Out last.
dock.registerTab("settings", () => showSettings({ isDockTab: true, onLogOut: confirmLogOut, onDelete: deleteCurrentAccount, onDonate: openDonation }));
/** Settings > Donate to K (K iOS a512e744): Send Kaspa with K's address filled in. */
function openDonation({ onClose }) {
  const main = homeState?.addresses?.main;
  if (main) showSend({ source: { kind: "main" }, fromAddress: main, title: "Donate to K", recipient: K_DONATION_ADDRESS, onClose });
}
// A contact's Send KAS: Send Kaspa from the chatting address, to the saved address.
addressBook.setAddressBookSend((address, onClose) => {
  const main = homeState?.addresses?.main;
  if (main) showSend({ source: { kind: "main" }, fromAddress: main, recipient: address, onClose });
});

// An address a send emptied stays on Manage Addresses when it holds a .kachat name or Manage kUSDT lists
// it (K iOS 46bde0ad mustKeepReplacedAddressShown). Kept too when either can't be told: another account's,
// kUSDT not read yet, a names lookup that failed.
wallet.setKeepsReplacedShown(async ({ accountId, index, address }) => {
  if (accountId !== homeState?.account?.id || !kusdt().lastRefreshed || kusdtListedIndices().has(Number(index))) return true;
  const registry = kachatRegistry();
  if (!registry) return false;
  const names = await registry.readOwnersOfNames([address]);
  return !names.complete || names.owners.size > 0;
});

setHandlers({
  home: () => showHome(),
  settings: (opts) => showSettings(opts),
});

// The wallet can lock under an open popup (auto-lock alarm, or the lock button in another
// window): the unlock key disappears from storage.session, and the popup follows. So does every
// wallet window (never an approval window, which answers for the account it was opened for) when
// another one switches accounts - signs in to another, adds one, deletes the one shown - or logs
// out: the popup and the full tab never show different accounts, and nothing done in one acts on
// an account the other has left (vault.js publishes the active account's id for this).
ext?.storage?.onChanged?.addListener((changes, area) => {
  // An approval window answers for what it was opened for: never reloaded under a send in flight; a
  // network switched meanwhile leaves its request expired at its claim (audit 2026-12-13 S2)
  if (isApproval) return;
  // The network was switched in another KaPay window: this one follows (net.js).
  if (area === "local" && changes[NETWORK_MIRROR_KEY] && changes[NETWORK_MIRROR_KEY].newValue !== NETWORK) {
    location.reload();
    return;
  }
  if (area === "session" && changes["kachat.unlockKey"] && !changes["kachat.unlockKey"].newValue) {
    leaveAccount().then(async () => {
      wallet.disconnect();
      // Reset Wallet in another window takes the vault too: the welcome screen, not the unlock one
      if (await vault.hasVault()) showUnlock(); else showWelcome();
    });
    return;
  }
  if (area !== "local") return;
  const active = changes[vault.ACTIVE_ACCOUNT_KEY];
  if (active && followsSwitch(shownAccount().id, active.newValue)) {
    followAccountSwitch();
    return;
  }
  if (changes[LOGGED_OUT_KEY]?.newValue && shownAccount().id) leaveAccount().then(() => showWelcome());
  // signed in from another window while this one sits on the accounts screen: it follows in too
  else if (LOGGED_OUT_KEY in changes && !changes[LOGGED_OUT_KEY].newValue && ["accounts", "saved-accounts"].includes(app.dataset.screen)) {
    // a moment later, so this window's own sign-in (which fires this too) has already moved on
    setTimeout(() => {
      if (!["accounts", "saved-accounts"].includes(app.dataset.screen) || shownAccount().id) return;
      vault.isUnlocked().then((open) => { if (open && ["accounts", "saved-accounts"].includes(app.dataset.screen)) enterApp(); }).catch(() => {});
    }, 600);
  }
});

// Bumped whenever this window leaves the account it showed: a screen still loading for that
// account draws nothing.
let accountEpoch = 0;
/** Your names in grace, for the account shown (K b49a021d): Wallet's red dot stays until they're
 *  renewed or lapse, whatever the bell holds; only the banner can be closed. */
const expiredNames = { main: null, count: 0 };

/**
 * Everything this window had open for the account it showed goes - lock, log out, delete, or a
 * switch made in another window: the Wallet tab's state and the toolbar's balance, the backup steps
 * with the words they hold, the words typed into Import, a Confirm Send prompt (answered
 * "cancelled", nothing sent), sheets and alerts over the screen, and the dock's places (it opens on
 * Wallet again). The caller draws the next screen.
 */
async function leaveAccount() {
  accountEpoch += 1;
  homeState = null;
  setShownAccount(null);
  setBackupContext({ accountId: null, address: null, hasFunds: false });
  clearBackupFlow();
  clearImportDraft();
  cancelSpendPrompt();
  closeDialogs();
  dock.enableDock(false);
  dock.resetStatus();
  noteExpiredNames(null, 0);
  // the left account's lapse timer never counts names for the next one (L7), nor its names show (K5)
  scheduleLapse("count", []);
  liveHub.forgetAccount();
  bell.useAccount(null);
  watchSlowSendsOf(null);
  addressBook.useWallet(null);
  forgetKachatSigner();
  // the fresh slots this window's screens held for it (K iOS e0ecf6ec), and its fund flow
  wallet.releaseAllFreshSlots();
  fundFlow.sheet = null;
  // what a cancelled prompt's own code does next runs now, so none of it draws over the next screen
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Another window made a different account active: this one shows that account's Wallet tab (or
 *  the sign-in screen, when signed out). */
async function followAccountSwitch() {
  await leaveAccount();
  if (!(await vault.isUnlocked())) return showUnlock();
  return enterApp();
}

// --- home: K iOS's Wallet tab ----------------------------------------------------------------
//
// Section for section as WalletView lays it out since K iOS a512e744 (K-Desktop 032e31d, owner
// 2026-12-02): the toolbar (Buy/Sell History's clock, the whole hot wallet's balance in the middle - Tap
// To Fund Your Chatting Address while the chatting balance is 0 - the eye, then expand and
// lock; the connection's dot and the backup banner are on Settings only, owner 2026-12-10) and the
// pinned "Wallet" title; then Kaspa's price, the Assets row (opening a row
// for Kaspa and one for kUSDT), Backup Hygiene when it's due, and Contacts and Your Usernames as squares
// (Buy/Sell History is the clock at the top left since K iOS 63daa3ed; its square was Covenants' there). Send, Receive, Request Payment, Swap and Buy with Debit Card rise out
// of Transact, the pill at the bottom (wallet-home.js). Portfolio left the extension (owner,
// 2026-12-13): Contacts, which K opens from Chats (there are no chats here), took its square, and
// Notifications its dock item. Cold Storage is in the K app since 2026-12-07 (Help & About links it).
//
// Your Usernames counts the account's .kachat names (K iOS 518fdc8c: the only name service).

let homeState = null;


// --- The backup reminder (owner, 2026-12-13; account-backup.js remindBackup) ----------------------
// Once a popup (once a full tab) per account, a moment after the Wallet shows, while the backup is
// owed: Back Up Now or Not Now, never Don't Show Again. Never over a panel, sheet or another screen.
const backupReminded = new Set();
function scheduleBackupReminder() {
  const mine = homeState;
  const id = mine?.account?.id;
  if (!id || isApproval || backupReminded.has(id)) return;
  setTimeout(() => {
    if (homeState !== mine || app.dataset.screen !== "home" || backupReminded.has(id)) return;
    if (document.querySelector(".action-panel, .sheet-backdrop, .panel-backdrop, .alert-backdrop, .kl-progress-backdrop")) return;
    // what it says follows the balances known now, read since the Wallet opened (audit 2026-12-13 L4)
    noteBackupContext(mine);
    if (remindBackup({ onClose: showHome })) backupReminded.add(id);
  }, 900);
}

async function showHome() {
  const epoch = accountEpoch;
  dock.enableDock(true);
  dock.resetTab("profile");
  const accounts = await vault.readAccounts().catch(() => null);
  if (epoch !== accountEpoch) return;
  if (!accounts) return showUnlock();
  const account = accounts.accounts.find((a) => a.id === accounts.activeAccountId) || accounts.accounts[0];
  const currency = (await settings()).currency || "usd";
  const cached = await wallet.cachedAddresses(account.id);
  // Manage Addresses starts with just the Chatting Address (K iOS 5.6), once per account
  await wallet.hideFirstAddressOnce(account.id).catch(() => {});
  const spending = await wallet.spendingState(account.id);
  const loggedOut = await isLoggedOut();
  // the last figures known, until a read works: a failed one is not an empty wallet (KaPay iOS 2da5f4b)
  const knownBalances = await wallet.cachedBalances(account.id);
  // a total only when every revealed address has a figure: one never read is unknown, "--", never 0
  // (K iOS e0ecf6ec, K-Desktop caf31b5)
  const knownTotal = knownWalletTotal(knownBalances, revealedSpendingIndices(spending));
  // locked, logged out or switched while this was read: the next screen is already drawn
  if (epoch !== accountEpoch) return;
  // logged out in another window while this one was following its switch (a delete there)
  if (loggedOut) { dock.enableDock(false); return showWelcome(); }
  // The bell keeps a feed per account (its chatting address) and network.
  bell.useAccount(cached?.main || null);
  // payments still waiting for a block (K iOS 5.6 SlowSends)
  watchSlowSendsOf(cached?.main || null);
  // another account's expired names aren't this one's
  if (expiredNames.main !== (cached?.main || null)) noteExpiredNames(null, 0);
  // One list of contacts per wallet (iOS 00767a4).
  addressBook.useWallet(cached?.main || null);
  homeState = {
    account,
    currency,
    addresses: cached,
    spending,
    balances: knownBalances?.main != null ? { ...knownBalances, total: knownTotal } : null,
    // the saved .kachat list's count at once; the registry read corrects it (iOS f4f5c0f)
    kachatCount: kachatLive && cached?.main ? cachedOwnedCount(cached.main) ?? 0 : 0,
    price: wallet.cachedPrice(currency),
    connection: "busy",
    error: "",
  };
  noteBackupContext(homeState);
  if (homeState.balances?.total != null) dock.setStatus({ balanceText: wallet.formatKas(homeState.balances.total, 8), chatting: homeState.addresses?.main || null });
  paintHome();
  refreshHome();
  scheduleBackupReminder();
  const s = homeState;
  followOwedConnections().catch(() => {});
  // kUSDT for this account: its addresses, then a look at its balances (K-Desktop initKusdt)
  startKusdt().then(() => {
    if (epoch !== accountEpoch) return;
    kusdt().refreshIfStale().catch(() => {});
    paintKusdtCard();
  });
}

/** Repaints what kUSDT's balance shows in place: the Assets row's worth, or Assets' kUSDT row. */
function paintKusdtCard() {
  const worth = document.querySelector("#assets-worth");
  if (worth && homeState) worth.textContent = assetsWorth(homeState);
  const card = document.querySelector("#kusdt-card");
  if (!card || app.dataset.screen !== "assets") return;
  card.outerHTML = kusdtCardHtml();
  const fresh = document.querySelector("#kusdt-card");
  if (fresh) fresh.onclick = () => openManageKusdt({ onBack: showAssets });
}
watchKusdtCard(paintKusdtCard);
// dots while Wallet's eye hides amounts (K iOS 217f59ed)
const assetsWorth = (s) => walletMasked(assetsWorthText({ kaspaSompi: s.balances?.total ?? null, units: kusdt().balance(), price: s.price }));

/** Assets (K iOS a512e744 WalletAssetsView): what the account holds, a row each. Kaspa (chatting and
 *  spending together, hidden addresses too) opens Manage Addresses, kUSDT opens Manage kUSDT. */
function showAssets() {
  const s = homeState;
  if (!s) return showHome();
  const total = s.balances?.total ?? null;
  const fiat = total != null && !IS_TESTNET ? wallet.formatFiat(total, s.price) : "";
  render(`
    ${navHeader({ title: "Assets", backLabel: "Wallet" })}
    <section class="screen">
      <div class="wallet-balance-list">
        <button class="wallet-balance-row" id="total-balance" aria-label="Kaspa balance, open Manage Addresses">
          <span class="wallet-balance-row-icon">${kaspaCoinIconHtml(36)}</span>
          <span class="wallet-balance-row-name">Kaspa</span>
          <span class="wallet-balance-row-figures">
            <span class="wallet-balance-row-amount">${total != null ? `${esc(wallet.formatKas(total, 8))} KAS` : "--"}</span>
            ${fiat ? `<span class="wallet-balance-row-worth">${esc(fiat)}</span>` : ""}
          </span>
          ${ICONS.chevron}
        </button>
        ${kusdtCardHtml()}
      </div>
    </section>`, "assets");
  dock.remember(showAssets);
  $("#back").onclick = showHome;
  $("#kusdt-card").onclick = () => openManageKusdt({ onBack: showAssets });
  $("#total-balance").onclick = () => showManageAddresses({
    onBack: showAssets,
    onChangeIdentity: s.account.imported ? () => { homeState = null; showHome(); } : null,
  });
  kusdt().refreshIfStale().catch(() => {});
}

// --- Expired .kachat names (iOS 6ac48a7): a dismissible banner while any is in its grace period ---

const GRACE_DISMISSED_KEY = "kachat_grace_banner_dismissed";
const graceDismissed = () => { try { return localStorage.getItem(GRACE_DISMISSED_KEY) || ""; } catch { return ""; } };

function graceBannerHtml(s) {
  const grace = s.graceNames || [];
  if (!kachatLive || !grace.length || graceDismissed() === s.graceKey) return "";
  const one = grace.length === 1;
  const ends = one ? new Date(grace[0].endsAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  return `
    <div class="grace-banner" id="grace-banner" role="button" tabindex="0">
      <span class="grace-icon">${ICONS.warning}</span>
      <span class="grace-text">
        <span class="strong small">${one ? "One of your usernames expired" : `${grace.length} of your usernames expired`}</span>
        <span class="muted tiny">${esc(one ? `Renew ${grace[0].info.name} before its grace period ends on ${ends} to keep it.` : "Renew them before their grace periods end to keep them.")}</span>
      </span>
      <button class="icon plain" id="grace-dismiss" aria-label="Dismiss">${ICONS.xCircle}</button>
    </div>`;
}

function bindGraceBanner(s) {
  const banner = $("#grace-banner");
  if (!banner) return;
  // one name opens it; several open Your Usernames
  banner.onclick = () => {
    const grace = s.graceNames || [];
    if (grace.length === 1) showLiveNameDetail({ info: grace[0].info, onBack: showHome });
    else if (s.addresses?.main) showDomains({ address: s.addresses.main, onBack: showHome });
  };
  $("#grace-dismiss").onclick = (event) => {
    event.stopPropagation();
    try { localStorage.setItem(GRACE_DISMISSED_KEY, s.graceKey || ""); } catch { /* shows again next time */ }
    banner.remove();
  };
}

function paintHome() {
  const s = homeState;
  if (!s) return;
  const main = s.addresses?.main || null;
  // The account's .kachat names (iOS 10e4a1a - 0 where the registry isn't launched).
  // a name of yours in grace: "1 Expired" in red beside the count, until it's renewed (K b49a021d)
  const expiredCount = (s.graceNames || []).length;
  const domainCount = Math.max(s.kachatCount || 0, expiredCount);
  // Both parts or a dash: a total missing one of them would read as the whole balance (iOS
  // HotWalletBalance). The total counts hidden addresses too.
  const totalSompi = s.balances?.total ?? null;
  // what the total is worth in your currency; testnet coins aren't worth anything
  const fiat = totalSompi != null && !IS_TESTNET ? wallet.formatFiat(totalSompi, s.price) : "";
  // the chatting balance known to be exactly 0, or the flow it opened still up (K iOS FundOrBalance)
  const fund = showsFundButton(s.balances?.main ?? null, fundFlowOpen());

  render(`
    <div class="profile">
      <header class="toolbar">
        <div class="toolbar-left">
          <button class="icon" id="swap-history" aria-label="Buy/Sell History" title="Buy/Sell History">${HOME_ICONS.history}</button>
        </div>
        ${fund ? `<button class="toolbar-balance toolbar-fund" id="fund" title="${esc(FUND_BUTTON_TEXT)}">
          <img src="icons/kaspa-logo.png" alt="" />
          <span>${esc(FUND_BUTTON_TEXT)}</span>
        </button>` : `<button class="toolbar-balance" id="balance" aria-label="Copy your Chatting Address">
          <img src="icons/kaspa-logo.png" alt="" />
          <span>${walletValuesHidden() ? WALLET_MASKED : `${totalSompi != null ? esc(wallet.formatKas(totalSompi, 8)) : "--"} KAS`}</span>
        </button>`}
        <div class="toolbar-right">
          ${walletEyeHtml()}
          ${isTab ? "" : `<button class="icon" id="expand" aria-label="Open in a tab" title="Open in a tab">${ICONS.expand}</button>`}
          <button class="icon" id="lock" aria-label="Lock" title="Lock">${ICONS.lock}</button>
        </div>
      </header>
      <div class="profile-title wallet-title"><h1>Wallet</h1>${s.scanning ? '<p class="muted wallet-scanning"><span class="spinner small-spin"></span><span>Scanning your addresses for balances…</span></p>' : ""}</div>
      <section class="profile-body">
        ${graceBannerHtml(s)}
        ${walletPriceCardHtml()}
        ${assetsRowHtml(assetsWorth(s))}
        ${hygieneCardHtml()}
        <div class="wallet-squares">
          ${squareHtml({ id: "address-book", title: "Contacts", icon: addressBook.CONTACTS_ICON, detail: String(addressBook.addressBookEntries().length) })}
          ${squareHtml({ id: "domains", title: "Your Usernames", icon: ICONS.at, detail: String(domainCount), badge: expiredCount ? `<span class="nav-row-expired">${ICONS.warning}${esc(`${expiredCount} Expired`)}</span>` : "" })}
        </div>
      </section>
      ${transactPillHtml()}
    </div>`, "home");

  fitWallet();
  // a click on the balance copies the Chatting Address (K 5.6 c0c4ee64)
  const balanceButton = $("#balance");
  if (balanceButton) balanceButton.onclick = () => copyChattingAddress(main);
  const fundButton = $("#fund");
  if (fundButton) fundButton.onclick = () => openFundChattingAddress(s);
  $("#lock").onclick = lockWallet;
  bindGraceBanner(s);
  bindHygieneCard(showHome);
  const expand = $("#expand");
  if (expand) expand.onclick = async () => { await ext.tabs.create({ url: ext.runtime.getURL("popup.html?view=tab") }); window.close(); };

  const back = () => dock.returnToTab();
  // Send: Kaspa or kUSDT (K-Desktop openWalletSend, KaPay iOS 3d126db SendAssetChooser)
  const sendKaspa = () => { if (main) showSend({ source: { kind: "main" }, fromAddress: main, navTitle: "Send Kaspa", onClose: back }); };
  // Transact (K iOS a512e744 actionsMenu). Receive asks Kaspa or kUSDT first (K 4ae506da); Swap is kUSDT on
  // Trestly's pool or another coin through ChangeNOW, either way round; Buy is by debit card.
  bindActionPanel($("#transact"), {
    label: "Transact",
    items: () => [
      { title: "Send", icon: HOME_ICONS.send, disabled: !main, action: () => openWalletSend({ kaspaTotalSompi: homeState?.balances?.total ?? null, onKaspa: sendKaspa, onBack: back }) },
      { title: "Receive", icon: HOME_ICONS.receive, disabled: !main, action: () => showReceive({ accountId: s.account.id, main, onClose: back }) },
      { title: "Request Payment", icon: HOME_ICONS.request, action: () => showRequestPayment() },
      { title: "Swap", icon: HOME_ICONS.swap, action: () => import("./swaps.js").then((m) => m.showSwapStart({ onClose: back })) },
      { title: "Buy with Debit Card", icon: HOME_ICONS.card, action: () => import("./buy-kaspa.js").then((m) => m.showBuyStart({ onClose: back })) },
      // Claim Testnet Kaspa, last, on testnet (K iOS 1b1327c7: off the Wallet, into Transact)
      ...(IS_TESTNET && main ? [{ ...faucetMenuItem(main), action: claimFaucet }] : []),
    ],
  });
  bindWalletPriceCard({ onBack: showHome });
  // the eye hides every amount here but Kaspa's price (K iOS 217f59ed); the screen is drawn again
  $("#wallet-eye").onclick = () => { setWalletValuesHidden(!walletValuesHidden()); paintHome(); };
  $("#assets").onclick = showAssets;
  $("#swap-history").onclick = () => import("./swaps.js").then((m) => m.showSwap({ start: "history", onClose: back }));
  $("#address-book").onclick = () => addressBook.showAddressBook({ onBack: showHome });
  $("#domains").onclick = () => { if (main) showDomains({ address: main, onBack: showHome }); };
}

/** The Wallet on one screen (K iOS 5.6 1b1327c7 showsPriceLine): the price card's line goes when the squares couldn't keep
 *  their size with it. */
function fitWallet() {
  const body = app.querySelector(".profile-body");
  if (!body) return;
  body.classList.remove("no-price-line");
  body.classList.toggle("no-price-line", body.scrollHeight > body.clientHeight + 1);
}

/** Claim Testnet Kaspa (testnet only): the faucet opens in a tab; a wallet open in its own tab watches the
 *  chatting balance for a minute, the popup checks it next time it opens. */
async function claimFaucet() {
  const s = homeState;
  const main = s?.addresses?.main;
  if (!main) return;
  await startFaucetClaim(main, s.balances?.main ?? 0n);
  for (let i = 0; i < 12 && isTab; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    if (homeState !== s) return;
    await refreshHome();
    if (!faucetPending(main)) return;
  }
}

// The fund sheet's row icons (bitcoinsign.circle / creditcard)
const line = (body) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const SHEET_ICON = {
  crypto: line('<circle cx="12" cy="12" r="9"/><path d="M9.5 7.5v9M9.5 8h3.8a2 2 0 0 1 0 4H9.5h4.3a2 2 0 0 1 0 4H9.5M11 6v2M11 16v2"/>'),
  card: line('<rect x="2.5" y="5.5" width="19" height="13" rx="2.5"/><path d="M2.5 10h19M6 14.5h4"/>'),
};

// Tap To Fund Your Chatting Address (K iOS 09c9e601 FundChattingAddressButton, K-Desktop 6dfa609,
// owner 2026-11-28): the top bar at a chatting balance of exactly 0 KAS. It opens Buy Kaspa with
// Receive Kaspa too (the Chatting Address's QR), on testnet as well. The button stays while its
// sheet is up (audit 2026-11-28 H1, FundOrBalance / BuyKaspaFlowPresence), so the Kaspa arriving
// doesn't swap it out from under the sheet; the screens it opens cover the Wallet tab.
const fundFlow = { sheet: null };
function fundFlowOpen() {
  if (fundFlow.sheet?.isOpen()) return true;
  fundFlow.sheet = null; // what it opened is gone
  return false;
}
function openFundChattingAddress(s) {
  if (fundFlowOpen()) return;
  const back = () => dock.returnToTab();
  const sheet = showSheet({
    title: "Buy Kaspa",
    rows: [
      // ChangeNOW and Trestly sell on mainnet only (K iOS 1c54aa68, audit 2026-12-10-5 M2)
      IS_TESTNET ? null : { label: "Buy Kaspa with Crypto", subtitle: "Pay with another coin, like kUSDT or Bitcoin.", icon: SHEET_ICON.crypto, onClick: () => { import("./swaps.js").then((m) => m.showSwap({ start: "buy" })); } },
      IS_TESTNET ? null : { label: "Buy Kaspa with Debit Card", subtitle: "Pay by card on Trestly's site. It lands as kUSDT, then you buy Kaspa with it.", icon: SHEET_ICON.card, onClick: () => { import("./buy-kaspa.js").then((m) => m.openDebitCardBuy()); } },
      { label: FUND_RECEIVE_OPTION.title, subtitle: FUND_RECEIVE_OPTION.subtitle, icon: ICONS.qr, onClick: () => { openChattingQr(s, back); } },
    ].filter(Boolean),
  });
  fundFlow.sheet = sheet;
  // closed: the top bar shows the balance again if the Kaspa arrived meanwhile
  const watch = new MutationObserver(() => {
    if (sheet.isOpen()) return;
    watch.disconnect();
    if (fundFlow.sheet === sheet) fundFlow.sheet = null;
    paintHomeIfShowing(s);
  });
  watch.observe(document.body, { childList: true });
}

/** Settings' last row (iOS 040f91a): the question in the panel in the middle, with what it does
 *  (K iOS 4b37172c; a half sheet before). */
function confirmLogOut() {
  askInPanel({
    title: "Log Out",
    note: "Signs out of this account. Wallet data stays in this browser.",
    choices: [{ title: "Log Out", icon: ICONS.logout, tint: "danger", action: logOut }],
  });
}

/** Delete Account, once the password confirmed it (KaPay iOS 99ab88a deleteCurrentAccount): the
 *  account and everything kept for it go, and the sign-in screen comes up. */
async function deleteCurrentAccount(accountId, main) {
  await leaveAccount();
  try {
    // signed out before the account goes, so other windows go to the sign-in screen rather than
    // open the account the vault makes active (audit 2026-12-13 L6)
    if ((await vault.readAccounts()).accounts.length > 1) await setLoggedOut(true);
    await deleteAccount(accountId, main);
    toast("Account deleted.");
  } catch (error) {
    toast(error.message);
  }
  // Signed out: the next account is picked on the sign-in screen, as after Log Out.
  if (await vault.hasVault()) await setLoggedOut(true);
  showWelcome();
}

// iOS Log Out: back to the accounts screen, where you pick an account (or add one). The vault
// stays unlocked; the lock button is what asks for the password again.
async function logOut() {
  // left before the flag is written: this window doesn't follow its own log out (the listener above)
  await leaveAccount();
  await setLoggedOut(true);
  // not waited for: Log Out doesn't sit on a hung server (KaPay iOS 2da5f4b)
  wallet.disconnect();
  showWelcome();
}

async function lockWallet() {
  await leaveAccount();
  await vault.lock();
  tellBackground({ type: "lock" });
  wallet.disconnect();
  showUnlock();
}

// The chatting address's QR (the fund button's Receive Kaspa), shown
// from the recovery phrase, not only the cache (audit EXT-006).
async function openChattingQr(s, onBack) {
  const main = s?.addresses?.main;
  if (!main) return;
  showQr({
    heading: "Chatting Address",
    address: (await wallet.identityFor(s.account.id).catch(() => null))?.address || main,
    balanceSompi: s.balances?.main ?? null,
    privacy: RECEIVE_NOTES.chatting,
    notes: [RECEIVE_NOTES.kaspaAndKusdt, RECEIVE_NOTES.chattingUse],
    onBack,
  });
}

// --- The bell (iOS GlobalNotificationListView): received Kaspa and .kachat news -------------

function noteExpiredNames(main, count) {
  expiredNames.main = main;
  expiredNames.count = count;
  syncWalletDot();
}
/** The dock's red dots, from any tab: Notifications while something is unread (iOS 28d9d68, the
 *  Wallet's before Notifications had a tab), the Wallet while a name of yours expired (K b49a021d). */
function syncWalletDot() {
  dock.setBadge("notifications", bell.unreadCount() > 0);
  dock.setBadge("profile", expiredNames.count > 0);
}
bell.onBellChange(syncWalletDot);

/** The Notifications tab. What a row opens comes back to it: those are Wallet-tab screens, which
 *  file themselves as the Wallet's place, so Back forgets that place and draws Notifications again
 *  (audit 2026-12-13 H1: returnToTab drew the same screen forever). */
function openBell() {
  const back = () => { dock.resetTab("profile"); openBell(); };
  bell.showBellPage({
    // a receipt opens the history of the address it reached (iOS 95e2cba): the chatting address or
    // a spending address; an older row without one, the Wallet. A row from a Cold Storage account
    // (before it moved to the K app) opens the Wallet.
    openWallet: (address) => {
      const s = homeState;
      const main = s?.addresses?.main;
      // "Received X kUSDT" opens Manage kUSDT (K-Desktop)
      if (address === "kusdt") { openManageKusdt({ onBack: back }); return; }
      // a payment still waiting opens Raise the Fee (K iOS 5.6)
      if (address?.startsWith(SLOW_SEND_TARGET)) { showRaiseFee({ id: address.slice(SLOW_SEND_TARGET.length), onClose: back }); return; }
      if (!address) { dock.selectTab("profile"); return; }
      if (main && address === main.toLowerCase()) {
        showManageAddress({ address: main, onBack: back, onChangeIdentity: s.account.imported ? () => { homeState = null; showHome(); } : null });
      } else if (Object.values(s?.addresses?.spending || {}).some((a) => a.toLowerCase() === address)) {
        openSpendingAddress(address, back);
      } else {
        dock.selectTab("profile");
      }
    },
    // a .kachat row opens the name; one that's free again opens the marketplace to claim it
    openName: async (name) => {
      try {
        const rt = await kachatNames();
        const found = rt ? await rt.registry.lookup(name) : null;
        if (found?.kind === "registered") return showLiveNameDetail({ info: found.info, onBack: back });
      } catch { /* the marketplace then */ }
      dock.selectTab("kachat");
    },
  });
}

/** Every address of the account, labelled the way the bell describes it (iOS describe(address)).
 *  Only into this account's feed: the window may have moved to another account meanwhile. */
async function bellReceipts(s) {
  const list = [{ address: s.addresses.main, label: "Chatting address", chatting: true }];
  for (const address of Object.values(s.addresses.spending || {})) list.push({ address, label: "Spending address" });
  if (homeState !== s) return;
  bell.checkReceipts(list, { account: s.addresses.main });
}

// The home state a refresh is running for: one at a time for an account. A refresh still running
// for an account the window has left (lock, log out, a switch) stops at its next step - nothing of
// it reaches the toolbar, the bell or the backup status - and doesn't hold up the next account's.
let refreshingFor = null;
async function refreshHome() {
  const s = homeState;
  if (!s || refreshingFor === s) return;
  refreshingFor = s;
  const stale = () => homeState !== s;
  try {
    // Addresses first: derived from the phrase (a moment of CPU on first unlock), then cached.
    // both chains' last slot (a quantum-safe one at QUANTUM_INDEX_BASE + qMaxIndex, iOS bba1b1e)
    const lastQuantum = s.spending.qMaxIndex >= 0 ? wallet.QUANTUM_INDEX_BASE + s.spending.qMaxIndex : null;
    if (!s.addresses || s.addresses.accountId !== s.account.id || !s.addresses.spending?.[s.spending.maxIndex]
      || (lastQuantum != null && !s.addresses.spending?.[lastQuantum])) {
      const derived = await wallet.deriveAddresses();
      // derived for the active account, which another window may have changed meanwhile
      if (stale() || derived.accountId !== s.account.id) return;
      s.addresses = derived;
      bell.useAccount(s.addresses.main);
      watchSlowSendsOf(s.addresses.main);
      addressBook.useWallet(s.addresses.main);
      if (kachatLive && !s.kachatCount) s.kachatCount = cachedOwnedCount(s.addresses.main) ?? 0;
      // the backup banner, Complete Your Backup and the delete warning at once, offline too - not
      // only once the balances load
      noteBackupContext(s);
      paintHomeIfShowing(s);
    }
    try {
      await wallet.connection();
      if (stale()) return;
      s.connection = "ok";
      dock.setStatus({ connection: "ok", nodeUrl: wallet.connectedNodeUrl() });
      paintHomeIfShowing(s);
      // Testnet: the .kachat label for the hero, and registrations in flight resume (iOS resumes
      // them when the app becomes active).
      if (kachatLive) {
        const main = s.addresses.main;
        kachatNames()
          .then(async (rt) => {
            if (stale()) return;
            // The .kachat names for the Your Usernames count: the set its .kachat tab lists - active
            // names and expired ones in grace, never lapsed ones (iOS aa36d2a heldNames).
            const key = KachatNamesRegistry.keyOf(main.toLowerCase());
            const countHeld = async () => {
              const held = await rt.registry.heldNames(key).catch(() => null);
              // an answer for an account that was left meanwhile isn't this one's dot (audit 2026-12-13 L7)
              if (!held || stale() || s.addresses?.main !== main) return;
              // the ones expired and in grace: the banner, Wallet's red dot and Your Usernames'
              // "1 Expired" (iOS 6ac48a7, K b49a021d) - on every address of this wallet, not only
              // the chatting one (K d88891ea: a name Buy From claimed on a spending address)
              const graceMs = rt.registry.graceMs;
              let every = held;
              if (String(rt.actions?.myAddress || "").toLowerCase() === main.toLowerCase()) {
                every = (await rt.actions.ownNamesAndOffers({ heldOnly: true }).catch(() => null))?.names || held;
                if (stale() || s.addresses?.main !== main) return;
              }
              const grace = every.filter((n) => n.status(graceMs) === "grace")
                .sort((a, b) => (a.expiresAt < b.expiresAt ? -1 : a.expiresAt > b.expiresAt ? 1 : 0))
                .map((n) => ({ info: n, endsAt: Number(n.expiresAt + graceMs) }));
              const graceKey = grace.map((g) => `${g.info.name}:${g.info.expiresAt}`).join(",");
              noteExpiredNames(main, grace.length);
              if (s.graceKey !== graceKey) { s.graceKey = graceKey; s.graceNames = grace; paintHomeIfShowing(s); }
              if (s.kachatCount !== held.length) { s.kachatCount = held.length; paintHomeIfShowing(s); }
              // a name that lapses while the wallet is open comes off the count right then
              scheduleLapse("count", held, countHeld);
            };
            if (rt && key) await countHeld();
            // an open registration brings its progress sheet back up (iOS 61fb0fc)
            watchRegistrations();
            // the bell's .kachat news: offers, sales, renewal and expiry (iOS 86471dd)
            startKachatNamesNotifier();
          })
          .catch(() => {});
      }
      if (!IS_TESTNET) wallet.price(s.currency).then((entry) => { if (entry && entry.price !== s.price?.price) { s.price = entry; paintHomeIfShowing(s); } }).catch(() => {});
      // the account total counts hidden addresses too, so nothing disappears from it (iOS 245a5d2)
      const balances = await wallet.balances(s.addresses, []);
      if (stale()) return;
      s.balances = balances;
      wallet.noteBalances(s.account.id, { main: balances.main, spending: balances.spending });
      // The bell: Kaspa that arrived in any of this account's addresses since the last look.
      bellReceipts(s);
      // Receive > Kaspa's next address, worked out ahead so it opens at once (K iOS 95e4fc40)
      wallet.warmQuantumReceive();
      // a restored phrase's address discovery, if it never completed (audit EXT-031)
      wallet.runPendingDiscovery(s.account.id);
      // the Wallet tab's scan for balances on addresses not listed yet (K iOS scanAndRefresh)
      startAddressScan(s);
      // a .kas commit whose reveal never went out (KaPay iOS 2da5f4b; kept past .kachat only, K iOS
      // 518fdc8c KNSRevealRecovery)
      wallet.resumeDomainReveals();
      // "Your own address" on every To field (iOS 56f004f)
      loadOwnAddresses();
      // A faucet visit's payment landed: Claim Testnet Kaspa locks for 24 hours.
      if (IS_TESTNET && noteFaucetBalance(s.addresses.main, s.balances.main)) toast("Testnet Kaspa received.");
      // Every tab's toolbar shows the whole hot wallet: the chatting address and every spending
      // address, hidden ones too (KaPay iOS 953b255 HotWalletBalance).
      dock.setStatus({ balanceText: wallet.formatKas(s.balances.total, 8), chatting: s.addresses.main || null });
      noteBackupContext(s);
    } catch (error) {
      if (stale()) return;
      s.connection = "bad";
      dock.setStatus({ connection: "bad" });
      logWarn("[KaPay] network:", error);
    }
  } catch (error) {
    if (stale()) return;
    s.error = error.message;
    toast(error.message);
  } finally {
    if (refreshingFor === s) refreshingFor = null;
    paintHomeIfShowing(s);
  }
}

/** The Wallet tab's address scan (K iOS WalletView.scanAndRefresh): "Scanning your addresses for
 *  balances…" under the balance card while it runs; anything it found shows on the tab after. */
async function startAddressScan(s) {
  if (!(await wallet.addressScanDue(s.account.id)) || homeState !== s) return;
  s.scanning = true;
  paintHomeIfShowing(s);
  const found = await wallet.scanAddresses(s.account.id);
  s.scanning = false;
  if (homeState !== s) return;
  // the balances again, with the addresses it revealed
  if (found > 0 && app.dataset.screen === "home") { homeState = null; showHome(); return; }
  paintHomeIfShowing(s);
}

/** The backup banner follows the signed-in account; it turns red once the account holds funds,
 *  spending addresses included (iOS AccountBackupBanner.hasFunds). The same account is the one this
 *  window shows: Settings' account pages act on it (account-scope.js). */
function noteBackupContext(s) {
  const address = s.addresses?.main || null;
  setShownAccount({ id: s.account.id, address });
  setBackupContext({ accountId: s.account.id, address, hasFunds: Boolean(s.balances && s.balances.total > 0n) });
}

// A panel over the Wallet (Transact) stays up: a repaint would close it, so the
// Wallet catches up once it goes.
let homeRepaintOwed = null;
onActionPanelClosed(() => {
  const owed = homeRepaintOwed;
  homeRepaintOwed = null;
  if (owed) paintHomeIfShowing(owed);
});
function paintHomeIfShowing(state) {
  // Only repaint when the home screen for this state is what's on screen.
  if (homeState === state && app.dataset.screen === "home") {
    if (actionPanelIsOpen()) { homeRepaintOwed = state; return; }
    const scroller = app.querySelector(".profile-body");
    const scrollTop = scroller?.scrollTop || 0;
    paintHome();
    const next = app.querySelector(".profile-body");
    if (next) next.scrollTop = scrollTop;
  }
}

// Balances stay current while the popup is open.
setInterval(() => { if (homeState && app.dataset.screen === "home") refreshHome(); }, 30_000);

// --- QR ----------------------------------------------------------------------------------

// The vault couldn't be read (its storage failed to open): an error with Try Again, never a blank
// popup, and never the sign-in screen's Create / Import as if there were no wallet (audit 2026-12-13 M1).
boot().catch((error) => {
  logWarn("[KaPay] boot:", error);
  render(`<section class="screen center boot-error">
    <p class="center-text strong">K couldn't open your wallet's storage.</p>
    <p class="center-text muted small">Your wallet is still there. Close other K windows and try again.</p>
    <button type="button" class="ss-continue" id="boot-retry">Try Again</button>
  </section>`, "boot-error");
  $("#boot-retry").onclick = () => location.reload();
});
