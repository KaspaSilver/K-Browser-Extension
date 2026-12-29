// Settings - iOS SettingsView, cut down to the wallet. A few rows, most used first, every option on one of
// their pages (K iOS a512e744, K-Desktop 032e31d, owner 2026-12-02): a new option goes on a page, not in a
// row of its own here.
//
//   Account          Account Name, Switch Account (the accounts screen), Complete Your Backup while
//                    it's owed (account-backup.js), View 12 or 24 Words, Auto-Lock and Change Password (the browser's stand-ins for the Face ID
//                    toggles: every secret is behind the wallet password instead), Delete Account last
//   Connected Sites  the extension's own addition: websites connected through window.kachat
//   Appearance       Theme (System, Light or Dark; K iOS 63daa3ed), Currency (iOS also has Language;
//                    the extension is English only for now)
//   Advanced         Connection Settings (Kaspa Node and its IP Address Book; Domains: the .kachat
//                    indexer and Trestly's; the Kaspa REST API), Kaspa Explorer, Testnet
//   Help & About     the guides, then Created, Version, Website, "Cold Storage is in the K app",
//                    Support Email, Privacy Policy, Open Source Licenses
//
// then Donate to K (mainnet) and Log Out, apart.
//
// Settings is a dock tab (iOS SettingsView(isDockTab: true)): the tab toolbar and large title, no
// Back. Pages the extension has nothing for (Notifications - the extension sends none -, Chats,
// Storage) are left out. "App Settings" - the gear on the accounts screen -
// keeps only the pages that need no account, as on iOS.

import { FAUCET_URL } from "./faucet.js";
import { showAccountKpub } from "./account-kpub.js";
import { appVersionLabel, appVersionText } from "./version.js";
import { THEMES, themePreference, setThemePreference, themeLabel } from "./theme.js";
import * as vault from "./vault.js";
import * as wallet from "./wallet.js";
import { ext, tellBackground } from "./browser.js";
import {
  app, esc, render, $, toast, copyText, copySecret, settings, saveSettings, ICONS, navHeader, passwordGate,
} from "./ui.js";
import { kusdtCoinIconHtml } from "./kusdt-icons.js";
import { ENDPOINT_DEFAULTS, DEFAULT_MAINNET_INDEXER, DEFAULT_TRUSTED_NODE, getEndpoint, getEndpointOverride, setEndpoint } from "../shared/engine/endpoints.js";
import { tabTopHtml, bindTabTop, paintStatusDot } from "./dock.js";
import { kachatRegistry } from "./kachat-names.js";
import { KachatNamesService } from "../shared/engine/kachat-names/service.js";
import { connections, removeConnection } from "./approve.js";
import { backupPending, openAccountBackup } from "./account-backup.js";
import { showDeleteAccountSheet, kusdtNotCountedText } from "./delete-account.js";
import { kusdtUnitsOf } from "./kusdt.js";
import { IS_TESTNET, TESTNET_REST, switchNetwork } from "./net.js";
import { shownAccount, shownActiveAccount } from "./account-scope.js";

const BOOK_KEY = IS_TESTNET ? "nodeBookTestnet" : "nodeBook";

// iOS AppCurrency, same order and codes (the code is CoinGecko's vs_currency).
export const CURRENCIES = [
  ["US Dollar", "usd"], ["Euro", "eur"], ["British Pound", "gbp"], ["Japanese Yen", "jpy"],
  ["Chinese Yuan", "cny"], ["Australian Dollar", "aud"], ["Canadian Dollar", "cad"], ["Swiss Franc", "chf"],
  ["Hong Kong Dollar", "hkd"], ["Indian Rupee", "inr"], ["South Korean Won", "krw"], ["Singapore Dollar", "sgd"],
  ["Indonesian Rupiah", "idr"], ["New Zealand Dollar", "nzd"], ["Mexican Peso", "mxn"], ["Brazilian Real", "brl"],
  ["Russian Ruble", "rub"], ["Turkish Lira", "try"], ["South African Rand", "zar"], ["Bitcoin", "btc"],
];

const AUTO_LOCK_CHOICES = [[1, "1 minute"], [5, "5 minutes"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [240, "4 hours"]];
const DEFAULT_AUTO_LOCK = 15;

function currencyLabel(code) {
  const entry = CURRENCIES.find(([, c]) => c === code) || CURRENCIES[0];
  return `${entry[0]} (${entry[1].toUpperCase()})`;
}

function rowHtml(id, icon, label, value = "", danger = false) {
  return `
    <button class="list-row settings-row ${danger ? "danger-text" : ""}" id="${id}">
      <span class="settings-label">${icon}<span>${esc(label)}</span></span>
      <span class="settings-value">${value ? `<span class="muted">${esc(value)}</span>` : ""}${danger ? "" : ICONS.chevron}</span>
    </button>`;
}

/**
 * @param {object} opts
 * @param {Function} [opts.onBack]     where Back goes (not as a dock tab)
 * @param {boolean} [opts.appSettings]  the accounts screen's gear: no account-specific rows
 * @param {boolean} [opts.isDockTab]    the Settings tab: its toolbar and large title, no Back
 * @param {Function} [opts.onLogOut]    the Log Out row (the tab only)
 * @param {Function} [opts.onDelete]    Account > Delete Account (the tab only): gets the account's id
 *                                      and chatting address once the password confirms it
 * @param {Function} [opts.onDonate]    the Donate to K row (the tab only, mainnet)
 */
// --- the status dot (owner, 2026-12-10): on Settings only, graded by a timed check of the node -----
// green answered within a second, yellow slower or not synced (or still connecting), red no node.
// Checked when Settings shows, every 20 seconds while it does, and on a click of the dot.
const CONNECTION_CHECK_MS = 20_000;
let connectionTimer = null;
let checking = null;
function checkConnection() {
  checking ??= wallet.connectionHealth()
    .then((found) => { if (app.dataset.screen === "settings" && document.getElementById("tab-dot")) paintStatusDot(found); })
    .finally(() => { checking = null; });
  return checking;
}
function watchConnection() {
  clearInterval(connectionTimer);
  checkConnection();
  connectionTimer = setInterval(() => {
    if (!document.getElementById("tab-dot")) { clearInterval(connectionTimer); connectionTimer = null; return; }
    checkConnection();
  }, CONNECTION_CHECK_MS);
}

export async function showSettings(opts) {
  const { onBack, appSettings = false, isDockTab = false, onLogOut = null, onDelete = null, onDonate = null } = opts;
  const back = () => showSettings(opts);
  render(`
    ${isDockTab ? tabTopHtml("Settings", { statusDot: true, backupBanner: true }) : navHeader({ title: appSettings ? "App Settings" : "Settings" })}
    <section class="screen settings ${isDockTab ? "settings-tab" : ""}">
      <div class="glass list">
        ${appSettings ? rowHtml("security", ICONS.lockShieldSmall, "Security") : rowHtml("account", PERSON_CIRCLE, "Account")}
        ${appSettings ? "" : rowHtml("sites", ICONS.safari, "Connected Sites")}
        ${rowHtml("appearance", ICONS.paintbrush, "Appearance")}
        ${rowHtml("advanced", GEARS_ICON, "Advanced Settings")}
        ${rowHtml("help", HELP_ICON, "Help & About")}
      </div>
      ${onDonate && !IS_TESTNET ? `<div class="glass list">${rowHtml("donate", HEART_ICON, "Donate to K")}</div>` : ""}
      ${onLogOut ? `<div class="glass list">
        <button class="list-row settings-row danger-text" id="logout">
          <span class="settings-label">${ICONS.logout}<span>Log Out</span></span>
        </button>
      </div>` : ""}
      ${appVersionLabel() ? `<p class="settings-version">${esc(appVersionLabel())}</p>` : ""}
    </section>`, "settings");
  if (isDockTab) { bindTabTop({ onDot: checkConnection }); watchConnection(); } else $("#back").onclick = onBack;
  const on = (id, fn) => { const row = $(`#${id}`); if (row) row.onclick = fn; };
  on("account", () => showAccountPage({ onBack: back, onDelete, onSwitch: onLogOut }));
  on("security", () => showSecurity({ onBack: back }));
  on("sites", () => showConnectedSites({ onBack: back }));
  on("appearance", () => showAppearance({ onBack: back }));
  on("advanced", () => showAdvanced({ onBack: back }));
  on("help", () => showHelpAndAbout({ onBack: back, appSettings }));
  on("donate", () => onDonate({ onClose: back }));
  on("logout", onLogOut);
}

/** Where Donate to K goes: @kdigitalfreedom's address (K iOS a512e744 SettingsView.donationAddress).
 *  Written here, never looked up by name: a name can lapse or be sold, and a donation must not follow it. */
export const K_DONATION_ADDRESS = "kaspa:qqu4esq4aw8n06dscadan6mx0y98w09wzpts6curehp4pwz0vdtc2wv0cxzsy";

const settingsIcon = (body) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
// person.crop.circle / gearshape.2 / heart
const PERSON_CIRCLE = settingsIcon('<circle cx="12" cy="12" r="9.2"/><circle cx="12" cy="10" r="3"/><path d="M6.6 18.2c1.3-2 3.2-3 5.4-3s4.1 1 5.4 3"/>');
const GEARS_ICON = settingsIcon('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>');
// person.2
const PEOPLE_ICON = settingsIcon('<circle cx="9" cy="8" r="3.4"/><path d="M2.8 19.5c.6-3.7 3-5.8 6.2-5.8s5.6 2.1 6.2 5.8"/><path d="M15.5 4.9a3.2 3.2 0 0 1 0 6.2M17.2 14.1c2.3.6 3.7 2.4 4.1 5.4"/>');
const HEART_ICON = settingsIcon('<path d="M12 20.2S3.5 15.4 3.5 9.3A4.6 4.6 0 0 1 12 6.8a4.6 4.6 0 0 1 8.5 2.5c0 6.1-8.5 10.9-8.5 10.9Z"/>');

// questionmark.circle
const HELP_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.2"/><path d="M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.3-2.5 3.8M12 17h.01"/></svg>';

/** Cold Storage left the extension on 2026-12-07 (owner): it lives in the K app, installed from here. */
export const COLD_STORAGE_APP_URL = "https://www.kdigitalfreedom.app/install/";

/** Settings > Help & About: the guides (.kachat names, and kUSDT, K-Desktop openKusdtGuide), then this
 *  account's created date, the version, links and licenses (K iOS a512e744 HelpAndAboutPage). */
async function showHelpAndAbout({ onBack, appSettings = false }) {
  const again = () => showHelpAndAbout({ onBack, appSettings });
  const view = appSettings ? null : await vault.readAccounts().catch(() => null);
  const account = view?.accounts.find((a) => a.id === shownAccount().id);
  const created = account?.createdAt
    ? new Date(account.createdAt).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
  render(`
    ${navHeader({ title: "Help & About" })}
    <section class="screen settings">
      <div class="section-header">Guides</div>
      <div class="glass list">
        <button class="list-row settings-row" id="kachat-guide"><span class="settings-label">${ICONS.at}<span>Usernames Guide</span></span>${ICONS.chevron}</button>
        <button class="list-row settings-row" id="kusdt-guide"><span class="settings-label">${kusdtCoinIconHtml(20)}<span>kUSDT Guide</span></span>${ICONS.chevron}</button>
      </div>
      <div class="section-header">About</div>
      <div class="glass list">
        ${created ? `<div class="list-row"><span>Created</span><span class="muted">${esc(created)}</span></div>` : ""}
        <div class="list-row"><span>Version</span><span class="muted">${esc(appVersionText())}</span></div>
        <a class="list-row" href="https://www.kdigitalfreedom.app" target="_blank" rel="noopener noreferrer"><span>Website</span><span class="muted">www.kdigitalfreedom.app</span></a>
        <a class="list-row" id="cold-storage-app" href="${COLD_STORAGE_APP_URL}" target="_blank" rel="noopener noreferrer"><span>Cold Storage is in the K app</span>${ICONS.chevron}</a>
        <a class="list-row" href="mailto:kaspasilver@gmail.com"><span>Support Email</span><span class="muted">kaspasilver@gmail.com</span></a>
        <a class="list-row" href="https://www.kdigitalfreedom.app/privacy/" target="_blank" rel="noopener noreferrer"><span>Privacy Policy</span>${ICONS.chevron}</a>
        <button class="list-row" id="licenses"><span>Open Source Licenses</span>${ICONS.chevron}</button>
      </div>
    </section>`, "settings");
  $("#back").onclick = onBack;
  $("#kusdt-guide").onclick = () => import("./kusdt-screens.js").then((m) => m.openKusdtGuide({ onBack: again }));
  $("#kachat-guide").onclick = () => import("./kachat-guide.js").then((m) => m.showKachatGuide({ onBack: again }));
  $("#licenses").onclick = () => showLicenses({ onBack: again });
}

/** View 12 or 24 Words, behind the wallet password (iOS unlockSeedPhrase's biometric gate). */
function gateSeedPhrase(onBack) {
  passwordGate({
    title: "12 or 24 Words",
    message: "Enter your wallet password to view your 12 or 24 words.",
    verify: (password) => vault.verifyPassword(password),
    onBack,
    onUnlocked: (password) => showSeedPhrase({ password, onBack }),
  });
}

// --- Account (K iOS a512e744 accountPage) ----------------------------------------------------

async function showAccountPage({ onBack, onDelete, onSwitch = null }) {
  const again = () => showAccountPage({ onBack, onDelete, onSwitch });
  const minutes = Number((await settings()).autoLockMinutes) || DEFAULT_AUTO_LOCK;
  render(`
    ${navHeader({ title: "Account" })}
    <section class="screen settings">
      <div class="glass list">${rowHtml("account-name", ICONS.pencil, "Account Name")}</div>
      ${onSwitch ? `<div class="glass list">${rowHtml("switch-account", PEOPLE_ICON, "Switch Account")}</div>` : ""}
      <div class="section-header">Back Up Account</div>
      <div class="glass list">
        ${backupPending() ? `<button class="list-row settings-row" id="complete">
          <span class="settings-label"><span class="warn-icon">${ICONS.warning}</span><span>Complete Your Backup</span></span>${ICONS.chevron}
        </button>` : ""}
        ${rowHtml("seed", ICONS.key, "View 12 or 24 Words")}
        ${rowHtml("account-kpub", ICONS.eye, "Extended Public Key")}
      </div>
      <div class="section-header">Security</div>
      <div class="glass list">
        ${rowHtml("autolock", ICONS.lockShieldSmall, "Auto-Lock", autoLockLabel(minutes))}
        ${rowHtml("password", ICONS.pencil, "Change Password")}
      </div>
      <p class="form-footer">${AUTO_LOCK_FOOTER}</p>
      ${onDelete ? `<div class="glass list">
        <button class="list-row settings-row danger-text" id="delete-account">
          <span class="settings-label">${ICONS.trash}<span>Delete Account</span></span>
        </button>
      </div>` : ""}
    </section>`, "settings");
  $("#back").onclick = onBack;
  $("#account-name").onclick = () => showAccountName({ onBack: again });
  // the accounts screen, where another account is picked or one added (K iOS 345a03c3, audit 2026-12-03
  // M11: Settings > Account has Switch Account everywhere; here it's where Log Out goes too)
  const switcher = $("#switch-account");
  if (switcher) switcher.onclick = onSwitch;
  const complete = $("#complete");
  if (complete) complete.onclick = () => openAccountBackup({ onClose: again });
  $("#seed").onclick = () => gateSeedPhrase(again);
  // the account's kpub, to watch it elsewhere (K iOS 5.6 f17b8a63)
  $("#account-kpub").onclick = async () => {
    const account = await thisAccount();
    if (account) showAccountKpub({ accountId: account.id, onBack: again });
  };
  $("#autolock").onclick = () => showAutoLockPicker({ current: minutes, onBack: again });
  $("#password").onclick = () => showChangePassword({ onBack: again });
  const remove = $("#delete-account");
  if (remove) remove.onclick = () => confirmDeleteAccount({ onBack: again, onDelete });
}

// The account-specific pages act on the account this window shows (account-scope.js), not on
// whichever account another window made active since: that one is refused.
/** The shown account, still active, from a fresh read of the vault; null (and a toast) when not. */
async function thisAccount() {
  try {
    return shownActiveAccount(await vault.readAccounts());
  } catch (error) {
    toast(error.message);
    return null;
  }
}

// --- Account Name (iOS AccountNamePage) -----------------------------------------------------

async function showAccountName({ onBack }) {
  const account = await thisAccount();
  if (!account) return;
  render(`
    ${navHeader({ title: "Account Name" })}
    <section class="screen settings">
      <form id="name-form" class="glass list">
        <input id="name" class="list-input" value="${esc(account.name)}" placeholder="Account name" maxlength="40" autocomplete="off" aria-label="Account name" />
      </form>
    </section>`, "settings");
  const input = $("#name");
  // saved when you leave the page, as on iOS
  const save = async () => {
    const name = input.value.trim();
    if (name && name !== account.name) await vault.renameAccount(account.id, name).catch(() => {});
  };
  $("#back").onclick = async () => { await save(); onBack(); };
  $("#name-form").onsubmit = async (event) => { event.preventDefault(); await save(); onBack(); };
  input.focus();
  input.select();
}

// --- Delete Account (KaPay iOS 99ab88a) -------------------------------------------------------

async function confirmDeleteAccount({ onBack, onDelete }) {
  const account = await thisAccount();
  if (!account) return;
  const main = shownAccount().address || (await wallet.cachedAddresses(account.id))?.main || null;
  showDeleteAccountSheet({
    confirmSubtitle: "Removes this account and its data from this browser.",
    notBackedUp: backupPending(),
    total: wallet.accountTotalSompi(account.id, main),
    kusdtNote: kusdtNotCountedText(main, kusdtUnitsOf(account.id)),
    onBackUp: () => openAccountBackup({ onClose: onBack }),
    onViewSeed: () => gateSeedPhrase(onBack),
    // iOS asks Face ID: "Confirm deleting this account"
    onConfirm: () => passwordGate({
      title: "Delete Account",
      message: "Enter your wallet password to confirm deleting this account.",
      verify: (password) => vault.verifyPassword(password),
      onBack,
      // the account shown is the one deleted, and only while it is still the active one
      onUnlocked: async () => {
        if ((await thisAccount())?.id !== account.id) { onBack(); return; }
        onDelete(account.id, main);
      },
    }),
  });
}

// --- Appearance ---------------------------------------------------------------------------

async function showAppearance({ onBack }) {
  const current = (await settings()).currency || "usd";
  render(`
    ${navHeader({ title: "Appearance" })}
    <section class="screen settings">
      <div class="glass list">
        ${rowHtml("theme", "", "Theme", themeLabel())}
      </div>
      <p class="form-footer">System follows your computer's light or dark setting.</p>
      <div class="glass list">
        ${rowHtml("currency", "", "Currency", currencyLabel(current))}
      </div>
      <p class="form-footer">Used for the value shown beside amounts. Prices come from CoinGecko.</p>
    </section>`, "settings");
  $("#back").onclick = onBack;
  $("#theme").onclick = () => showThemePicker({ onBack: () => showAppearance({ onBack }) });
  $("#currency").onclick = () => showCurrencyPicker({ current, onBack: () => showAppearance({ onBack }) });
}

/** Theme (K iOS 63daa3ed AppAppearance): System, Light or Dark. A pick repaints at once, this page too. */
function showThemePicker({ onBack }) {
  const current = themePreference();
  render(`
    ${navHeader({ title: "Theme" })}
    <section class="screen settings">
      <div class="glass list" role="radiogroup" aria-label="Theme">
        ${THEMES.map(([id, name]) => `
          <button class="list-row" role="radio" data-theme-choice="${id}" aria-checked="${id === current}">
            <span>${esc(name)}</span>${id === current ? `<span class="accent">${ICONS.checkmark}</span>` : ""}
          </button>`).join("")}
      </div>
    </section>`, "settings");
  $("#back").onclick = onBack;
  for (const row of app.querySelectorAll("[data-theme-choice]")) {
    row.onclick = () => {
      setThemePreference(row.dataset.themeChoice);
      onBack();
    };
  }
}

function showCurrencyPicker({ current, onBack }) {
  render(`
    ${navHeader({ title: "Currency" })}
    <section class="screen settings">
      <div class="glass list" role="radiogroup" aria-label="Currency">
        ${CURRENCIES.map(([name, code]) => `
          <button class="list-row" role="radio" data-code="${code}" aria-checked="${code === current}">
            <span>${esc(name)} (${code.toUpperCase()})</span>${code === current ? `<span class="accent">${ICONS.checkmark}</span>` : ""}
          </button>`).join("")}
      </div>
    </section>`, "settings");
  $("#back").onclick = onBack;
  for (const row of app.querySelectorAll("[data-code]")) {
    row.onclick = async () => {
      await saveSettings({ currency: row.dataset.code });
      onBack();
    };
  }
}

// --- Security -----------------------------------------------------------------------------

const AUTO_LOCK_FOOTER = "K locks itself after this long without use, and whenever the browser closes. Your 12 or 24 words and private keys always ask for the wallet password.";
const autoLockLabel = (minutes) => (AUTO_LOCK_CHOICES.find(([m]) => m === minutes) || [0, `${minutes} minutes`])[1];

/** The accounts screen's Security (its App Settings); signed in, these are on the Account page. */
async function showSecurity({ onBack }) {
  const minutes = Number((await settings()).autoLockMinutes) || DEFAULT_AUTO_LOCK;
  const unlocked = (await vault.hasVault()) && (await vault.isUnlocked());
  render(`
    ${navHeader({ title: "Security" })}
    <section class="screen settings">
      <div class="glass list">
        ${rowHtml("autolock", "", "Auto-Lock", autoLockLabel(minutes))}
        ${unlocked ? rowHtml("password", "", "Change Password") : ""}
      </div>
      <p class="form-footer">${AUTO_LOCK_FOOTER}</p>
    </section>`, "settings");
  $("#back").onclick = onBack;
  const again = () => showSecurity({ onBack });
  $("#autolock").onclick = () => showAutoLockPicker({ current: minutes, onBack: again });
  const password = $("#password");
  if (password) password.onclick = () => showChangePassword({ onBack: again });
}

function showAutoLockPicker({ current, onBack }) {
  render(`
    ${navHeader({ title: "Auto-Lock" })}
    <section class="screen settings">
      <div class="glass list" role="radiogroup" aria-label="Auto-Lock">
        ${AUTO_LOCK_CHOICES.map(([value, text]) => `
          <button class="list-row" role="radio" data-minutes="${value}" aria-checked="${value === current}">
            <span>${esc(text)}</span>${value === current ? `<span class="accent">${ICONS.checkmark}</span>` : ""}
          </button>`).join("")}
      </div>
    </section>`, "settings");
  $("#back").onclick = onBack;
  for (const row of app.querySelectorAll("[data-minutes]")) {
    row.onclick = async () => {
      await saveSettings({ autoLockMinutes: Number(row.dataset.minutes) });
      tellBackground({ type: "activity" }); // re-arms the alarm with the new length
      onBack();
    };
  }
}

function showChangePassword({ onBack }) {
  render(`
    ${navHeader({ title: "Change Password" })}
    <section class="screen">
      <form id="form" class="stack">
        <input id="current" type="password" autocomplete="current-password" placeholder="Current password" aria-label="Current password" autofocus />
        <input id="next" type="password" autocomplete="new-password" placeholder="New password (at least ${vault.MIN_PASSWORD_LENGTH} characters)" aria-label="New password" />
        <input id="next2" type="password" autocomplete="new-password" placeholder="Re-enter new password" aria-label="Re-enter new password" />
        <p class="muted small">The new password unlocks this wallet in this browser from now on. Your 12 or 24 words are re-encrypted with it.</p>
        <p class="error" id="error"></p>
        <button type="submit" id="save">Change Password</button>
      </form>
    </section>`, "settings");
  $("#back").onclick = onBack;
  $("#form").onsubmit = async (event) => {
    event.preventDefault();
    const error = $("#error");
    error.textContent = "";
    const next = $("#next").value;
    if (next.length < vault.MIN_PASSWORD_LENGTH) { error.textContent = `Use at least ${vault.MIN_PASSWORD_LENGTH} characters.`; return; }
    if (next !== $("#next2").value) { error.textContent = "The passwords don't match."; return; }
    const button = $("#save");
    button.disabled = true;
    button.innerHTML = '<span class="spinner"></span> Encrypting…';
    try {
      await vault.changePassword($("#current").value, next);
      toast("Password changed.");
      onBack();
    } catch (err) {
      error.textContent = err.message;
      button.disabled = false;
      button.textContent = "Change Password";
    }
  };
}

// --- Advanced -----------------------------------------------------------------------------

// K iOS AdvancedSettingsPage (a512e744): Connection Settings, Kaspa Explorer, then the Testnet toggle.
// iOS applies a switch on the next launch; the extension reloads its pages straight away (every open
// window follows).
function showAdvanced({ onBack }) {
  const explorer = wallet.EXPLORERS[wallet.currentExplorer()].name;
  render(`
    ${navHeader({ title: "Advanced Settings" })}
    <section class="screen settings">
      <div class="glass list">
        ${rowHtml("connection-settings", ICONS.antenna, "Connection Settings")}
        ${rowHtml("explorer", ICONS.safari, "Kaspa Explorer", IS_TESTNET ? "tn10.kaspa.stream" : explorer)}
      </div>
      <div class="glass list">
        <button class="list-row settings-row" id="testnet" role="switch" aria-checked="${IS_TESTNET}">
          <span class="settings-label"><span class="testnet-icon">${TESTTUBE}</span><span>Testnet</span></span>
          <span class="toggle testnet-toggle ${IS_TESTNET ? "on" : ""}"></span>
        </button>
        ${IS_TESTNET ? `
          <a class="list-row settings-row" href="${FAUCET_URL}" target="_blank" rel="noopener noreferrer">
            <span class="settings-label"><span class="testnet-icon">${DROP}</span><span>TN10 Faucet</span></span>
            <span class="settings-value">${ICONS.chevron}</span>
          </a>` : ""}
      </div>
      ${IS_TESTNET ? '<p class="form-footer">Free testnet-10 coins for trying things out.</p>' : ""}
    </section>`, "settings");
  $("#back").onclick = onBack;
  const again = () => showAdvanced({ onBack });
  $("#connection-settings").onclick = () => showConnectionSettings({ onBack: again });
  $("#explorer").onclick = () => showExplorerPicker({ onBack: again });
  $("#testnet").onclick = async () => {
    const next = IS_TESTNET ? "mainnet" : "testnet";
    await switchNetwork(next);
    await wallet.disconnect();
    // Back on this page after the reload: the dock and toolbar show the new network.
    location.reload();
  };
}

// SF Symbol drop.fill
const DROP = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5c3.5 4.4 6.5 8.2 6.5 11.7a6.5 6.5 0 0 1-13 0C5.5 10.7 8.5 6.9 12 2.5z" fill="currentColor"/></svg>';
// SF Symbol testtube.2
const TESTTUBE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3v13.5a2.5 2.5 0 0 0 5 0V3M6 3h7M8.5 10h3"/><path d="M15 6v10.5a2.5 2.5 0 0 0 5 0V6M14 6h7M16.5 12h3"/></svg>';

function showExplorerPicker({ onBack }) {
  const current = wallet.currentExplorer();
  render(`
    ${navHeader({ title: "Kaspa Explorer" })}
    <section class="screen settings">
      <div class="section-header">Explorer</div>
      <div class="glass list" role="radiogroup" aria-label="Explorer">
        ${Object.entries(wallet.EXPLORERS).map(([id, entry]) => `
          <button class="list-row" role="radio" data-explorer="${id}" aria-checked="${id === current}">
            <span>${esc(entry.name)}</span>${id === current ? `<span class="accent">${ICONS.checkmark}</span>` : ""}
          </button>`).join("")}
      </div>
      <p class="form-footer">Used to build "view transaction" links throughout the app. K Explorer opens on K's website, desktop.kachat.app.</p>
    </section>`, "settings");
  $("#back").onclick = onBack;
  for (const row of app.querySelectorAll("[data-explorer]")) {
    row.onclick = async () => {
      wallet.useExplorer(row.dataset.explorer);
      await saveSettings({ explorer: row.dataset.explorer });
      onBack();
    };
  }
}

/** "wss://host[:port][/path]" or "host:port" (made wss://). Null when it is neither. */
function normalizeNodeAddress(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  if (/^ws:\/\//i.test(text)) return { error: "Use wss. Unencrypted connections are not supported." };
  const candidate = /^wss:\/\//i.test(text) ? text : /^[a-z0-9.-]+:\d{2,5}(\/.*)?$/i.test(text) ? `wss://${text}` : null;
  if (!candidate) return { error: "Enter as host:port or wss://host" };
  try {
    const url = new URL(candidate);
    if (url.protocol !== "wss:" || !url.hostname) return { error: "Enter as host:port or wss://host" };
    return { value: candidate.replace(/\/+$/, "") };
  } catch {
    return { error: "Enter as host:port or wss://host" };
  }
}

/** "https://host" (https:// is added when left off). */
function normalizeHttpsUrl(raw, fallback) {
  const text = String(raw || "").trim();
  if (!text) return { value: fallback };
  if (/^http:\/\//i.test(text)) return { error: "Use https. Unencrypted connections are not supported." };
  const candidate = /^https:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "https:") return { error: "Use https. Unencrypted connections are not supported." };
    return { value: candidate.replace(/\/+$/, "") };
  } catch {
    return { error: "Enter a valid https:// address." };
  }
}

// iOS ConnectionSettingsView, wallet-only, as cards since KaPay iOS e188209: Node, Domains and
// Explorer (iOS's Push and Trestly cards have no counterpart here), each opening its own screen with
// the old tab's fields. As on iOS, picking a node applies at once (Node has no Save), the IP Address
// Book saves as you edit it, and Save stores a screen's URL fields and goes back.
const CONNECTION_TABS = [["node", "Node"], ["domains", "Domains"], ["explorer", "Explorer"]];
const HTTPS_REQUIRED = "Use https. Unencrypted connections are not supported.";
let connectionTab = "node";

// server.rack / at / safari
const CONNECTION_CARD_ICONS = {
  node: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4" width="17" height="6.5" rx="1.6"/><rect x="3.5" y="13.5" width="17" height="6.5" rx="1.6"/><path d="M7 7.3h.01M7 16.8h.01M11 7.3h5M11 16.8h5"/></svg>',
  domains: ICONS.at,
  explorer: ICONS.safari,
};

/** A connection card's one-line summary (iOS): the node in use, or the host a URL points at. */
async function connectionSummary(id) {
  const host = (url) => { try { return new URL(url).host || "Not set"; } catch { return "Not set"; } };
  if (id === "node") {
    const pinned = getEndpoint("trustedNode");
    if (!pinned) return "Automatic Scan";
    if (pinned === DEFAULT_TRUSTED_NODE) return "Default (Recommended)";
    const book = (await settings())[BOOK_KEY];
    return (Array.isArray(book) ? book : []).find((entry) => entry.address === pinned)?.label || pinned;
  }
  if (id === "domains") return getEndpoint("kachatNamesIndexer") ? host(getEndpoint("kachatNamesIndexer")) : "Not set";
  return host(getEndpoint("kaspaApi"));
}

/** Connection Settings: a card per part (iOS e188209), each opening its screen. */
async function showConnectionSettings({ onBack }) {
  const again = () => showConnectionSettings({ onBack });
  const summaries = await Promise.all(CONNECTION_TABS.map(([id]) => connectionSummary(id).catch(() => "")));
  render(`
    ${navHeader({ title: "Connection Settings" })}
    <section class="screen settings">
      <div class="conn-cards">
        ${CONNECTION_TABS.map(([id, title], i) => `
          <button class="conn-card" data-conn="${id}">
            <span class="conn-card-icon">${CONNECTION_CARD_ICONS[id]}</span>
            <span class="conn-card-text"><span class="conn-card-title">${esc(title)}</span><span class="conn-card-summary">${esc(summaries[i] || "")}</span></span>
            ${ICONS.chevron}
          </button>`).join("")}
      </div>
    </section>`, "settings");
  $("#back").onclick = onBack;
  for (const card of app.querySelectorAll("[data-conn]")) {
    card.onclick = () => { connectionTab = card.dataset.conn; showConnectionSection({ onBack: again }); };
  }
}

/** One card's screen: Node, Domains or Explorer (`connectionTab`). */
async function showConnectionSection({ onBack }) {
  // Each network keeps its own address book (iOS ConnectionProfile.savedNodeAddresses).
  const book = (await settings())[BOOK_KEY];
  const draft = {
    book: Array.isArray(book) ? book : [],
    restApi: getEndpointOverride("kaspaApi"),
    // the .kachat names indexer (iOS 59593af, Connection > Domains); blank = the network's default
    kachatIndexer: getEndpointOverride("kachatNamesIndexer"),
    // Trestly's kUSDT API (K-Desktop Connection Settings, KaPay iOS 3d126db trestlyAPIURL)
    trestlyApi: getEndpointOverride("trestlyApi"),
    bookLabel: "",
    bookAddress: "",
    bookError: "",
    nodeError: "",
    error: "",
  };

  const nodeChoices = () => {
    const pinned = getEndpoint("trustedNode");
    // testnet has a default node of its own, and scanning is the other choice (K iOS 5.6 c0c4ee64)
    const list = DEFAULT_TRUSTED_NODE ? [[DEFAULT_TRUSTED_NODE, "Default (Recommended)"], ["", "Automatic Scan"]] : [["", "Default (Recommended)"]];
    for (const entry of draft.book) list.push([entry.address, entry.label || entry.address]);
    if (pinned && !list.some(([address]) => address === pinned)) list.push([pinned, pinned]);
    return list;
  };

  const nodeTab = () => {
    const pinned = getEndpoint("trustedNode");
    return `
      <div class="form-section">
        <div class="form-header">Kaspa Node</div>
        <div class="form-card">
          <label class="form-row between picker-row">
            <span>Kaspa Node</span>
            <span class="menu-picker">
              <select id="node-choice" aria-label="Kaspa Node">
                ${nodeChoices().map(([address, label]) => `<option value="${esc(address)}" ${address === pinned ? "selected" : ""}>${esc(label)}</option>`).join("")}
              </select>
              ${ICONS.chevronUpDown}
            </span>
          </label>
          ${draft.nodeError ? `<div class="form-row error-text small">${esc(draft.nodeError)}</div>` : ""}
          ${pinned ? '<div class="form-row"><span class="accent small">Connected only to this node</span></div>' : ""}
        </div>
        <div class="form-footer">${DEFAULT_TRUSTED_NODE ? "Automatic Scan" : "Default"} finds a public Kaspa node for you and comes back to the last one that answered. Choosing a specific node connects only to it, without falling back to others. Doesn't affect the usernames or explorer on the other tabs. Add custom addresses to the IP Address Book below to select them here.</div>
      </div>

      <div class="form-section">
        <div class="form-header">IP Address Book</div>
        <div class="form-card">
          <div class="form-row"><input id="book-label" class="plain-input" value="${esc(draft.bookLabel)}" placeholder="Label (optional)" autocomplete="off" /></div>
          <div class="form-row">
            <input id="book-address" class="plain-input mono" value="${esc(draft.bookAddress)}" placeholder="host:port or wss://host" autocomplete="off" spellcheck="false" />
            <button class="icon plain accent" id="book-add" aria-label="Add address" ${draft.bookAddress.trim() ? "" : "disabled"}>${ICONS.plusCircleSmall}</button>
          </div>
          ${draft.bookError ? `<div class="form-row error-text small">${esc(draft.bookError)}</div>` : ""}
          ${draft.book.length ? draft.book.map((entry, i) => `
            <div class="form-row between">
              <button class="plain-button stack-tight" data-copy="${i}" title="Copy">
                ${entry.label ? `<span>${esc(entry.label)}</span><span class="mono tiny muted">${esc(entry.address)}</span>` : `<span class="mono small">${esc(entry.address)}</span>`}
              </button>
              <button class="icon plain danger-text" data-remove="${i}" aria-label="Delete saved address">${ICONS.trash}</button>
            </div>`).join("") : '<div class="form-row muted"><i>No saved addresses</i></div>'}
        </div>
        <div class="form-footer">Save your own node addresses here, then pick one under Kaspa Node above. Tap an address to copy it. A browser reaches nodes over wRPC (wss://).</div>
      </div>`;
  };

  // Where .kachat names are read from right now (iOS kachatSourceLabel): the indexer while it
  // serves this network's registry and keeps up, else the chain.
  const kachatSourceHtml = () => {
    const reg = kachatRegistry();
    if (!reg || !KachatNamesService.isLaunched) return '<span class="muted">Not live on this network</span>';
    const source = reg.source;
    if (source?.kind === "indexer") {
      let host = source.base;
      try { host = new URL(source.base).host; } catch { /* the base as it is */ }
      return `<span class="settings-source"><span class="muted">Indexer</span><span class="muted tiny">${esc(host)}</span></span>`;
    }
    if (source?.kind === "chain") return '<span class="settings-source"><span class="muted">The chain</span><span class="muted tiny">Indexer not usable right now</span></span>';
    if (reg.isRefreshing) return '<span class="spinner small-spin"></span>';
    return `<span class="muted">${reg.lastError == null ? "Checking..." : "Couldn't check"}</span>`;
  };
  let sourceChecked = false;
  const checkSource = () => {
    const reg = kachatRegistry();
    if (sourceChecked || !reg) return;
    sourceChecked = true;
    reg.refreshIfStale().catch(() => {}).finally(() => {
      if (connectionTab === "domains" && app.querySelector("#kachat-source")) $("#kachat-source").innerHTML = kachatSourceHtml();
    });
  };
  const indexerDefault = ENDPOINT_DEFAULTS.kachatNamesIndexer;

  const domainsTab = () => `
    <div class="form-section">
      <div class="form-header">.kachat Names</div>
      <div class="form-card">
        <div class="form-row stack-tight"><span class="muted small">.kachat Indexer URL</span>
          <input id="kachat-indexer" class="plain-input mono" value="${esc(draft.kachatIndexer)}" placeholder="${esc(indexerDefault || DEFAULT_MAINNET_INDEXER)}" autocomplete="off" spellcheck="false" />
          <span class="error-text small" id="kachat-indexer-error">${/^http:\/\//i.test(draft.kachatIndexer.trim()) ? HTTPS_REQUIRED : ""}</span>
        </div>
        <div class="form-row between"><span>Reading names from</span><span id="kachat-source">${kachatSourceHtml()}</span></div>
      </div>
      <div class="form-footer">Usernames are looked up here everywhere you can type an address. Leave the indexer blank for ${indexerDefault ? "KaChat's own" : "none (Testnet has no default indexer)"}, or enter one you run yourself. If it can't be reached, serves a different registry or falls behind the network, names are read straight from the chain instead, which is slower. Buying, selling and claiming always re-check the chain.</div>
    </div>
`;

  const explorerTab = () => `
    <div class="form-section">
      <div class="form-header">Kaspa Explorer API</div>
      <div class="form-card"><div class="form-row stack-tight"><span class="muted small">Kaspa REST API URL</span>
        <input id="rest" class="plain-input mono" value="${esc(draft.restApi)}" placeholder="${esc(IS_TESTNET ? TESTNET_REST : ENDPOINT_DEFAULTS.kaspaApi)}" autocomplete="off" spellcheck="false" />
        <span class="error-text small" id="rest-error">${/^http:\/\//i.test(draft.restApi.trim()) ? HTTPS_REQUIRED : ""}</span>
      </div></div>
      <div class="form-footer">REST API for transaction history and balance lookups</div>
    </div>
    <div class="form-section">
      <div class="form-header">kUSDT</div>
      <div class="form-card"><div class="form-row stack-tight"><span class="muted small">Trestly API URL</span>
        <input id="trestly" class="plain-input mono" value="${esc(draft.trestlyApi)}" placeholder="${esc(ENDPOINT_DEFAULTS.trestlyApi)}" autocomplete="off" spellcheck="false" />
        <span class="error-text small" id="trestly-error">${/^http:\/\//i.test(draft.trestlyApi.trim()) ? HTTPS_REQUIRED : ""}</span>
      </div></div>
      <div class="form-footer">Where your kUSDT balances are read. Every coin it lists is checked on a Kaspa node before it counts.</div>
    </div>`;

  const paint = () => {
    const scroll = app.querySelector(".form")?.scrollTop || 0;
    render(`
      <header class="navbar form-bar">
        <button class="nav-back" id="back" aria-label="Back">${ICONS.back}<span>Back</span></button>
        <div class="nav-title">${esc(CONNECTION_TABS.find(([id]) => id === connectionTab)?.[1] || "Connection Settings")}</div>
        ${connectionTab === "node" ? "<span></span>" : '<button class="bar-text strong" id="save">Save</button>'}
      </header>
      <section class="form">
        ${connectionTab === "node" ? nodeTab() : connectionTab === "domains" ? domainsTab() : explorerTab()}
        ${draft.error ? `<div class="form-section"><div class="form-card"><div class="form-row error-text">${esc(draft.error)}</div></div></div>` : ""}
      </section>`, "settings");
    const form = app.querySelector(".form");
    if (form) form.scrollTop = scroll;

    $("#back").onclick = onBack;

    const nodeChoice = $("#node-choice");
    if (nodeChoice) nodeChoice.onchange = async () => {
      const value = nodeChoice.value;
      if (value === getEndpoint("trustedNode")) return;
      setEndpoint("trustedNode", value);
      await wallet.disconnect();
      toast(value ? "Node updated." : "Default node connection enabled.");
      draft.nodeError = "";
      paint();
    };

    const label = $("#book-label");
    if (label) label.oninput = () => { draft.bookLabel = label.value; };
    const address = $("#book-address");
    if (address) address.oninput = () => {
      draft.bookAddress = address.value;
      draft.bookError = "";
      $("#book-add").disabled = !address.value.trim();
    };
    const add = $("#book-add");
    if (add) add.onclick = async () => {
      const parsed = normalizeNodeAddress(draft.bookAddress);
      if (!parsed || parsed.error) { draft.bookError = parsed?.error || "Enter as host:port or wss://host"; paint(); return; }
      if (!draft.book.some((entry) => entry.address === parsed.value)) draft.book.push({ label: draft.bookLabel.trim(), address: parsed.value });
      await saveSettings({ [BOOK_KEY]: draft.book });
      draft.bookLabel = "";
      draft.bookAddress = "";
      draft.bookError = "";
      paint();
    };
    for (const button of app.querySelectorAll("[data-copy]")) {
      button.onclick = () => copyText(draft.book[Number(button.dataset.copy)].address, "Node address");
    }
    for (const button of app.querySelectorAll("[data-remove]")) {
      button.onclick = async () => {
        // Removing the pinned node's entry keeps the pin; the picker then shows it as a custom
        // address (iOS deleteSavedNodeAddress).
        const [removed] = draft.book.splice(Number(button.dataset.remove), 1);
        await saveSettings({ [BOOK_KEY]: draft.book });
        toast(removed?.address === getEndpoint("trustedNode") ? "Removed from address book. Still connected to this node." : "Address removed.");
        paint();
      };
    }

    if (connectionTab === "domains") checkSource();
    const indexer = $("#kachat-indexer");
    if (indexer) indexer.oninput = () => {
      draft.kachatIndexer = indexer.value;
      $("#kachat-indexer-error").textContent = /^http:\/\//i.test(indexer.value.trim()) ? HTTPS_REQUIRED : "";
    };

    const rest = $("#rest");
    if (rest) rest.oninput = () => {
      draft.restApi = rest.value;
      $("#rest-error").textContent = /^http:\/\//i.test(rest.value.trim()) ? HTTPS_REQUIRED : "";
    };

    const trestly = $("#trestly");
    if (trestly) trestly.oninput = () => {
      draft.trestlyApi = trestly.value;
      $("#trestly-error").textContent = /^http:\/\//i.test(trestly.value.trim()) ? HTTPS_REQUIRED : "";
    };

    const save = $("#save");
    if (save) save.onclick = async () => {
      const defaultRest = IS_TESTNET ? TESTNET_REST : ENDPOINT_DEFAULTS.kaspaApi;
      const parsed = normalizeHttpsUrl(draft.restApi, defaultRest);
      if (parsed.error) { draft.error = parsed.error; toast(parsed.error); paint(); return; }
      // blank: the network's default indexer (none on Testnet)
      const indexerParsed = draft.kachatIndexer.trim() ? normalizeHttpsUrl(draft.kachatIndexer, "") : { value: "" };
      if (indexerParsed.error) { draft.error = indexerParsed.error; toast(indexerParsed.error); paint(); return; }
      const trestlyParsed = normalizeHttpsUrl(draft.trestlyApi, ENDPOINT_DEFAULTS.trestlyApi);
      if (trestlyParsed.error) { draft.error = trestlyParsed.error; toast(trestlyParsed.error); paint(); return; }
      // A REST API other than api.kaspa.org, or an indexer other than KaChat's, needs the browser's
      // permission to be reached. The request has to come straight from this click, before
      // anything else is awaited - one request for both.
      const origins = [];
      if (parsed.value !== defaultRest && parsed.value !== ENDPOINT_DEFAULTS.kaspaApi) origins.push(`${new URL(parsed.value).origin}/*`);
      if (indexerParsed.value && indexerParsed.value !== DEFAULT_MAINNET_INDEXER) origins.push(`${new URL(indexerParsed.value).origin}/*`);
      if (trestlyParsed.value !== ENDPOINT_DEFAULTS.trestlyApi) origins.push(`${new URL(trestlyParsed.value).origin}/*`);
      if (origins.length && ext?.permissions?.request) {
        let granted = false;
        try { granted = await ext.permissions.request({ origins }); } catch { granted = false; }
        if (!granted) { draft.error = "K needs your permission to reach that address."; paint(); return; }
      }
      const indexerChanged = (indexerParsed.value || ENDPOINT_DEFAULTS.kachatNamesIndexer) !== getEndpoint("kachatNamesIndexer");
      setEndpoint("kachatNamesIndexer", indexerParsed.value);
      // the registry picks its source again with the new indexer
      if (indexerChanged) kachatRegistry()?.refresh().catch(() => {});
      setEndpoint("kaspaApi", parsed.value);
      setEndpoint("trestlyApi", trestlyParsed.value === ENDPOINT_DEFAULTS.trestlyApi ? "" : trestlyParsed.value);
      // The background worker has no localStorage; it reads the REST API from here.
      await saveSettings({ [IS_TESTNET ? "restApiTestnet" : "restApi"]: parsed.value });
      toast("Settings saved.");
      onBack();
    };
  };
  paint();
}

// --- Connected Sites ------------------------------------------------------------------------

async function showConnectedSites({ onBack }) {
  const all = await connections();
  const entries = Object.entries(all).sort((a, b) => (b[1].connectedAt || 0) - (a[1].connectedAt || 0));
  render(`
    ${navHeader({ title: "Connected Sites" })}
    <section class="screen settings">
      <div class="glass list">
        ${entries.length ? entries.map(([origin, entry]) => `
          <div class="list-row">
            <span class="tx-meta"><span class="ellipsis">${esc(origin.replace(/^https:\/\//, ""))}</span><span class="muted tiny">${esc(entry.accountName || "")} · ${esc(wallet.shortAddress(entry.address))}</span></span>
            <button class="link-button small danger-text" data-origin="${esc(origin)}">Disconnect</button>
          </div>`).join("") : '<div class="list-row muted">No sites are connected.</div>'}
      </div>
      <p class="form-footer">A connected site can see that account's chatting address and balance, and can ask you to send Kaspa or sign a message - every request opens K for your approval.</p>
    </section>`, "settings");
  $("#back").onclick = onBack;
  for (const button of app.querySelectorAll("[data-origin]")) {
    button.onclick = async () => {
      await removeConnection(button.dataset.origin);
      toast("Disconnected.");
      showConnectedSites({ onBack });
    };
  }
}

// --- View 12 or 24 Words: iOS SeedPhraseView -------------------------------------------------

async function showSeedPhrase({ password, onBack }) {
  const account = await thisAccount();
  if (!account) { onBack(); return; }
  let secrets;
  try {
    secrets = await vault.revealSecrets(account.id, password);
  } catch (error) {
    toast(error.message);
    onBack();
    return;
  }
  const words = secrets.mnemonic.split(" ");
  let revealed = false;
  let hideTimer = null;
  const paint = () => {
    render(`
      ${navHeader({ title: "12 or 24 Words" })}
      <section class="screen">
        <div class="callout warn">
          <div class="callout-title">${ICONS.warning}<span>Security Warning</span></div>
          <p>Anyone with your 12 or 24 words can access your account. Never share them with anyone.</p>
          <p>Best practice is to write your 12 or 24 words down to back them up, and never store it online.</p>
        </div>
        ${secrets.passphrase ? `<p class="passphrase-note">${ICONS.key}<span>This wallet also uses a passphrase. You need it together with these words to restore it.</span></p>` : ""}
        ${revealed ? `
          <div class="seed-grid">${words.map((w, i) => `<div class="seed-word"><span class="n">${i + 1}.</span><span class="w">${esc(w)}</span></div>`).join("")}</div>
          ${secrets.passphrase ? `<div class="glass key-box"><div class="muted small">Passphrase</div><div class="mono">${esc(secrets.passphrase)}</div></div>` : ""}
          <button id="copy-seed" class="with-icon soft">${ICONS.copy}<span>Copy 12 or 24 Words</span></button>
          <button id="copy-key" class="with-icon soft">${ICONS.key}<span>Copy Private Key Hex</span></button>`
          : `<button class="reveal-box" id="reveal">${ICONS.eyeSlash}<span>Tap to reveal your 12 or 24 words</span></button>
`}
      </section>`, "seed");
    $("#back").onclick = () => { clearTimeout(hideTimer); onBack(); };
    const reveal = $("#reveal");
    if (reveal) reveal.onclick = () => {
      revealed = true;
      paint();
      // iOS hides the words again after 20 seconds (KaPay iOS 99ab88a). Only this screen is
      // repainted: another account's "seed" screen opened since then is left alone, so it never
      // shows these words.
      const shown = $(".seed-grid");
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => { revealed = false; if (shown?.isConnected) paint(); }, 20_000);
    };
    const copySeed = $("#copy-seed");
    // one per line with its place, "1. spirit" (K iOS 47463893 SeedPhrase.numbered, owner 2026-12-17); Import's
    // Paste leaves the numbers out again
    if (copySeed) copySeed.onclick = () => copySecret(words.map((word, i) => `${i + 1}. ${word}`).join("\n"), "Words copied. Clipboard will clear in 30s.");
    const copyKey = $("#copy-key");
    if (copyKey) copyKey.onclick = async () => {
      try {
        if ((await thisAccount())?.id !== account.id) return;
        copySecret(await wallet.privateKeyHex({ kind: "main", accountId: account.id }), "Private key hex copied. Clipboard will clear in 30s.");
      } catch {
        toast("Private key unavailable.");
      }
    };
  };
  paint();
}

// --- Open Source Licenses: iOS OpenSourceLicensesView --------------------------------------

const MIT = "Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the \"Software\"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.";
const ISC = "Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.";
const APACHE2 = "Licensed under the Apache License, Version 2.0 (the \"License\"); you may not use this file except in compliance with the License. You may obtain a copy of the License at\n\nhttp://www.apache.org/licenses/LICENSE-2.0\n\nUnless required by applicable law or agreed to in writing, software distributed under the License is distributed on an \"AS IS\" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.";

const LICENSES = [
  { name: "Rusty Kaspa (Kaspa WASM SDK)", license: "ISC", holder: "Copyright (c) Kaspa developers", text: ISC },
  { name: "node-qrcode", license: "MIT", holder: "Copyright (c) 2012 Ryan Day", text: MIT },
  { name: "jsQR", license: "Apache License 2.0", holder: "Copyright 2017 Cosmo Wolfe", text: APACHE2 },
];

export function showLicenses({ onBack }) {
  render(`
    ${navHeader({ title: "Open Source Licenses" })}
    <section class="screen licenses">
      <p class="muted">K is built with these open source libraries. Their authors ask that these notices travel with the app.</p>
      ${LICENSES.map((item) => `
        <div class="glass license-card">
          <div class="license-head"><span class="strong">${esc(item.name)}</span><span class="muted tiny">${esc(item.license)}</span></div>
          <div class="muted small">${esc(item.holder)}</div>
          <p class="license-text">${esc(item.text).replace(/\n/g, "<br />")}</p>
        </div>`).join("")}
    </section>`, "licenses");
  $("#back").onclick = onBack;
}
