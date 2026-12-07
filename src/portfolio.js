// The Portfolio tab - a 1:1 port of iOS PortfolioView + PortfolioTransactionsView +
// PortfolioPickerHeader + AddToPortfolioSheet: a manually kept buy/sell ledger of KAS, up to five
// named portfolios per wallet account, valued in the app currency (Settings > Appearance >
// Currency).
//
// One continuous page under the toolbar and large title: the portfolio cards, the Value card (the
// whole width, trend-card.js), then Transactions. Value opens its chart (portfolio-screens.js);
// everything else opens as a sheet, as on iOS. Kaspa's price moved to the Wallet tab (K iOS a512e744,
// portfolio-price-card.js), and the Network Hashrate card to K's Explorer (K iOS 961fc05a), which the
// extension doesn't have.
//
// The last portfolio can be deleted too (K iOS 5213b7a2, owner 2026-12-01): with none, + first asks to
// create one, and so does Add to Portfolio.
// Data, math and prices live in portfolio-core.js.
//
// Left out on purpose (iOS-only services): Nextcloud import / export, and the home-screen widget.

import "./portfolio.css";
import { app, esc, render, $, showAlert, isTab, onRender, ICONS } from "./ui.js";
import * as wallet from "./wallet.js";
import * as dock from "./dock.js";
import { ext } from "./browser.js";
import { scanQr } from "./camera.js";
import { looksLikeName, resolveEverywhere, primaryResolution, notFoundMessage } from "./names.js";
import * as core from "./portfolio-core.js";
import { SF, openPanel, pfToast, bindPullToRefresh, changeBadge, fitText } from "./portfolio-ui.js";
import { showValueScreen } from "./portfolio-screens.js";
import { trendCardHtml } from "./trend-card.js";
import { bindActionPanel, openActionPanel, askInPanel } from "./action-panel.js";
import { readSwapHistory } from "./swap-history.js";
import { portfolioKeysForKaspaTxId } from "./portfolio-swap-keys.js";
import { swapPortfolioCandidate, SWAP_PORTFOLIO_TEXT } from "./swap-portfolio.js";

const { store, market } = core;

const view = {
  selecting: false,
  selected: new Set(),
  scrollTop: 0,
  cardsLeft: 0,
  menuCardId: null,   // the card whose actions sheet is open (drawn lifted)
};

// =================================================================================================
// Tab root
// =================================================================================================

export async function showPortfolio() {
  await core.loadStore();
  core.primeFromCache();
  paintHome();
  core.refreshSpotPriceIfStale();
  core.ensureSevenDay();
  core.startPriceBackfillIfNeeded();
}

let homeUnsubscribe = null;
function paintHome() {
  const prev = app.querySelector("#pf-home-scroll");
  if (prev) { view.scrollTop = prev.scrollTop; view.cardsLeft = app.querySelector("#pf-cards")?.scrollLeft || 0; }
  const hidden = store.valuesHidden;
  render(`
    ${dock.tabTopHtml("Portfolio", { rightHtml: `<button class="icon plain pf-eye" id="pf-eye" aria-label="${hidden ? "Show amounts" : "Hide amounts"}">${hidden ? SF.eyeSlash() : SF.eye()}</button>` })}
    <div class="pf-scroll" id="pf-home-scroll">
      <div class="pf-ptr" id="pf-ptr"><span class="spinner small-spin"></span></div>
      <div class="pf-cards" id="pf-cards">${cardsHtml()}</div>
      <div class="pf-trend">${valueCardHtml()}</div>
      ${realizedPLCardHtml()}
      ${feesCardHtml()}
      ${transactionsSectionHtml()}
      <div class="fab-room"></div>
    </div>
    ${view.selecting ? "" : `<button class="fab" id="pf-actions" aria-label="Add, import or export" title="Add, import or export">${SF.plus(22)}</button>`}`, "portfolio:home");
  dock.bindTabTop();
  dock.remember(() => showPortfolio());
  // The toolbar's balance hides with every other amount (iOS shows "•••••• KAS" there).
  if (hidden) {
    const balance = app.querySelector(".tab-toolbar .toolbar-balance span");
    if (balance) balance.textContent = `${core.MASKED} KAS`;
  }
  const scroller = $("#pf-home-scroll");
  scroller.scrollTop = view.scrollTop;
  $("#pf-cards").scrollLeft = view.cardsLeft;
  bindHome();
  fitText(app);
  homeUnsubscribe?.();
  homeUnsubscribe = core.subscribe(() => {
    if (!scroller.isConnected) { homeUnsubscribe?.(); homeUnsubscribe = null; return; }
    // a swipe in progress, or the +'s choices up over it: drawn again once that's over
    if (gestureActive) { repaintPending = true; return; }
    if (actionsUp()) { repaintAfterActions(); return; }
    paintHome();
  });
}

const actionsUp = () => $("#pf-actions")?.getAttribute("aria-expanded") === "true";
let actionsTimer = null;
function repaintAfterActions() {
  if (actionsTimer) return;
  actionsTimer = setTimeout(() => {
    actionsTimer = null;
    if (!app.querySelector("#pf-home-scroll")) return;
    if (actionsUp()) repaintAfterActions(); else if (gestureActive) repaintPending = true; else paintHome();
  }, 400);
}

let gestureActive = false;
let repaintPending = false;
function gestureDone() {
  gestureActive = false;
  if (repaintPending && app.querySelector("#pf-home-scroll")) { repaintPending = false; paintHome(); }
}

// --- cards (PortfolioPickerHeader) ---------------------------------------------------------------

function cardsHtml() {
  const list = core.portfolios();
  const cards = list.map((p) => {
    const active = p.id === core.activeId();
    const value = store.valuesHidden ? core.MASKED : core.currency(core.summaryFor(p.id).currentValue);
    const change = core.todayChangeFor(p.id);
    return `
      <div class="pf-pcard ${active ? "active" : ""} ${view.menuCardId === p.id ? "menu" : ""}" data-card="${esc(p.id)}" role="button" tabindex="0" aria-pressed="${active}">
        <div class="pf-pcard-top">
          <span class="pf-pcard-name">${esc(p.name)}</span>
          <button class="pf-pcard-gear" data-gear="${esc(p.id)}" aria-label="Edit ${esc(p.name)}">${SF.gearFill(12)}</button>
        </div>
        <div class="pf-pcard-value" data-fit="0.7">${esc(value)}</div>
        ${change ? changeBadge(change.percent, change.amount >= 0, { cls: "small" }) : '<span class="muted pf-caption">—</span>'}
      </div>`;
  }).join("");
  const add = list.length < core.MAX_PORTFOLIOS
    ? `<button class="pf-add-card" id="pf-add-portfolio" aria-label="Add portfolio"><span class="accent">${SF.plusCircleFill(24)}</span><span class="muted pf-caption">Add</span></button>`
    : "";
  return cards + add;
}

// --- the Value card ---------------------------------------------------------

/** The portfolio's value over time, the whole width; it opens the full chart (K iOS a512e744 valueCard). */
function valueCardHtml() {
  const points = core.baseValueHistory();
  return trendCardHtml({
    id: "pf-open-value",
    icon: SF.chartUptrend(18),
    title: "Value",
    value: store.valuesHidden ? core.MASKED : core.currency(core.summaryFor().currentValue),
    // at 1D, the cards' own figure: the value shown against 24 hours ago (K iOS e15d1503)
    changePercent: (market.rangeDays === 1 ? core.todayChangeFor(core.activeId())?.percent : null) ?? core.rangeChange(points)?.percent ?? null,
    rangeLabel: core.rangeLabel(market.rangeDays),
    points,
    placeholder: core.priceHistory().length ? "Not enough history yet. Check back after a few days of activity." : "",
  });
}

// --- Realized P&L and Fees Spent ------------------------------------------------------------

/** This calendar year's sells against the cost of the KAS they sold, oldest buys first (FIFO). */
function realizedPLCardHtml() {
  const pl = core.realizedPLThisYear();
  const hidden = store.valuesHidden;
  const notes = [];
  if (pl.sellCount === 0) notes.push("No sells yet this year.");
  else {
    notes.push(`Sells: ${pl.sellCount}. Oldest buys first (FIFO).`);
    if (pl.uncoveredKas > 0) notes.push(`${hidden ? core.MASKED : core.kas(pl.uncoveredKas)} sold with no buy on record, counted at zero cost.`);
  }
  if (pl.pendingPriceCount > 0) notes.push("Some prices are still loading.");
  // buys or sells in another currency can't be netted against this one (K e0ecf6ec)
  const mixed = pl.fiatCurrencyMismatch && pl.sellCount > 0;
  if (mixed) notes.push(core.MIXED_CURRENCY_NOTE);
  // "+" and the colour only for what is still a gain or a loss once rounded (K e0ecf6ec)
  const shown = core.displayed(pl.amount);
  const value = hidden ? core.MASKED : mixed ? core.MIXED_CURRENCY_DASH : `${shown > 0 ? "+" : ""}${core.currency(pl.amount)}`;
  const tone = hidden || mixed || pl.sellCount === 0 || shown === 0 ? "" : shown > 0 ? "up" : "down";
  return `
    <div class="pf-glass pf-info-card">
      <span class="accent pf-info-icon">${SF.checkSeal(20)}</span>
      <span class="pf-info-text">
        <span class="pf-square-title">Realized P&amp;L ${pl.year}</span>
        <span class="pf-info-value ${tone}" data-fit="0.7">${esc(value)}</span>
        <span class="muted pf-caption">${esc(notes.join(" "))}</span>
      </span>
    </div>`;
}

/** Network fees the active portfolio's imported addresses paid, in KAS and at each day's price. */
function feesCardHtml() {
  const fees = core.feeSummary();
  const hidden = store.valuesHidden;
  const body = fees.count === 0 ? `
        <span class="pf-info-value">—</span>
        <span class="muted pf-caption">Add your chatting address with + to count the network fees it has paid.</span>` : `
        <span class="pf-info-value" data-fit="0.7">${esc(hidden ? core.MASKED : core.feeKas(fees.totalKas))}</span>
        <span class="pf-info-fiat">${esc(hidden ? core.MASKED : fees.fiatCurrencyMismatch ? core.MIXED_CURRENCY_DASH : core.currency(fees.totalFiat))}</span>
        <span class="muted pf-caption">${fees.unpricedCount > 0 ? `Transactions: ${fees.count}. Some prices are still loading.` : `Transactions: ${fees.count}, at each day's price.`}${fees.fiatCurrencyMismatch ? ` ${esc(core.MIXED_CURRENCY_NOTE)}` : ""}</span>`;
  return `
    <div class="pf-glass pf-info-card">
      <span class="accent pf-info-icon">${SF.fuelpump(20)}</span>
      <span class="pf-info-text"><span class="pf-square-title">Fees Spent</span>${body}</span>
    </div>`;
}

// --- Transactions section (PortfolioTransactionsView) -----------------------------------------

function transactionsSectionHtml() {
  const rows = core.transactionsDescending();
  const allSelected = rows.length > 0 && rows.every((t) => view.selected.has(t.id));
  const head = view.selecting
    ? `
      <button class="pf-icon-button accent" id="pf-select-all" aria-label="${allSelected ? "Deselect all" : "Select all"}">${allSelected ? SF.checkCircleSolid(22) : SF.checkCircle(22)}</button>
      <button class="pf-icon-button pf-delete-selected ${view.selected.size ? "destructive" : ""}" id="pf-delete-selected" aria-label="Delete selected" ${view.selected.size ? "" : "disabled"}>${SF.trash(18)}${view.selected.size ? `<span>${view.selected.size}</span>` : ""}</button>
      <button class="pf-text-button" id="pf-select-done">Done</button>`
    : `
      <button class="pf-text-button" id="pf-select" ${rows.length ? "" : "disabled"}>Select</button>`;
  return `
    <div class="pf-tx-head"><span class="pf-tx-title">Transactions</span><span class="pf-spacer"></span>${head}</div>
    <div class="pf-list ${view.selecting ? "selecting" : ""}">
      ${rows.length ? rows.map(rowHtml).join("") : `
        <div class="pf-empty">
          <span class="muted">${SF.chartUptrend(44)}</span>
          <div class="pf-empty-title">No Transactions Yet</div>
          <div class="muted pf-empty-text">Add a buy or sell to start tracking your portfolio</div>
        </div>`}
    </div>`;
}

const TYPE_TITLES = { buy: "Buy", sell: "Sell", transfer: "Transfer" };
const TRANSFER_FOOTER = "KAS moved between your own addresses - sent away and brought back, or wallet to wallet. It doesn't change your holdings, cost or profit.";

function typePickerHtml(attr, selected) {
  return `<div class="segmented wide pf-three" role="radiogroup" aria-label="Type">${core.TYPES.map((t) =>
    `<button type="button" role="radio" ${attr}="${t}" aria-checked="${selected === t}">${TYPE_TITLES[t]}</button>`).join("")}</div>`;
}

/** A transaction ID is told apart by both its ends, so it's cut in the middle (K iOS bbb15042
 *  truncationMode(.middle)); what follows it stays. */
function noteText(tx) {
  const id = String(tx.sourceTxId || "");
  const notes = String(tx.notes || "");
  return id.length === 64 && notes.startsWith(id) ? `${id.slice(0, 10)}…${id.slice(-10)}${notes.slice(id.length)}` : notes;
}

function rowInnerHtml(tx) {
  const kind = core.TYPES.includes(tx.type) ? tx.type : "buy";
  const hidden = store.valuesHidden;
  const pending = core.isPricePending(tx.notes);
  return `
    <span class="pf-row-icon ${kind}">${kind === "buy" ? SF.downCircleFill(26) : kind === "sell" ? SF.upCircleFill(26) : SF.transferCircleFill(26)}</span>
    <span class="pf-row-mid">
      <span class="pf-row-type">${TYPE_TITLES[kind]}${pending ? `<span class="pf-warn" title="Price still loading, tap to set manually" aria-label="Price still loading, tap to set manually">${SF.warnFill(12)}</span>` : ""}</span>
      <span class="muted pf-caption">${esc(core.dateTimeText(tx.timestamp))}</span>
      ${tx.notes ? `<span class="muted pf-caption pf-row-notes">${esc(noteText(tx))}</span>` : ""}
    </span>
    <span class="pf-row-right">
      <span class="pf-row-amount">${esc(hidden ? `${core.MASKED} KAS` : core.kas(core.amountKasOf(tx)))}</span>
      <span class="muted pf-caption">${esc(hidden ? core.MASKED : core.rowMoney(tx))}</span>
    </span>`;
}

function rowHtml(tx) {
  const picked = view.selected.has(tx.id);
  return `
    <div class="pf-row-wrap" data-tx="${esc(tx.id)}">
      <button class="pf-row-delete" data-delete="${esc(tx.id)}" tabindex="-1">${SF.trash(17)}<span>Delete</span></button>
      <div class="pf-row" role="button" tabindex="0">
        ${view.selecting ? `<span class="pf-row-check ${picked ? "on" : ""}">${picked ? SF.checkCircleSolid(22) : SF.circle(22)}</span>` : ""}
        ${rowInnerHtml(tx)}
      </div>
    </div>`;
}

// --- wiring -----------------------------------------------------------------------------------

function bindHome() {
  $("#pf-eye").onclick = () => core.setValuesHidden(!store.valuesHidden);
  bindPullToRefresh($("#pf-home-scroll"), $("#pf-ptr"), async () => {
    await core.pullRefresh();
  });

  for (const card of app.querySelectorAll("[data-card]")) {
    const select = () => core.setActivePortfolio(card.dataset.card);
    card.onclick = (event) => { if (!event.target.closest("[data-gear]")) select(); };
    card.onkeydown = (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(); } };
  }
  for (const gear of app.querySelectorAll("[data-gear]")) gear.onclick = (event) => { event.stopPropagation(); showPortfolioActions(gear.dataset.gear, gear); };
  $("#pf-add-portfolio")?.addEventListener("click", () => showNewPortfolio());

  const back = () => showPortfolio();
  $("#pf-open-value").onclick = () => showValueScreen({ onBack: back });

  if (view.selecting) {
    $("#pf-select-all").onclick = () => {
      const rows = core.transactionsDescending();
      const all = rows.every((t) => view.selected.has(t.id));
      view.selected = all ? new Set() : new Set(rows.map((t) => t.id));
      paintHome();
    };
    $("#pf-delete-selected").onclick = confirmDeleteSelected;
    $("#pf-select-done").onclick = () => { view.selecting = false; view.selected.clear(); paintHome(); };
  } else {
    $("#pf-select").onclick = () => { view.selecting = true; view.selected.clear(); paintHome(); };
    // Select lives on the section header; adding, importing and exporting rise out of the floating +
    // (K iOS db9dc228). With no portfolio it asks for one first (K 5213b7a2).
    bindActionsButton();
  }
  for (const wrap of app.querySelectorAll("[data-tx]")) bindRow(wrap);
}

/**
 * A row: tap edits (or toggles in Select mode), a hold of 0.45 s moves it to another portfolio,
 * and a swipe to the left reveals Delete (a full swipe deletes) - iOS swipeActions.
 */
function bindRow(wrap) {
  const id = wrap.dataset.tx;
  const row = wrap.querySelector(".pf-row");
  const del = wrap.querySelector(".pf-row-delete");
  del.onclick = (event) => { event.stopPropagation(); core.deleteTransactions([id]); };
  if (view.selecting) {
    row.onclick = () => {
      if (view.selected.has(id)) view.selected.delete(id); else view.selected.add(id);
      paintHome();
    };
    return;
  }
  row.onkeydown = (event) => { if (event.key === "Enter") editTransaction(id); };
  let start = null;
  let offset = 0;
  let mode = null;    // null | "swipe" | "scroll" | "long"
  let timer = null;
  const isOpen = () => wrap.classList.contains("open");
  const setOffset = (x, animate) => {
    offset = x;
    row.style.transition = animate ? "transform .2s ease" : "none";
    row.style.transform = x ? `translateX(${x}px)` : "";
  };
  const onMove = (event) => {
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!mode) {
      if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) { mode = "swipe"; clearTimeout(timer); }
      else if (Math.abs(dy) > 8) { mode = "scroll"; clearTimeout(timer); }
    }
    if (mode === "swipe") setOffset(Math.min(0, start.base + dx), false);
  };
  const end = () => {
    clearTimeout(timer);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", cancel);
    if (!start) return;
    const was = mode;
    start = null;
    row.classList.remove("pressed");
    if (was === "swipe") {
      const width = wrap.clientWidth || 320;
      if (offset < -width * 0.6) { setOffset(-width, true); setTimeout(() => core.deleteTransactions([id]), 180); }
      else if (offset < -40) { setOffset(-84, true); wrap.classList.add("open"); closeOtherRows(wrap); }
      else { setOffset(0, true); wrap.classList.remove("open"); }
      setTimeout(gestureDone, 220);
      return;
    }
    gestureDone();
    if (was === null) {
      if (isOpen()) { setOffset(0, true); wrap.classList.remove("open"); return; }
      if (closeOtherRows(null)) return;
      editTransaction(id);
    }
  };
  const cancel = () => { mode = "scroll"; end(); };
  row.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    start = { x: event.clientX, y: event.clientY, base: isOpen() ? -84 : 0 };
    mode = null;
    gestureActive = true;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", cancel);
    timer = setTimeout(() => {
      if (mode) return;
      mode = "long";
      row.classList.add("pressed");
      showMoveSheet(id);
    }, 450);
  });
  row.addEventListener("contextmenu", (event) => event.preventDefault());
}

/** Closes any row left swiped open; true when one was. */
function closeOtherRows(except) {
  let closed = false;
  for (const open of app.querySelectorAll(".pf-row-wrap.open")) {
    if (open === except) continue;
    open.classList.remove("open");
    const row = open.querySelector(".pf-row");
    row.style.transition = "transform .2s ease";
    row.style.transform = "";
    closed = true;
  }
  return closed;
}

function confirmDeleteSelected() {
  const n = view.selected.size;
  if (!n) return;
  showAlert({
    title: `Delete ${n} Transaction${n === 1 ? "" : "s"}?`,
    message: "This can't be undone.",
    confirmLabel: "Delete",
    cancelLabel: "Cancel",
    onConfirm: async () => {
      const ids = [...view.selected];
      view.selecting = false;
      view.selected.clear();
      await core.deleteTransactions(ids);
    },
  });
  document.querySelector(".alert-backdrop .alert-button.strong")?.classList.add("pf-destructive");
}

// =================================================================================================
// Portfolio card sheets: New Portfolio, and Rename / Reorder / Delete
// =================================================================================================

/** K 5213b7a2's words for the first step with no portfolio. */
const NO_PORTFOLIO_TEXT = Object.freeze({
  createTitle: "Create a Portfolio",
  createButton: "Create Portfolio",
  nameField: "Portfolio Name",
  footer: "You don't have a portfolio yet. Create one to add transactions to it.",
});

/** New Portfolio; `first` (the + with none): "Create a Portfolio", its name filled in, then
 *  `onCreated()` on the new one. */
function showNewPortfolio({ first = false, onCreated = null } = {}) {
  const create = async () => {
    const name = input.value.trim();
    if (!name || !panel.isOpen()) return;
    panel.close();
    if (await core.addPortfolio(name)) onCreated?.();
  };
  const trailing = (on) => ({ label: "Create", strong: true, disabled: !on, onClick: create });
  const panel = openPanel({
    title: first ? NO_PORTFOLIO_TEXT.createTitle : "New Portfolio",
    size: first ? 250 : 210,
    leading: { label: "Cancel", onClick: () => panel.close() },
    trailing: trailing(first),
    body: `<div class="form-section"><div class="form-card"><div class="form-row"><input class="plain-input" id="pf-new-name" placeholder="${esc(NO_PORTFOLIO_TEXT.nameField)}" maxlength="40" value="${first ? esc(core.SEED_NAME) : ""}" autocomplete="off" /></div></div>${first ? `<div class="form-footer">${esc(NO_PORTFOLIO_TEXT.footer)}</div>` : ""}</div>`,
  });
  const input = panel.body.querySelector("#pf-new-name");
  input.oninput = () => panel.setBar({ trailing: trailing(Boolean(input.value.trim())) });
  input.onkeydown = (event) => { if (event.key === "Enter") create(); };
  input.focus();
  if (first) input.select();
}

/** A portfolio card's gear: Rename, Reorder Portfolios and Delete in the panel beside it (K iOS
 *  4b37172c PortfolioPickerHeader; a sheet of rows before). The card stays lifted while it's up, and
 *  while Rename or Reorder is open; Delete asks in the middle. */
function showPortfolioActions(portfolioId, gear) {
  const portfolio = core.portfolioById(portfolioId);
  if (!portfolio) return;
  const lift = (on) => {
    view.menuCardId = on ? portfolioId : null;
    if (!on) app.querySelector(".pf-pcard.menu")?.classList.remove("menu");
    else app.querySelector(`[data-card="${CSS.escape(portfolioId)}"]`)?.classList.add("menu");
  };
  // nothing to reorder with one; the last one can still be deleted (K iOS 5213b7a2)
  const sole = () => core.portfolios().length <= 1;
  lift(true);
  const opened = openActionPanel(gear, {
    label: portfolio.name, below: "auto",
    onClose: () => lift(false),
    items: () => [
      { title: "Rename", icon: SF.pencil(18), action: () => showPortfolioEditor(portfolioId, "rename") },
      ...(sole() ? [] : [{ title: "Reorder Portfolios", icon: SF.arrowsUpDown(18), action: () => showPortfolioEditor(portfolioId, "reorder") }]),
      { title: `Delete '${portfolio.name}'`, icon: SF.trash(18), tint: "danger", action: () => askInPanel({
        title: `Delete '${portfolio.name}'?`,
        note: `'${portfolio.name}' and its transactions will be deleted. This can't be undone.`,
        choices: [{ title: "Delete Portfolio", icon: SF.trash(18), tint: "danger", action: async () => {
          view.selecting = false;
          view.selected.clear();
          await core.deletePortfolio(portfolioId);
        } }],
      }) },
    ],
  });
  if (!opened) lift(false);
}

/** The gear's Rename or Reorder Portfolios, in a sheet of its own; the card stays lifted meanwhile. */
function showPortfolioEditor(portfolioId, page) {
  const portfolio = core.portfolioById(portfolioId);
  if (!portfolio) return;
  view.menuCardId = portfolioId;
  app.querySelector(`[data-card="${CSS.escape(portfolioId)}"]`)?.classList.add("menu");
  let draft = [];
  const panel = openPanel({
    title: portfolio.name,
    onClose: () => {
      view.menuCardId = null;
      app.querySelector(".pf-pcard.menu")?.classList.remove("menu");
    },
  });
  const cancel = { label: "Cancel", onClick: () => panel.close() };
  const toRename = () => {
    const save = async () => {
      const value = input.value.trim();
      if (!value) return;
      panel.close();
      await core.renamePortfolio(portfolioId, value);
    };
    panel.setBar({ title: "Rename", leading: cancel, trailing: { label: "Save", strong: true, onClick: save } });
    panel.setBody(`
      <div class="form-section">
        <div class="form-card"><div class="form-row"><input class="plain-input" id="pf-rename-input" placeholder="Portfolio Name" maxlength="40" value="${esc(portfolio.name)}" autocomplete="off" /></div></div>
        <div class="form-footer">Only the name changes. Transactions stay where they are.</div>
      </div>`);
    const input = panel.body.querySelector("#pf-rename-input");
    input.oninput = () => panel.setBar({ trailing: { label: "Save", strong: true, disabled: !input.value.trim(), onClick: save } });
    input.onkeydown = (event) => { if (event.key === "Enter") save(); };
    input.focus();
    input.select();
  };
  const toReorder = () => {
    draft = core.portfolios().map((p) => p.id);
    panel.setBar({
      title: "Reorder",
      leading: cancel,
      trailing: { label: "Done", strong: true, onClick: async () => { panel.close(); await core.reorderPortfolios(draft); } },
    });
    const paintList = () => {
      panel.setBody(`
        <div class="form-section">
          <div class="form-card pf-reorder" id="pf-reorder-list">
            ${draft.map((id) => {
              const p = core.portfolioById(id);
              return `<div class="form-row pf-reorder-row" data-id="${esc(id)}">
                <span class="${id === portfolioId ? "strong" : ""} ellipsis pf-reorder-name">${esc(p.name)}</span>
                <span class="muted pf-sub">${esc(store.valuesHidden ? core.MASKED : core.currency(core.summaryFor(id).currentValue))}</span>
                <span class="pf-handle muted" data-handle aria-label="Drag to reorder">${SF.handle(18)}</span>
              </div>`;
            }).join("")}
          </div>
          <div class="form-footer">Drag a portfolio to change the order its card appears in.</div>
        </div>`);
      bindReorderDrag(panel.body.querySelector("#pf-reorder-list"), (from, to) => {
        const [moved] = draft.splice(from, 1);
        draft.splice(to, 0, moved);
        paintList();
      });
    };
    paintList();
  };
  if (page === "reorder") toReorder(); else toRename();
}

/** Drag handles on an always-editing list (iOS List .editMode active). */
function bindReorderDrag(list, onMove) {
  for (const handle of list.querySelectorAll("[data-handle]")) {
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      const row = handle.closest(".pf-reorder-row");
      const rows = [...list.querySelectorAll(".pf-reorder-row")];
      const from = rows.indexOf(row);
      const height = row.offsetHeight;
      const startY = event.clientY;
      let to = from;
      row.classList.add("dragging");
      const move = (e) => {
        const dy = e.clientY - startY;
        row.style.transform = `translateY(${dy}px)`;
        to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / height)));
        rows.forEach((other, i) => {
          if (other === row) return;
          let shift = 0;
          if (from < to && i > from && i <= to) shift = -height;
          if (from > to && i < from && i >= to) shift = height;
          other.style.transform = shift ? `translateY(${shift}px)` : "";
        });
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        if (to !== from) onMove(from, to);
        else { row.style.transform = ""; row.classList.remove("dragging"); }
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
  }
}

// =================================================================================================
// The floating +'s sheet, Move to Portfolio
// =================================================================================================

/** The floating +'s choices (K iOS db9dc228 actionItems; a half sheet before): every way to add to this
 *  portfolio, then importing and exporting it. They rise out of the button (action-panel.js). */
let chattingAddress = null; // { accountId, address }, read before the + is pressed
function actionItems() {
  return [
    { title: "Add Transaction", icon: SF.pencil(20), action: () => showEditor(null) },
    { title: "Add Kaspa Address", icon: SF.arrowLeftRight(20), action: () => showAddAddress() },
    { title: "Import CSV", icon: SF.importFile(20), action: importCsv },
    { title: "Export CSV", icon: SF.exportFile(20), action: exportCsv },
  ];
}
function bindActionsButton() {
  const button = $("#pf-actions");
  if (!core.portfolios().length) { button.onclick = showActions; return; }
  bindActionPanel(button, { label: "Add, import or export", items: actionItems, align: "end" });
  const accountId = store.accountId;
  if (chattingAddress?.accountId !== accountId) {
    wallet.cachedAddresses(accountId).then((cached) => { chattingAddress = { accountId, address: cached?.main || null }; }).catch(() => {});
  }
}
/** Opens the +'s choices; with no portfolio, first a new one to add to (K iOS 5213b7a2). */
function showActions() {
  if (!core.portfolios().length) { showNewPortfolio({ first: true, onCreated: () => setTimeout(showActions, 0) }); return; }
  if (!actionsUp()) $("#pf-actions")?.click();
}

/** Whether an address is one of this account's own (its chatting address and every revealed spending
 *  address, both chains), from the addresses saved for it: change sent there isn't a sale (audit
 *  2026-12-05 P1). */
async function accountOwnAddress() {
  try {
    const cached = await wallet.cachedAddresses(store.accountId);
    const own = new Set([cached?.main, ...Object.values(cached?.spending || {})].filter(Boolean).map((a) => String(a).toLowerCase()));
    return (address) => own.has(String(address || "").toLowerCase());
  } catch {
    return () => false;
  }
}

/** This account's Buy/Sell History, as saved. */
async function accountSwapHistory() {
  try { return readSwapHistory((await wallet.cachedAddresses(store.accountId))?.main); } catch { return []; }
}

const OK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

/** Hold a transaction: move it to another portfolio, in the panel in the middle (K iOS 4b37172c; a
 *  half sheet before). A portfolio that already holds the same on-chain transaction is offered but
 *  does nothing, and says so under its name; with no other portfolio, the panel only says so. */
function showMoveSheet(id) {
  const tx = core.findTransaction(id);
  if (!tx) { gestureDone(); return; }
  const others = core.portfolios().filter((p) => p.id !== tx.portfolioId);
  const holding = core.portfolioIdsContaining(tx.sourceTxId || "");
  if (!others.length) {
    askInPanel({
      title: "Move to Portfolio",
      note: "Create another portfolio first, then you can move transactions into it.",
      cancel: false,
      choices: [{ title: "OK", icon: OK_ICON }],
    });
  } else {
    askInPanel({
      title: "Move to Portfolio",
      choices: others.map((p) => ({
        title: p.name,
        hint: holding.has(p.id) ? "Already has this transaction." : "Move this transaction here.",
        icon: SF.folder(18),
        disabled: holding.has(p.id),
        action: async () => {
          await core.moveTransaction(id, p.id);
          pfToast(`Moved to ${p.name}.`);
        },
      })),
    });
  }
  gestureDone();
}

// =================================================================================================
// Transaction editor (Add / Edit) - a full sheet, so no dock
// =================================================================================================

function showEditor(id) {
  if (!id && !core.activePortfolio()) { showActions(); return; }
  const existing = id ? core.findTransaction(id) : null;
  const amountKas = existing ? core.amountKasOf(existing) : 0;
  // an existing row in its own currency - its price is shown and saved in it - else the app's
  // (K e0ecf6ec PortfolioTransactionEditor.currency)
  const editCurrency = existing ? core.rowCurrency(existing) : store.currency;
  const form = {
    type: existing && core.TYPES.includes(existing.type) ? existing.type : "buy",
    quantity: existing && amountKas > 0 ? core.trimmedAll(amountKas) : "",
    price: existing
      ? (amountKas > 0 ? core.trimmedAll(existing.fiatValue / amountKas) : "")
      : (market.price?.price != null ? core.trimmedAll(market.price.price) : ""),
    fee: "",
    // the transaction ID stays, the price marker doesn't (K-Desktop c40ee43)
    notes: core.settledNote(existing?.notes) || "",
    timestamp: existing ? existing.timestamp : Date.now(),
  };
  const symbol = core.currencySymbol(editCurrency);
  const values = () => {
    const quantity = core.parsePortfolioNumber(form.quantity);
    const price = core.parsePortfolioNumber(form.price);
    const fee = core.parsePortfolioNumber(form.fee) || 0;
    // A transfer's total is what the KAS was worth when it moved - a note, counted nowhere.
    const base = quantity != null && price != null ? quantity * price : null;
    const total = base == null ? null : form.type === "buy" ? base + fee : form.type === "sell" ? base - fee : base;
    // A transfer needs only its amount; its price counts for nothing.
    // past 29 billion KAS a row can't be kept (KaPay iOS 5848fb0 isValid)
    return { quantity, price, total, valid: (quantity || 0) > 0 && core.kasToSompiString(quantity) != null && (form.type === "transfer" || (price || 0) > 0) };
  };
  const close = () => showPortfolio();
  render(`
    <header class="navbar form-bar">
      <button class="bar-text" id="pf-ed-cancel">Cancel</button>
      <div class="nav-title">${existing ? "Edit Transaction" : "Add Transaction"}</div>
      <button class="bar-text strong" id="pf-ed-save" disabled>${existing ? "Save" : "Add"}</button>
    </header>
    <section class="form pf-editor">
      <div class="form-section"><div class="form-card"><div class="form-row">
        ${typePickerHtml("data-type", form.type)}
      </div></div><div class="form-footer" id="pf-ed-type-footer" ${form.type === "transfer" ? "" : "hidden"}>${esc(TRANSFER_FOOTER)}</div></div>
      <div class="form-section"><div class="form-card">
        <label class="form-row pf-field-row"><span>Quantity</span><input id="pf-ed-qty" inputmode="decimal" placeholder="0.00" value="${esc(form.quantity)}" autocomplete="off" /><span class="muted">KAS</span></label>
        <label class="form-row pf-field-row"><span>Price Per Coin</span><span class="muted pf-sym">${esc(symbol)}</span><input id="pf-ed-price" inputmode="decimal" placeholder="0.00" value="${esc(form.price)}" autocomplete="off" /></label>
        <label class="form-row pf-field-row" id="pf-ed-fee-row" ${form.type === "transfer" ? "hidden" : ""}><span>Fee (optional)</span><span class="muted pf-sym">${esc(symbol)}</span><input id="pf-ed-fee" inputmode="decimal" placeholder="0.00" autocomplete="off" /></label>
        <label class="form-row pf-field-row"><span>Date</span><input id="pf-ed-date" type="datetime-local" class="pf-date" value="${esc(toLocalInput(form.timestamp))}" /></label>
      </div></div>
      <div class="form-section"><div class="form-card">
        <div class="form-row"><textarea id="pf-ed-notes" class="plain-input pf-notes" rows="1" placeholder="Notes (optional)">${esc(form.notes)}</textarea></div>
      </div></div>
      <div class="form-section"><div class="form-card">
        <div class="form-row between"><span class="muted" id="pf-ed-total-label"></span><span class="strong" id="pf-ed-total"></span></div>
      </div></div>
      ${existing ? '<div class="form-section"><div class="form-card"><button class="form-row pf-form-button pf-destructive-row center" id="pf-ed-delete">Delete Transaction</button></div></div>' : ""}
    </section>`, "portfolio-editor");

  const update = () => {
    const v = values();
    $("#pf-ed-save").disabled = !v.valid;
    $("#pf-ed-total-label").textContent = form.type === "buy" ? "Total Spent" : form.type === "sell" ? "Total Received" : "Value at the Time";
    $("#pf-ed-fee-row").hidden = form.type === "transfer";
    $("#pf-ed-type-footer").hidden = form.type !== "transfer";
    $("#pf-ed-total").textContent = core.currency(v.total ?? 0, editCurrency);
  };
  for (const button of app.querySelectorAll("[data-type]")) {
    button.onclick = () => {
      form.type = button.dataset.type;
      for (const other of app.querySelectorAll("[data-type]")) other.setAttribute("aria-checked", String(other === button));
      update();
    };
  }
  $("#pf-ed-qty").oninput = (e) => { form.quantity = e.target.value; update(); };
  $("#pf-ed-price").oninput = (e) => { form.price = e.target.value; update(); };
  $("#pf-ed-fee").oninput = (e) => { form.fee = e.target.value; update(); };
  $("#pf-ed-date").onchange = (e) => { const t = new Date(e.target.value).getTime(); if (Number.isFinite(t)) form.timestamp = t; };
  const notes = $("#pf-ed-notes");
  const grow = () => { notes.style.height = "auto"; notes.style.height = `${notes.scrollHeight}px`; };
  notes.oninput = () => { form.notes = notes.value; grow(); };
  grow();
  $("#pf-ed-cancel").onclick = close;
  // a second click while the first is saving adds nothing (KaPay iOS 5848fb0 isSaving)
  let saving = false;
  $("#pf-ed-save").onclick = async () => {
    const v = values();
    if (!v.valid || saving) return;
    saving = true;
    const trimmed = form.notes.trim();
    // A transfer with no price is still a complete record.
    const fields = { type: form.type, amountKas: v.quantity, fiatValue: v.total ?? 0, fiatCurrency: editCurrency, timestamp: form.timestamp, notes: trimmed || null };
    try {
      if (existing) await core.updateTransaction(existing.id, fields);
      else await core.addTransaction(fields);
    } finally {
      saving = false;
    }
    close();
  };
  $("#pf-ed-delete")?.addEventListener("click", async () => { await core.deleteTransactions([existing.id]); close(); });
  update();
  if (!existing) $("#pf-ed-qty").focus();
}

function editTransaction(id) { showEditor(id); }

function toLocalInput(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// =================================================================================================
// Add Kaspa Address
// =================================================================================================

/** Add Kaspa Address. Use My Chatting Address fills in the address this account spends from: its buys
 *  and sells, and every network fee it paid for the Fees Spent card (K iOS 1de489f0, owner 2026-12-03:
 *  it was a choice of its own on the +, which did the same thing). */
function showAddAddress() {
  const chatting = chattingAddress?.accountId === store.accountId ? chattingAddress.address : null;
  const s = { input: "", resolving: false, resolved: null, notFound: false, importing: false, progress: "Starting…" };
  let seq = 0;
  const looksRaw = (text) => /^kaspa(test)?:/i.test(text);
  const validRaw = (text) => /^kaspa(test)?:[a-z0-9]{50,90}$/.test(text.toLowerCase());
  const short = (address) => (address.length > 26 ? `${address.slice(0, 16)}...${address.slice(-8)}` : address);
  const effective = () => s.resolved?.address || s.input;
  const canImport = () => !s.importing && (Boolean(s.resolved?.address) || validRaw(s.input));

  const statusHtml = () => {
    if (!s.input) return "";
    if (s.resolving) return '<div class="pf-status muted"><span class="spinner small-spin"></span><span>Looking up username...</span></div>';
    if (s.resolved) return `<div class="pf-status good">${SF.checkCircleFill(13)}<span>Resolves to ${esc(short(s.resolved.address))}</span></div>`;
    if (s.notFound) return `<div class="pf-status muted">${esc(notFoundMessage(s.input, s.results || []))}</div>`;
    if (looksRaw(s.input)) {
      return validRaw(s.input)
        ? `<div class="pf-status good">${SF.checkCircleFill(13)}<span>Valid address</span></div>`
        : `<div class="pf-status bad">${SF.xCircleFill(13)}<span>Invalid address format</span></div>`;
    }
    return "";
  };
  // AddressResolutionCard: the username typed, when one resolved (K iOS 518fdc8c: no reverse
  // lookup any more, .kas was the only one), and the address.
  const cardHtml = () => {
    const address = s.resolved?.address || (validRaw(s.input) ? s.input.toLowerCase() : null);
    if (!address) return "";
    const name = s.resolved?.display || null;
    return `
      <div class="form-row"><div class="pf-resolution">
        <span class="pf-res-avatar">${ICONS.person}</span>
        <span class="pf-res-text"><span class="${name ? "strong" : "muted strong"} ellipsis">${esc(name || "No domain")}</span><span class="mono pf-tiny muted ellipsis">${esc(middle(address, 14))}</span></span>
      </div></div>`;
  };
  const bodyHtml = () => s.importing ? `
    <div class="form-section"><div class="form-card"><div class="form-row pf-progress"><span class="spinner small-spin"></span><span class="muted" id="pf-addr-progress">${esc(s.progress)}</span></div></div></div>` : `
    <div class="form-section">
      <div class="form-card">
        <textarea id="pf-addr" class="mono recipient" rows="2" placeholder="kaspa:qr... or username" spellcheck="false" autocapitalize="off" autocomplete="off">${esc(s.input)}</textarea>
        <div id="pf-addr-extra">${cardHtml()}${statusHtml() ? `<div class="form-row">${statusHtml()}</div>` : ""}</div>
        <div class="form-row between">
          <button class="link-button" id="pf-addr-paste">${SF.clipboard(16)}<span>Paste</span></button>
          <button class="link-button" id="pf-addr-scan">${SF.qrViewfinder(16)}<span>Scan QR</span></button>
        </div>
        ${chatting ? `<div class="form-row" id="pf-addr-own"${s.input === chatting ? " hidden" : ""}><button class="link-button" id="pf-addr-chatting">${SF.bubbles(16)}<span>Use My Chatting Address</span></button></div>` : ""}
      </div>
      <div class="form-footer">Enter a Kaspa address or a username like name.kachat. Every received transaction on this address becomes a buy, every sent transaction becomes a sell, priced at that day's historical K&#x41;S price. Re-adding the same address later only imports transactions found since the last import.</div>
    </div>`;
  const bar = () => ({
    leading: { label: "Cancel", disabled: s.importing, onClick: () => panel.close() },
    trailing: { label: "Import", strong: true, disabled: !canImport(), onClick: start },
  });
  const panel = openPanel({ title: "Add Kaspa Address", ...bar(), body: bodyHtml(), locked: () => s.importing });
  const refreshExtra = () => {
    const extra = panel.body.querySelector("#pf-addr-extra");
    if (extra) extra.innerHTML = `${cardHtml()}${statusHtml() ? `<div class="form-row">${statusHtml()}</div>` : ""}`;
    const own = panel.body.querySelector("#pf-addr-own");
    if (own) own.hidden = s.input === chatting;
    panel.setBar(bar());
  };
  const onInput = (raw) => {
    s.input = String(raw || "").trim();
    s.resolved = null; s.notFound = false; s.resolving = false;
    const mine = ++seq;
    if (s.input && !looksRaw(s.input) && looksLikeName(s.input)) {
      s.resolving = true;
      setTimeout(async () => {
        if (mine !== seq) return;
        let winner = null;
        let results = [];
        try { results = await resolveEverywhere(s.input); winner = primaryResolution(results); } catch { winner = null; }
        s.results = results;
        if (mine !== seq) return; // the field moved on while this was in flight
        s.resolving = false;
        s.resolved = winner?.address ? { address: winner.address, display: winner.display } : null;
        s.notFound = !s.resolved;
        refreshExtra();
      }, 300);
    }
    refreshExtra();
  };
  const fill = (text) => {
    let value = String(text || "").trim();
    if (/^kaspa(test)?:/i.test(value)) value = value.split("?")[0];
    const field = panel.body.querySelector("#pf-addr");
    if (field) field.value = value;
    onInput(value);
  };
  const bind = () => {
    const field = panel.body.querySelector("#pf-addr");
    if (!field) return;
    field.oninput = () => onInput(field.value);
    panel.body.querySelector("#pf-addr-paste").onclick = async () => {
      try { fill(await navigator.clipboard.readText()); } catch { pfToast("Couldn't read the clipboard", { error: true }); }
    };
    const own = panel.body.querySelector("#pf-addr-chatting");
    if (own) own.onclick = () => fill(chatting);
    panel.body.querySelector("#pf-addr-scan").onclick = async () => {
      const text = await scanQr({ title: "Scan QR Code", hint: "Point camera at a Kaspa address" });
      if (text && panel.isOpen() && !s.importing) fill(text);
    };
    field.focus();
  };
  async function start() {
    if (!canImport()) return;
    const address = effective();
    s.importing = true;
    s.progress = "Starting…";
    panel.setBody(bodyHtml());
    panel.setBar(bar());
    try {
      const result = await core.importAddress(address, (text) => {
        s.progress = text;
        const el = panel.body.querySelector("#pf-addr-progress");
        if (el) el.textContent = text;
      }, { swapHistory: await accountSwapHistory(), isOwnAddress: await accountOwnAddress() });
      s.importing = false;
      panel.close();
      let message = `Imported ${result.imported} transaction${result.imported === 1 ? "" : "s"}`;
      if (result.feeCount > 0) message += `. Network fees counted: ${result.feeCount}`;
      if (result.missingPriceCount > 0) message += `. Prices for ${result.missingPriceCount} are still loading and will fill in automatically`;
      if (result.incomplete) message += ". Some history couldn't be fetched, re-add this address later to import the rest";
      pfToast(message, { duration: message.length > 40 ? 3200 : 1600 });
    } catch (error) {
      s.importing = false;
      panel.close();
      pfToast(error instanceof core.ImportError ? error.message : "Import failed.", { error: true, duration: 2600 });
    }
  }
  bind();
}

// =================================================================================================
// CSV
// =================================================================================================

function exportCsv() {
  const built = core.buildCsv();
  if (!built) { pfToast("Nothing to export yet. Add a transaction first", { error: true }); return; }
  try {
    const url = URL.createObjectURL(new Blob([built.csv], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = built.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch {
    pfToast("Export failed. Couldn't write the CSV file", { error: true });
  }
}

// In the toolbar popup a file picker takes focus away and the popup closes under it, so the CSV
// import happens in the tab view: the popup offers to open it there, straight on this sheet.
const IMPORT_PARAM = "portfolio";
function importCsv() {
  if (!isTab) {
    showAlert({
      title: "Import CSV",
      message: "Picking a file closes this popup. Open K in a tab to import the CSV there.",
      confirmLabel: "Open in Tab",
      cancelLabel: "Cancel",
      onConfirm: async () => {
        await ext.tabs.create({ url: ext.runtime.getURL(`popup.html?view=tab&${IMPORT_PARAM}=import`) });
        window.close();
      },
    });
    return;
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".csv,text/csv,text/plain";
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    let result = { count: 0, portfolioNames: [] };
    try { result = await core.importCsv(await file.text()); } catch { /* nothing imported */ }
    pfToast(importMessage(result), { error: result.count === 0 });
  };
  input.click();
}

/** The toast after a CSV import: how many rows, and into which portfolio (iOS 59593af). */
function importMessage(result) {
  if (!result.count) return "Import failed. Check the CSV format";
  const rows = result.count === 1 ? "1 transaction" : `${result.count} transactions`;
  return result.portfolioNames.length ? `Imported ${rows} into ${result.portfolioNames.join(", ")}` : `Imported ${rows}`;
}

// The tab opened by "Open in Tab" lands on the Portfolio with its actions up, once the wallet
// is unlocked and the Wallet tab has drawn.
if (isTab && new URLSearchParams(location.search).get(IMPORT_PARAM) === "import") {
  let done = false;
  onRender((screen) => {
    if (done || screen !== "home") return;
    done = true;
    setTimeout(async () => {
      dock.selectTab("portfolio");
      history.replaceState(null, "", location.pathname + "?view=tab");
      setTimeout(showActions, 50);
    }, 0);
  });
}

// =================================================================================================
// Add to Portfolio (from a transaction's actions sheet)
// =================================================================================================

/**
 * iOS AddToPortfolioSheet, opened from a transaction's actions sheet.
 * @param {{txid:string, direction:"in"|"out", amountSompi:bigint, time:number, sourceAddress:string, onDone:Function}} opts
 */
export async function showAddToPortfolio(opts) {
  await core.loadStore();
  openAddToPortfolio({
    isSwap: false,
    shownId: opts.txid,
    sourceTxId: opts.txid,
    // under its txid, or as the swap it was part of, added from Buy/Sell History (K iOS 46bde0ad
    // portfolioKeys(forKaspaTxId:), audit 2026-12-01-2 M11)
    keys: [opts.txid, ...portfolioKeysForKaspaTxId(opts.txid, await accountSwapHistory())],
    sourceAddress: opts.sourceAddress,
    amountKas: Number(BigInt(opts.amountSompi ?? 0)) / 1e8,
    type: opts.direction === "out" ? "sell" : "buy",
    timestamp: opts.time || Date.now(),
    pricePerKas: null,
    // its transaction ID, as an import's entry has (K iOS bbb15042 AddToPortfolioSheet)
    notes: /^[0-9a-f]{64}$/i.test(String(opts.txid || "")) ? String(opts.txid) : "",
  }, opts);
}

/** The same two steps for a swap from Buy/Sell History (K iOS 5d9bb760 SwapService.portfolioCandidate,
 *  owner 2026-12-01). `swap`: the order as saved. `onAdded({ id, name })`: once a portfolio holds it. */
export async function showAddSwapToPortfolio(swap, { onAdded = null, onDone = null } = {}) {
  await core.loadStore();
  const candidate = swapPortfolioCandidate(swap, { currency: store.currency });
  if (!candidate) { pfToast(SWAP_PORTFOLIO_TEXT.unreadable, { error: true }); return; }
  openAddToPortfolio(candidate, { onAdded, onDone });
}

/** Which portfolio, then what is recorded, to check and change. `candidate`: swapPortfolioCandidate's
 *  shape. With no portfolio the first step makes one (K iOS 5213b7a2 createFirstPortfolio). */
function openAddToPortfolio(candidate, { onAdded = null, onDone = null } = {}) {
  const s = {
    step: "choose",
    selected: core.activePortfolio(),
    type: candidate.type,
    amountText: core.trimmedTwo(candidate.amountKas),
    // a dollar swap brings its own price when the app counts in dollars
    priceText: candidate.pricePerKas != null ? core.trimmedTwo(candidate.pricePerKas, 6) : "",
    date: candidate.timestamp,
    notes: candidate.notes,
    lookingUp: candidate.pricePerKas == null,
    duplicate: false,
  };
  let added = null;
  const summaryLine = `${candidate.type === "sell" ? "Sent" : "Received"} ${core.kas(candidate.amountKas)} on ${core.dateTimeText(candidate.timestamp)}`;
  const duplicates = () => new Set(candidate.keys.flatMap((key) => [...core.portfolioIdsContaining(key)]));
  const amount = () => core.parsePortfolioNumber(s.amountText);
  const pricePer = () => core.parsePortfolioNumber(s.priceText);
  const total = () => (amount() != null && pricePer() != null ? amount() * pricePer() : null);

  const createHtml = () => `
    <div class="form-section">
      <div class="form-header">${esc(NO_PORTFOLIO_TEXT.createTitle)}</div>
      <div class="form-card">
        <div class="form-row"><input class="plain-input" id="pf-atp-name" placeholder="${esc(NO_PORTFOLIO_TEXT.nameField)}" maxlength="40" value="${esc(core.SEED_NAME)}" autocomplete="off" /></div>
        <button class="form-row pf-form-button center strong" id="pf-atp-create">${esc(NO_PORTFOLIO_TEXT.createButton)}</button>
      </div>
      <div class="form-footer">${esc(NO_PORTFOLIO_TEXT.footer)}</div>
    </div>`;
  const chooseHtml = () => `
    <div class="form-section">
      <div class="form-header">Which portfolio?</div>
      <div class="form-card">
        ${core.portfolios().map((p) => `
          <button class="form-row pf-choose-row" data-choose="${esc(p.id)}">
            <span class="pf-choose-text"><span>${esc(p.name)}</span>
              ${duplicates().has(p.id) ? `<span class="pf-tag orange">${SF.warnFill(10)}Already added</span>` : p.id === core.activeId() ? '<span class="pf-tag accent">Current</span>' : ""}
            </span>
            <span class="muted">${SF.chevronRight(11)}</span>
          </button>`).join("")}
      </div>
      <div class="form-footer">${esc(summaryLine)}</div>
    </div>`;

  const detailsHtml = () => `
    ${s.duplicate ? `<div class="form-section"><div class="form-card"><div class="form-row pf-dup">${SF.warnFill(14)}<span>This transaction is already in ${esc(s.selected?.name || "this portfolio")}. Adding it again will double-count it.</span></div></div></div>` : ""}
    <div class="form-section">
      <div class="form-header">Type</div>
      <div class="form-card"><div class="form-row">
        ${typePickerHtml("data-atype", s.type)}
      </div></div>
    </div>
    <div class="form-section">
      <div class="form-header">Amount and price</div>
      <div class="form-card">
        <label class="form-row pf-field-row"><span>Amount</span><input id="pf-atp-amount" inputmode="decimal" placeholder="0" value="${esc(s.amountText)}" autocomplete="off" /></label>
        <label class="form-row pf-field-row"><span>Price per K&#x41;S</span><span id="pf-atp-spin">${s.lookingUp ? '<span class="spinner small-spin"></span>' : ""}</span><input id="pf-atp-price" inputmode="decimal" placeholder="0" value="${esc(s.priceText)}" autocomplete="off" /></label>
        <div class="form-row between" id="pf-atp-total-row" ${total() != null ? "" : "hidden"}><span>Total</span><span class="muted" id="pf-atp-total">${total() != null ? esc(core.currency(total())) : ""}</span></div>
      </div>
    </div>
    <div class="form-section">
      <div class="form-header">Date</div>
      <div class="form-card"><label class="form-row pf-field-row"><span>Date</span><input id="pf-atp-date" type="datetime-local" class="pf-date" value="${esc(toLocalInput(s.date))}" /></label></div>
    </div>
    <div class="form-section">
      <div class="form-header">Note</div>
      <div class="form-card"><div class="form-row"><textarea id="pf-atp-notes" class="plain-input pf-notes" rows="1" placeholder="Optional">${esc(s.notes)}</textarea></div></div>
    </div>
    <div class="form-section">
      <div class="form-header">${candidate.isSwap ? "Swap" : "Transaction"}</div>
      <div class="form-card"><div class="form-row"><span class="mono pf-tiny muted ellipsis pf-txid">${esc(middle(candidate.shownId))}</span></div></div>
      <div class="form-footer">Recorded with the row, so this transaction is recognised if you add it again.</div>
    </div>`;

  const panel = openPanel({
    title: "Add to Portfolio",
    onClose: () => {
      if (added) showAddedCapsule(added.name);
      if (added) onAdded?.({ id: added.id, name: added.name });
      onDone?.();
    },
  });
  const confirmItem = () => ({ label: "Confirm", strong: true, disabled: !(amount() > 0), onClick: confirm });
  const toChoose = () => {
    s.step = "choose";
    panel.setBar({ title: "Add to Portfolio", leading: { label: "Cancel", onClick: () => panel.close() }, trailing: null });
    if (!core.portfolios().length) {
      panel.setBody(createHtml());
      const input = panel.body.querySelector("#pf-atp-name");
      const button = panel.body.querySelector("#pf-atp-create");
      const create = async () => {
        if (!input.value.trim() || button.disabled) return;
        button.disabled = true;
        const made = await core.addPortfolio(input.value);
        if (!made || !panel.isOpen()) { button.disabled = false; return; }
        s.selected = made;
        s.duplicate = false;
        toDetails();
      };
      input.oninput = () => { button.disabled = !input.value.trim(); };
      input.onkeydown = (event) => { if (event.key === "Enter") create(); };
      button.onclick = create;
      return;
    }
    panel.setBody(chooseHtml());
    for (const row of panel.body.querySelectorAll("[data-choose]")) {
      row.onclick = () => {
        s.selected = core.portfolioById(row.dataset.choose);
        s.duplicate = duplicates().has(s.selected.id);
        toDetails();
      };
    }
  };
  const updateTotal = () => {
    const row = panel.body.querySelector("#pf-atp-total-row");
    if (!row) return;
    row.hidden = total() == null;
    panel.body.querySelector("#pf-atp-total").textContent = total() != null ? core.currency(total()) : "";
    panel.setBar({ trailing: confirmItem() });
  };
  const toDetails = () => {
    s.step = "details";
    panel.setBar({ title: "Transaction Details", leading: { label: "Back", onClick: toChoose }, trailing: confirmItem() });
    panel.setBody(detailsHtml());
    for (const button of panel.body.querySelectorAll("[data-atype]")) {
      button.onclick = () => {
        s.type = button.dataset.atype;
        for (const other of panel.body.querySelectorAll("[data-atype]")) other.setAttribute("aria-checked", String(other === button));
      };
    }
    panel.body.querySelector("#pf-atp-amount").oninput = (e) => { s.amountText = e.target.value; updateTotal(); };
    panel.body.querySelector("#pf-atp-price").oninput = (e) => { s.priceText = e.target.value; updateTotal(); };
    panel.body.querySelector("#pf-atp-date").onchange = (e) => { const t = new Date(e.target.value).getTime(); if (Number.isFinite(t)) s.date = t; };
    const notes = panel.body.querySelector("#pf-atp-notes");
    notes.oninput = () => { s.notes = notes.value; notes.style.height = "auto"; notes.style.height = `${notes.scrollHeight}px`; };
  };
  // one row however many times Confirm is clicked (KaPay iOS 5848fb0 isSaving)
  let saving = false;
  async function confirm() {
    const a = amount();
    if (!s.selected || !(a > 0) || core.kasToSompiString(a) == null || saving) return;
    saving = true;
    const trimmed = s.notes.trim();
    try {
      const row = await core.addTransaction({
        type: s.type, amountKas: a, fiatValue: total() ?? 0, timestamp: s.date, notes: trimmed ? s.notes : null,
        portfolioId: s.selected.id, sourceAddress: candidate.sourceAddress, sourceTxId: candidate.sourceTxId,
        // no price yet (the lookup still spinning or failed) goes in unpriced, its value filled in by
        // its date (K e0ecf6ec) - a transaction too, not only a swap: it was saved at 0 with no marker
        // (audit 2026-12-05 P5). The marker goes after whatever note it has.
        pricePending: s.type !== "transfer" && pricePer() == null,
      });
      // the portfolio went meanwhile (another window): nothing was added
      if (!row) { pfToast("That portfolio is gone. Pick another.", { error: true }); toChoose(); return; }
    } finally {
      saving = false;
    }
    added = s.selected;
    panel.close();
  }
  toChoose();

  if (!s.lookingUp) return;
  // The price on the day it happened; filled only if the field is still empty when it lands.
  core.historicalPrice(candidate.timestamp).then((value) => {
    s.lookingUp = false;
    if (!panel.isOpen()) return;
    const spin = panel.body.querySelector("#pf-atp-spin");
    if (spin) spin.innerHTML = "";
    if (value == null || s.priceText) return;
    s.priceText = core.trimmedTwo(value, 6);
    const field = panel.body.querySelector("#pf-atp-price");
    if (field && !field.value) { field.value = s.priceText; updateTotal(); }
  });
}

/** Middle truncation for a txid on one line. */
function middle(text, keep = 14) {
  const value = String(text || "");
  return value.length > keep * 2 + 1 ? `${value.slice(0, keep)}…${value.slice(-keep)}` : value;
}

/** PortfolioAddedCapsule: "Added to <name>", bottom-anchored, gone after 2.2 s. */
function showAddedCapsule(name) {
  pfToast(`Added to ${name}`, { duration: 2200 });
  document.querySelector(".pf-toast")?.classList.add("added");
}
