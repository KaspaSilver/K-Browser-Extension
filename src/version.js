// K's version as K-Desktop shows it ("K 5.4 (385)", K-Desktop vite.config.mjs appVersionLabel):
// the manifest's version and the build - here the number of commits in this repo when it was built
// (vite.config.mjs defines __K_BUILD__), so every update the extension gets counts one up. Shown on
// the unlock and welcome screens and in Settings > Help & About.
import { ext } from "./browser.js";

export const APP_VERSION = ext?.runtime?.getManifest?.().version || "";
// eslint-disable-next-line no-undef
export const APP_BUILD = typeof __K_BUILD__ === "number" && __K_BUILD__ > 0 ? __K_BUILD__ : null;

/** "5.4 (166)", or "5.4" when the build isn't known. */
export function appVersionText() {
  if (!APP_VERSION) return "";
  return APP_BUILD ? `${APP_VERSION} (${APP_BUILD})` : APP_VERSION;
}

/** "K 5.4 (166)" */
export function appVersionLabel() {
  const text = appVersionText();
  return text ? `K ${text}` : "";
}
