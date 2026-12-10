// K's version with its build, as K-Desktop shows it ("K 5.4 (385)"; owner 2026-11-30): the
// manifest's version and the commit count when built, on the unlock and welcome screens and in
// Settings > About. Run: node tools/test-version-label.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
let passed = 0;
function check(name, fn) { fn(); passed += 1; console.log(`ok - ${name}`); }

check("the build is the repo's commit count, written in at build time", () => {
  const vite = read("vite.config.mjs");
  assert.match(vite, /execFileSync\("git", \["rev-list", "--count", "HEAD"\]/);
  assert.match(vite, /define: \{ __K_BUILD__: JSON\.stringify\(buildNumber\(\)\) \},/);
  const version = read("src/version.js");
  assert.match(version, /return APP_BUILD \? `\$\{APP_VERSION\} \(\$\{APP_BUILD\}\)` : APP_VERSION;/);
  assert.match(version, /return text \? `K \$\{text\}` : "";/);
});

check("shown on the unlock screen, the welcome screen and About", () => {
  const onboarding = read("src/onboarding.js");
  const unlock = onboarding.slice(onboarding.indexOf("export function showUnlock"), onboarding.indexOf('</section>`, "unlock");'));
  assert.match(unlock, /\$\{appVersionLabel\(\) \? `<p class="onboard-version">\$\{esc\(appVersionLabel\(\)\)\}<\/p>` : ""\}/);
  assert.match(onboarding, /const appVersion = appVersionLabel\(\);/);
  assert.match(read("src/settings.js"), /<span>Version<\/span><span class="muted">\$\{esc\(appVersionText\(\)\)\}<\/span>/);
  assert.equal(JSON.parse(read("public/manifest.json")).version, "5.5.1");
});

console.log(`\n${passed} passed`);
