// How old the KAS price is (K iOS KasPriceModel.priceIsStale, StalePriceFiatGuard; audit 2026-12-10-5 M8). Past 15
// minutes no amount is typed in your currency: it would be sent at a price that has moved. One being typed goes back to
// the KAS it holds, the switch is off, "The price is out of date." shows, and the price is asked for again.
// No screen code, so tools/test-price-age.mjs runs it in node.

export const PRICE_STALE_MS = 15 * 60_000;
export const PRICE_STALE_TEXT = "The price is out of date.";
const RETRY_MS = 30_000;

/** `price`: { price, fetchedAt } or null. No price isn't an old one: there's no switch to use. */
export function priceIsStale(price, now = Date.now()) {
  if (!(price?.price > 0)) return false;
  const age = now - Number(price.fetchedAt || 0);
  // a clock set back must not make an old price look fresh
  return age >= PRICE_STALE_MS || age < -60_000;
}

/**
 * Keeps an amount entry (amount-state.js `field`) off an old price for as long as its screen is up.
 *   get() / set(price)   the screen's price
 *   refresh()            asks for it again -> the price, or the last one known
 *   onChange()           repaint
 *   alive()              the screen is still there; once it isn't, nothing more is asked
 * `watch()` when a price lands; `backToKas()` before a key or the switch, since a computer that slept wakes with its
 * timers late: true when the entry was in your currency and is in KAS now.
 */
export function createPriceGuard({ field, get, set, refresh, onChange, alive, now = Date.now, later = setTimeout, stop = clearTimeout }) {
  let timer = null;
  let asking = false;
  const stale = () => priceIsStale(get(), now());
  const backToKas = () => {
    if (!field.fiat || !stale()) return false;
    field.toggle(get().price); // the KAS it holds, exactly
    return true;
  };
  const ask = async () => {
    if (asking || !alive()) return;
    asking = true;
    let fresh = null;
    try { fresh = await refresh(); } catch { /* asked again below */ }
    asking = false;
    if (!alive()) return;
    if (fresh?.price > 0) set(fresh);
    watch({ asked: true });
  };
  function watch({ asked = false } = {}) {
    stop(timer);
    if (!alive() || !(get()?.price > 0)) return;
    backToKas();
    onChange();
    if (!stale()) timer = later(() => watch(), Math.max(1000, PRICE_STALE_MS - (now() - Number(get().fetchedAt || 0))));
    else if (asked) timer = later(ask, RETRY_MS);
    else ask();
  }
  return { stale, backToKas, watch };
}
