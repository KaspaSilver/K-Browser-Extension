// Settings > Appearance > Theme (K iOS 63daa3ed AppAppearance, K-Desktop 43b153e; owner 2026-12-10: Light is
// back beside Dark, K was dark only from 2026-12-03 to 2026-12-10). System (the default) follows the computer,
// Light or Dark holds. The effective theme is `data-theme` on <html>; theme-light.css keys off it, Dark is the
// stylesheets as written. Kept in localStorage, read before the first screen is drawn.

import "./theme-light.css";

const THEME_KEY = "kachat.theme"; // iOS AppSettings.appearance
export const THEMES = [["system", "System"], ["light", "Light"], ["dark", "Dark"]];

const systemLight = () => {
  try { return globalThis.matchMedia?.("(prefers-color-scheme: light)")?.matches === true; } catch { return false; }
};

/** "system", "light" or "dark". */
export function themePreference() {
  let value = null;
  try { value = localStorage.getItem(THEME_KEY); } catch { /* the default */ }
  return THEMES.some(([id]) => id === value) ? value : "system";
}

/** "light" or "dark": what the preference comes to on this computer now. */
export function effectiveTheme(preference = themePreference()) {
  if (preference === "light" || preference === "dark") return preference;
  return systemLight() ? "light" : "dark";
}

export function applyTheme() {
  const root = globalThis.document?.documentElement;
  if (root) root.dataset.theme = effectiveTheme();
}

export function setThemePreference(preference) {
  const value = THEMES.some(([id]) => id === preference) ? preference : "system";
  try { localStorage.setItem(THEME_KEY, value); } catch { /* this time only */ }
  applyTheme();
}

export const themeLabel = (preference = themePreference()) => (THEMES.find(([id]) => id === preference) || THEMES[0])[1];

applyTheme();
// on System, the computer switching between light and dark repaints at once
try {
  globalThis.matchMedia?.("(prefers-color-scheme: light)")?.addEventListener?.("change", () => {
    if (themePreference() === "system") applyTheme();
  });
} catch { /* no live follow */ }
// a Theme picked in another K window (the popup and a full tab) shows here too (audit 2026-12-13 L2)
try {
  globalThis.addEventListener?.("storage", (event) => { if (event.key === THEME_KEY) applyTheme(); });
} catch { /* that window's pick shows on the next open */ }
