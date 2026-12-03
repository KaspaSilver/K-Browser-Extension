// The bell's "expires in 3 days" and "expires tomorrow" rows (K iOS 5d9bb760, audit 2026-12-01 M9;
// K-Desktop d0adeed): when they're due comes from shared/engine/kachat-names/reminders.js, which
// leaves both out where they'd land on renewal opening (testnet's short clock). Pure, so
// tools/test-ios-46bde0ad-kusdt-bell.mjs runs it.

import { wantedReminders } from "../shared/engine/kachat-names/reminders.js";

const DAY_MS = 86_400_000;
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

/**
 * Which of the two is due at `now` (unix ms) for an active name: `{ id: "3days" | "1day", when }`, or
 * null. The later one wins. `when` is how long is really left, as the row is filed when the popup
 * next looks, not at the reminder's own time: "in 3 days", "in 2 days", "tomorrow", "today".
 */
export function dueExpiryReminder(info, params, now = Date.now()) {
  const wanted = wantedReminders([info], params);
  const at = (id) => wanted.find((r) => r.id.endsWith(`-${id}`))?.at ?? Infinity;
  const expiresAt = Number(info?.expiresAt);
  if (!(now < expiresAt)) return null;
  if (now >= at("1day")) return { id: "1day", when: sameDay(now, expiresAt) ? "today" : "tomorrow" };
  if (now >= at("3days")) return { id: "3days", when: `in ${Math.ceil((expiresAt - now) / DAY_MS)} days` };
  return null;
}
