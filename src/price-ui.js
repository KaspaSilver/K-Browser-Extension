// Small UI pieces the Kaspa price chart shares: SF Symbol look-alikes, pull to refresh and text that
// shrinks to fit. Portfolio's sheets and toast went with Portfolio (owner, 2026-12-13).

const svg = (body, { size = 20, fill = "none", stroke = "currentColor", width = 2, viewBox = "0 0 24 24", cls = "" } = {}) =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="${viewBox}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const SF = {
  arrowUp: (size = 11) => svg('<path d="M12 20V4M5 11l7-7 7 7"/>', { size, width: 2.6 }),
  arrowDown: (size = 11) => svg('<path d="M12 4v16M5 13l7 7 7-7"/>', { size, width: 2.6 }),
  arrowUpRight: (size = 12) => svg('<path d="M7 17L17 7M8 7h9v9"/>', { size, width: 3 }),
  arrowDownRight: (size = 12) => svg('<path d="M7 7l10 10M17 8v9H8"/>', { size, width: 3 }),
  arrowRight: (size = 10) => svg('<path d="M4 12h16M13 5l7 7-7 7"/>', { size, width: 2.4 }),
  back: (size = 18) => svg('<path d="M15 18l-6-6 6-6"/>', { size }),
};

export function bindPullToRefresh(scroller, indicator, onRefresh) {
  if (!scroller || !indicator) return;
  let pull = 0;
  let busy = false;
  let touchStart = null;
  let wheelTimer = null;
  const show = (amount) => {
    indicator.style.height = `${Math.min(amount, 60)}px`;
    indicator.classList.toggle("armed", amount >= 50);
  };
  const run = async () => {
    busy = true;
    show(44);
    indicator.classList.add("busy");
    try { await onRefresh(); } catch { /* the screen keeps what it had */ }
    busy = false;
    indicator.classList.remove("busy", "armed");
    show(0);
  };
  // A wheel gesture counts only if it began with the list already at the top: the momentum of
  // scrolling back up to the top must not trigger a refresh by itself.
  let lastWheel = 0;
  let startedAtTop = false;
  scroller.addEventListener("wheel", (event) => {
    const now = Date.now();
    if (now - lastWheel > 300) startedAtTop = scroller.scrollTop <= 0;
    lastWheel = now;
    if (busy || !startedAtTop || scroller.scrollTop > 0 || event.deltaY >= 0) { if (!busy && pull) { pull = 0; show(0); } return; }
    pull += -event.deltaY * 0.5;
    show(pull);
    clearTimeout(wheelTimer);
    if (pull >= 50) { pull = 0; run(); return; }
    wheelTimer = setTimeout(() => { if (!busy) { pull = 0; show(0); } }, 250);
  }, { passive: true });
  scroller.addEventListener("touchstart", (event) => {
    touchStart = scroller.scrollTop <= 0 && !busy ? event.touches[0].clientY : null;
  }, { passive: true });
  scroller.addEventListener("touchmove", (event) => {
    if (touchStart == null) return;
    pull = Math.max(0, (event.touches[0].clientY - touchStart) * 0.6);
    show(pull);
  }, { passive: true });
  scroller.addEventListener("touchend", () => {
    if (touchStart == null) return;
    touchStart = null;
    if (pull >= 50) run(); else show(0);
    pull = 0;
  });
}

/**
 * SwiftUI .minimumScaleFactor: every [data-fit="0.6"] under `root` that overflows its box is
 * scaled down until it fits, never below that factor (then it truncates).
 */
export function fitText(root = document) {
  for (const el of root.querySelectorAll("[data-fit]")) {
    el.style.fontSize = "";
    const base = parseFloat(getComputedStyle(el).fontSize);
    const min = Number(el.dataset.fit) || 0.6;
    if (!el.clientWidth || el.scrollWidth <= el.clientWidth) continue;
    const scale = Math.max(min, el.clientWidth / el.scrollWidth);
    el.style.fontSize = `${Math.floor(base * scale * 10) / 10}px`;
  }
}
