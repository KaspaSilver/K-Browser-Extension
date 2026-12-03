// The action button's panel (K iOS db9dc228 / a512e744 FloatingActionMenu, K-Desktop action-menu.js;
// owner 2026-12-02): choices rise out of a floating button, a round icon and a name on each row. Tap
// the button and then a choice, or hold it, slide to a choice and let go. The Wallet tab's Transact
// uses it; use it for any floating button with more than one choice.
//
//   bindActionPanel(button, { label, items: () => [{ title, icon, action, disabled }], align })
//     `icon`: trusted SVG markup. `align`: "center" (default) or "end" (a button at the right edge).

import { esc, onRender } from "./ui.js";
import "./action-panel.css";

/** Held this long, or moved this far, letting go picks the choice under the pointer. */
const HOLD_MS = 220;
const SLIDE_PX = 10;

let open = null; // { close }
/** Closes the panel showing, if any. */
export function closeActionPanel() { open?.close(); }
// a screen drawn under it (lock, an account switch, a choice's own screen): it goes
onRender(() => closeActionPanel());

function openPanel(button, { label = "Actions", items, align = "center" }) {
  closeActionPanel();
  const rows = items();
  const layer = document.createElement("div");
  layer.className = "action-layer";
  layer.innerHTML = `<div class="action-panel" role="menu" aria-label="${esc(label)}">
    ${rows.map((row, i) => `<button type="button" class="action-row" role="menuitem" data-i="${i}" ${row.disabled ? "disabled" : ""}><span class="action-row-icon">${row.icon}</span><span>${esc(row.title)}</span></button>`).join("")}
  </div>`;
  document.body.appendChild(layer);
  const panel = layer.firstElementChild;
  const at = button.getBoundingClientRect();
  panel.style.bottom = `${Math.max(8, window.innerHeight - at.top + 10)}px`;
  if (align === "end") panel.style.right = `${Math.max(12, window.innerWidth - at.right)}px`;
  else { panel.style.left = `${at.left + at.width / 2}px`; panel.classList.add("centered"); }
  button.setAttribute("aria-expanded", "true");

  const close = () => {
    if (open?.layer !== layer) return;
    open = null;
    layer.remove();
    document.removeEventListener("keydown", onKey, true);
    button.setAttribute("aria-expanded", "false");
  };
  const pick = (row) => { close(); row?.action?.(); };
  const onKey = (event) => {
    const list = [...panel.querySelectorAll(".action-row:not(:disabled)")];
    const now = list.indexOf(document.activeElement);
    if (event.key === "Escape") { close(); button.focus(); }
    else if (event.key === "ArrowDown") list[(now + 1) % list.length]?.focus();
    else if (event.key === "ArrowUp") list[(now <= 0 ? list.length : now) - 1]?.focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener("keydown", onKey, true);
  layer.onclick = (event) => {
    const row = event.target.closest(".action-row");
    if (row) { if (!row.disabled) pick(rows[Number(row.dataset.i)]); return; }
    if (!event.target.closest(".action-panel")) close();
  };
  const rowAt = (x, y) => document.elementFromPoint(x, y)?.closest?.(".action-row:not(:disabled)") || null;
  open = {
    layer,
    close,
    hover: (x, y) => { const row = rowAt(x, y); for (const el of panel.querySelectorAll(".action-row")) el.classList.toggle("over", el === row); },
    /** Let go at x, y: the choice there, or nothing when it's still on the button. */
    release: (x, y) => { const row = rowAt(x, y); if (row) pick(rows[Number(row.dataset.i)]); else if (!button.getRootNode().elementsFromPoint(x, y).includes(button)) close(); },
  };
}

export function bindActionPanel(button, config) {
  if (!button) return;
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  let press = null;
  let slid = false; // a hold already opened it: the click that follows isn't a tap
  button.onclick = () => {
    if (slid) { slid = false; return; }
    if (open) closeActionPanel(); else openPanel(button, config);
  };
  button.onpointerdown = (event) => {
    if (event.button !== 0) return;
    slid = false;
    press = { x: event.clientX, y: event.clientY, timer: setTimeout(start, HOLD_MS) };
    try { button.setPointerCapture(event.pointerId); } catch { /* a click still works */ }
  };
  function start() {
    if (!press || press.on) return;
    clearTimeout(press.timer);
    press.on = true;
    slid = true;
    openPanel(button, config);
  }
  button.onpointermove = (event) => {
    if (!press) return;
    if (!press.on && Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLIDE_PX) start();
    if (press.on) open?.hover?.(event.clientX, event.clientY);
  };
  button.onpointerup = (event) => {
    const was = press;
    if (was) clearTimeout(was.timer);
    press = null;
    if (was?.on) open?.release?.(event.clientX, event.clientY);
  };
  button.onpointercancel = () => { if (press) clearTimeout(press.timer); press = null; };
}
