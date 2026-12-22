// The dock - KaPay iOS MainTabView's tab bar (AppTab.dock, iOS 64b5f53 / 723a1ee / 109721c /
// 040f91a): Notifications | Wallet | Usernames | Settings, Wallet the tab the wallet opens on after
// unlocking (iOS 59593af). Notifications took Portfolio's place when Portfolio left the extension
// (owner, 2026-12-13); it was the bell on the Wallet's toolbar before. Cold Storage is in the K app since 2026-12-07 (Help & About links it). There is no "+" any more: the Wallet tab's
// floating up/down arrow opens Send and Receive (iOS 6d4bf75 / 5bab351).
// Selected items take the accent, the rest the system grey; labels are 10 pt under 26 pt
// glyphs. Each tab keeps its own place: switching back returns to the screen you left there
// (iOS keeps every tab's NavigationStack alive). Tapping the tab you are on does nothing.
//
// Screens say whether they sit in a tab (the dock shows) or are a sheet / full-screen flow
// (it hides) by name: showsDock() lists the Wallet tab's screens; any screen named
// "notifications" or "kachat:..." belongs to those tabs, "settings" to Settings; the Contacts
// screens ("book:...") are the Wallet tab's (a card there). The tab ids stay as they were
// ("profile" is the Wallet tab).

import { esc, toast, onRender, copyChattingAddress } from "./ui.js";
import { backupBannerHtml, bindBackupBanner } from "./account-backup.js";

const ICON = {
  // bell, as the Wallet's toolbar drew it before Notifications had a tab
  notifications: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>',
  // iOS KachatTabIcon.domainsImage (574f3c5): a name tag - its point on the left, the hole it
  // hangs by - with an "@" on it
  kachat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M1.3 12L7.3 4.2H19.6a3 3 0 0 1 3 3v9.6a3 3 0 0 1-3 3H7.3z"/><circle cx="6.2" cy="12" r="1.3"/><text x="15.1" y="12.4" fill="currentColor" stroke="none" font-size="11.5" font-weight="800" font-family="ui-rounded, \'SF Pro Rounded\', system-ui, sans-serif" text-anchor="middle" dominant-baseline="central">@</text></svg>',
  // wallet.bifold, as KaPosts draws its Wallet tab (iOS adc1110)
  profile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5A2.5 2.5 0 0 1 6 5h11.5A1.5 1.5 0 0 1 19 6.5V8"/><path d="M3.5 7.5v10A2.5 2.5 0 0 0 6 20h12.5a1.5 1.5 0 0 0 1.5-1.5v-9A1.5 1.5 0 0 0 18.5 8H6a2.5 2.5 0 0 1-2.5-2.5"/><circle cx="16.3" cy="14" r=".6" fill="currentColor"/></svg>',
  // gearshape, as KaChat's Settings (iOS 59593af)
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
};

// iOS AppTab.dock: Wallet in the middle (owner's call, 2026-10-24), Settings last (2026-10-27).
const TABS = [["notifications", "Notifications"], ["profile", "Wallet"], ["kachat", "Usernames"], ["settings", "Settings"]];

const roots = {};
// Tabs showing a red dot (iOS 28d9d68): Notifications while something is unread, Wallet while a name expired.
const badges = new Set();
const last = {};
let current = "profile";
let enabled = false;
const profileScreens = new Set();

/** The Wallet tab's screens that keep the dock (the rest of its screens are sheets / flows). */
export function showsDock(...screens) { for (const s of screens) profileScreens.add(s); }

/** Each tab's first screen. */
export function registerTab(id, showRoot) { roots[id] = showRoot; }

/** Back to the screen the current tab is on (its remembered place, else its first screen) -
 *  for a flow opened over a tab, e.g. from the Wallet tab's Send and Receive. */
export function returnToTab() { (last[current] || roots[current])?.(); }

/** The dock appears once a wallet is open, and goes with it (lock, log out); it opens on Wallet
 *  (iOS AppTab.home, 59593af). */
export function enableDock(on) { enabled = on; if (!on) { for (const k of Object.keys(last)) delete last[k]; current = "profile"; } }

export function currentTab() { return current; }

/** Remember the screen now showing as this tab's place, so switching back returns to it. */
export function remember(thunk) { last[current] = thunk; }

/** Back to a tab's first screen (and forget where it was). */
export function resetTab(id) { delete last[id]; }

export function selectTab(id) {
  if (id === current || !roots[id]) return;
  current = id;
  (last[id] || roots[id])();
}

function belongsToTab(screen) {
  if (screen === "notifications") return "notifications";
  if (/^book:/.test(screen)) return "profile";
  if (/^kachat:/.test(screen)) return "kachat";
  if (screen === "settings") return "settings";
  if (profileScreens.has(screen)) return "profile";
  return null;
}

const dockEl = document.getElementById("dock");

/** Shows or hides a tab's red dot, at once if the dock is up. */
export function setBadge(id, on) {
  if (on === badges.has(id)) return;
  if (on) badges.add(id); else badges.delete(id);
  const item = dockEl?.querySelector(`[data-dock="${id}"]`);
  if (!item) return;
  item.querySelector(".dock-dot")?.remove();
  if (on) item.insertAdjacentHTML("beforeend", '<span class="dock-dot"></span>');
}

onRender((screen) => {
  const tab = enabled ? belongsToTab(screen) : null;
  const visible = Boolean(tab);
  if (visible) current = tab;
  document.body.classList.toggle("dock-on", visible);
  if (!dockEl) return;
  dockEl.hidden = !visible;
  if (!visible) return;
  dockEl.innerHTML = TABS.map(([id, label]) => `
    <button class="dock-item" data-dock="${id}" role="tab" aria-selected="${id === current}" aria-label="${esc(label)}">
      ${ICON[id]}<span>${esc(label)}</span>${badges.has(id) ? '<span class="dock-dot"></span>' : ""}
    </button>`).join("");
  for (const button of dockEl.querySelectorAll("[data-dock]")) button.onclick = () => selectTab(button.dataset.dock);
});

// --- the toolbar every tab's first screen shares (the chatting wallet's balance in the middle; the
// connection's status dot on Settings only) and its large title --------------------------------

// `chatting`: the address a click on the balance copies (K 5.6 c0c4ee64)
const status = { connection: "busy", balanceText: null, nodeUrl: "", chatting: null };

export function setStatus(patch) { Object.assign(status, patch); }

/** Lock, log out, delete or an account switch: no account's balance stays in the toolbar. */
export function resetStatus() { Object.assign(status, { connection: "busy", balanceText: null, nodeUrl: "", chatting: null }); health = null; }

/** The toolbar and the large title. Settings alone carries the connection's status dot and, while
 *  the backup is owed, the backup banner (owner, 2026-12-10: no other screen shows them). */
export function tabTopHtml(title, { rightHtml = "", statusDot = false, backupBanner = false } = {}) {
  // the last check's grade, else what the Wallet's connection says
  const cls = health ? (health.state === "good" ? "ok" : health.state === "bad" ? "bad" : "busy")
    : status.connection === "ok" ? "ok" : status.connection === "bad" ? "bad" : "busy";
  return `
    <header class="tab-toolbar">
      ${statusDot ? `<button class="dot-button" id="tab-dot" aria-label="${esc(dotLabel(cls))}" title="${esc(dotLabel(cls))}"><span class="dot ${cls}"></span></button>` : "<span></span>"}
      <button type="button" class="toolbar-balance" id="tab-balance" aria-label="Copy your Chatting Address"><img src="icons/kaspa-logo.png" alt="" /><span>${status.balanceText != null ? esc(status.balanceText) : "--"} KAS</span></button>
      <div class="toolbar-right">${rightHtml}</div>
    </header>
    ${backupBanner ? backupBannerHtml() : ""}
    <h1 class="large-tab-title">${esc(title)}</h1>`;
}

const dotLabel = (cls) => (cls === "ok" ? "Connected" : cls === "bad" ? "Not connected" : "Connecting");

/** What the status dot says when clicked: the node, and how long it took to answer. */
let health = null;
function healthText() {
  const where = (health?.url || status.nodeUrl || "").replace(/^wss?:\/\//, "");
  const ms = health?.latencyMs;
  const took = ms == null ? "" : ms < 1000 ? ` · ${ms} ms` : ` · ${(ms / 1000).toFixed(1)} s`;
  if (health?.state === "good") return `Connected to ${where}${took}`;
  if (health?.state === "slow") return `Slow connection to ${where}${took}`;
  if (health?.state === "bad" || status.connection === "bad") return "Can't reach a Kaspa node - retrying";
  if (status.connection === "ok") return `Connected to ${where}`;
  return "Connecting to the Kaspa network…";
}

/** The status dot as a check found it: green answered fast, yellow slow or still connecting, red none. */
export function paintStatusDot(next) {
  health = next;
  const button = document.getElementById("tab-dot");
  const dot = button?.querySelector(".dot");
  if (!dot) return;
  const cls = next?.state === "good" ? "ok" : next?.state === "bad" ? "bad" : "busy";
  dot.className = `dot ${cls}`;
  const label = next?.state === "slow" ? "Slow connection" : dotLabel(cls);
  button.setAttribute("aria-label", label);
  button.title = label;
}

export function bindTabTop({ onDot = null } = {}) {
  const dot = document.getElementById("tab-dot");
  if (dot) dot.onclick = () => { toast(healthText()); onDot?.(); };
  const balance = document.getElementById("tab-balance");
  if (balance) balance.onclick = () => copyChattingAddress(status.chatting);
  // the steps come back to this tab's first screen, the banner gone once they're finished
  bindBackupBanner(() => roots[current]?.());
}
