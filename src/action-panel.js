// The action button's panel (K iOS db9dc228 / a512e744 FloatingActionMenu, K-Desktop action-menu.js;
// owner 2026-12-02): choices rise out of a floating button, a round icon and a name on each row. Tap
// the button and then a choice, or hold it, slide to a choice and let go. The Wallet tab's Transact
// uses it; use it for any floating button with more than one choice.
//
//   bindActionPanel(button, { label, items: () => [{ title, icon, action, disabled, hint, checked }], align, below })
//     `icon`: trusted SVG markup. `align`: "center" (default) or "end" (a button at the right edge).
//     `hint`: a line under the title; `checked`: ticked, the one in use (the charts' Compare Against,
//     K iOS 7e0a520b); `tint`: "orange" or "danger". `below`: it opens under the button, for one near
//     the top of the screen; "auto" picks the side with more room. `warning`: a line under the choices, orange.
//   openActionPanel(button, config)    the same, opened now (a ⋮ in a list, K iOS e36493c5: an
//     address's menu and New Address open in the panel beside them). `question: { title, note }`:
//     over the choices (Manage Name's "Renewal opens on ..."); `onClose`: called when it goes, before
//     a picked choice runs. Returns { close, isOpen }.
//   askInPanel({ title, note, choices })   a question with nothing to grow from (a confirmation, a
//     transaction row), in the middle (K iOS 4b37172c panelQuestion, owner 2026-12-05: no menu, choice
//     or confirmation is a half sheet). Cancel last; a click outside and Escape are Cancel.
//     `startsGroup`: a line over that choice.

import { esc, onRender } from "./ui.js";
import "./action-panel.css";

/** Held this long, or moved this far, letting go picks the choice under the pointer. */
const HOLD_MS = 220;
const SLIDE_PX = 10;

let open = null; // { close }
/** Closes the panel showing, if any. */
export function closeActionPanel() { open?.close(); }
/** A panel is up (a screen that repaints itself waits for it: a repaint would close it). */
export const actionPanelIsOpen = () => Boolean(open);
const closedHooks = [];
/** `hook()` after any panel closes, before a picked choice runs. */
export function onActionPanelClosed(hook) { closedHooks.push(hook); }
// a screen drawn under it (lock, an account switch, a choice's own screen): it goes
onRender(() => closeActionPanel());

function openPanel(button, { label = "Actions", items, align = "center", below = false, question = null, middle = false, warning = "", onClose = null }) {
  if (!middle && below === "auto") { const r = button.getBoundingClientRect(); below = r.top + r.height / 2 < window.innerHeight / 2; }
  closeActionPanel();
  const rows = items();
  const layer = document.createElement("div");
  layer.className = `action-layer${middle ? " at-middle" : ""}`;
  const head = question?.title || question?.note
    ? `<div class="action-panel-head">${question.title ? `<div class="action-panel-title">${esc(question.title)}</div>` : ""}${question.note ? `<div class="action-panel-note">${esc(question.note)}</div>` : ""}</div>`
    : "";
  layer.innerHTML = `<div class="action-panel" role="${middle ? "dialog" : "menu"}" aria-label="${esc(question?.title || label)}">
    ${head}${rows.map((row, i) => `<button type="button" class="action-row${row.tint ? ` tint-${row.tint}` : ""}${row.startsGroup ? " starts-group" : ""}" role="${row.checked == null ? "menuitem" : "menuitemradio"}" data-i="${i}" ${row.checked == null ? "" : `aria-checked="${Boolean(row.checked)}"`} ${row.disabled ? "disabled" : ""}><span class="action-row-icon">${row.icon}</span>${row.hint
      ? `<span class="action-row-copy"><span>${esc(row.title)}</span><small>${esc(row.hint)}</small></span>`
      : `<span class="action-row-copy"><span>${esc(row.title)}</span></span>`}${row.checked ? '<span class="action-row-check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg></span>' : ""}</button>`).join("")}${warning ? `<p class="action-panel-warning">${esc(warning)}</p>` : ""}
  </div>`;
  document.body.appendChild(layer);
  const panel = layer.firstElementChild;
  const at = button?.getBoundingClientRect();
  if (middle) { /* placed by its layer: in the middle */ }
  else if (below) { panel.style.top = `${at.bottom + 8}px`; panel.classList.add("below"); } else panel.style.bottom = `${Math.max(8, window.innerHeight - at.top + 10)}px`;
  if (middle) { /* nothing to line up with */ }
  else if (align === "end") panel.style.right = `${Math.max(12, window.innerWidth - at.right)}px`;
  else {
    panel.style.left = `${at.left + at.width / 2}px`;
    panel.classList.add("centered");
    // kept inside the window: a button near an edge doesn't push it off
    const half = (panel.offsetWidth || 264) / 2;
    const centre = Math.min(Math.max(at.left + at.width / 2, 12 + half), window.innerWidth - 12 - half);
    panel.style.left = `${centre}px`;
  }
  button?.setAttribute("aria-expanded", "true");
  const before = middle ? document.activeElement : null;

  const close = () => {
    if (open?.layer !== layer) return;
    open = null;
    layer.remove();
    document.removeEventListener("keydown", onKey, true);
    button?.setAttribute("aria-expanded", "false");
    if (before?.isConnected) before.focus?.({ preventScroll: true });
    onClose?.();
    for (const hook of closedHooks) { try { hook(); } catch { /* never in the way of the choice */ } }
  };
  const pick = (row) => { close(); row?.action?.(); };
  const onKey = (event) => {
    const list = [...panel.querySelectorAll(".action-row:not(:disabled)")];
    const now = list.indexOf(document.activeElement);
    if (event.key === "Escape") { close(); button?.focus(); }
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
    release: (x, y) => { const row = rowAt(x, y); if (row) pick(rows[Number(row.dataset.i)]); else if (!button?.getRootNode().elementsFromPoint(x, y).includes(button)) close(); },
  };
  if (middle) panel.querySelector(".action-row:not(:disabled)")?.focus({ preventScroll: true });
  return { close, isOpen: () => layer.isConnected };
}

/** Opens the panel beside `button` now (from a click handler that already found its row). */
export function openActionPanel(button, config) {
  if (!button) return null;
  // a tap on its own button while it shows closes it (one taken away with its page doesn't count)
  if (open?.layer?.isConnected) { closeActionPanel(); return null; }
  return openPanel(button, config);
}

const CANCEL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
/** Cancel, the last choice of a question: a line over it, and it does nothing. */
export const cancelChoice = (hint = "") => ({ title: "Cancel", hint, icon: CANCEL_ICON, startsGroup: true });

/** A question in the middle of the screen, in the panel (see the top). `choices`: rows as above
 *  (`action` runs once the panel has closed); `cancel`: false when the choices end the question
 *  themselves). Returns { close, isOpen }. */
export function askInPanel({ title = "", note = "", choices, cancel = true }) {
  closeActionPanel();
  const items = cancel ? [...choices, cancelChoice()] : choices;
  return openPanel(null, { label: title || "Question", items: () => items, question: { title, note }, middle: true });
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
