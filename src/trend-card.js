// A chart's card (K iOS a512e744 TrendCard, owner 2026-12-02; K-Desktop 032e31d ui/trend-card.js): what
// it is and its figure, the move over the range its chart is on, and the line itself, the whole width;
// a click opens the full chart. The Wallet tab's Kaspa price and Portfolio's Value. Pure markup, so
// tools/test-ios-46bde0ad-portfolio.mjs runs it in node. Styles: portfolio.css.

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const TREND_WIDTH = 320;
export const TREND_HEIGHT = 60;

/** The line's points in the card's box, from `[[ms, value], ...]`: time across, value up. A value that
 *  never moved is a line through the middle, not along the bottom. */
export function trendPoints(points, width = TREND_WIDTH, height = TREND_HEIGHT, inset = 2) {
  if (!points?.length) return [];
  let low = Infinity;
  let high = -Infinity;
  for (const [, value] of points) { if (value < low) low = value; if (value > high) high = value; }
  const start = points[0][0];
  const duration = Math.max(points[points.length - 1][0] - start, 1);
  const room = Math.max(height - inset * 2, 1);
  return points.map(([time, value]) => [
    Math.round((width * (time - start) / duration) * 10) / 10,
    Math.round((inset + room * (high === low ? 0.5 : 1 - (value - low) / (high - low))) * 10) / 10,
  ]);
}

function trendSvg(points, title) {
  // its own per card, so two on one page never share a gradient
  const fill = `trend-fill-${String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  const line = trendPoints(points).map(([x, y]) => `${x} ${y}`).join(" L");
  return `<svg class="trend-line" viewBox="0 0 ${TREND_WIDTH} ${TREND_HEIGHT}" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="${fill}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--kaspa)" stop-opacity=".28"/><stop offset="1" stop-color="var(--kaspa)" stop-opacity=".02"/></linearGradient></defs>
      <path d="M${line} L${TREND_WIDTH} ${TREND_HEIGHT} L0 ${TREND_HEIGHT} Z" fill="url(#${fill})"/>
      <path d="M${line}" fill="none" stroke="var(--kaspa)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </svg>`;
}

/** `id`: the button's. `icon`: trusted markup. `placeholder`: in the line's place while there's too
 *  little to draw; none, and it's still loading. */
export function trendCardHtml({ id, icon, title, value, changePercent = null, rangeLabel = "", points = [], placeholder = "" }) {
  const up = (changePercent ?? 0) >= 0;
  return `<button type="button" class="pf-glass trend-card" id="${esc(id)}">
      <span class="trend-head">
        <span class="trend-icon">${icon}</span>
        <span class="trend-title">${esc(title)}</span>
        <span class="trend-figures">
          <span class="trend-value" data-fit="0.6">${esc(value)}</span>
          ${changePercent == null ? "" : `<span class="trend-change ${up ? "up" : "down"}">${up ? "↑" : "↓"} ${Math.abs(changePercent).toFixed(2)}% <em>${esc(rangeLabel)}</em></span>`}
        </span>
        <svg class="trend-chevron" width="8" height="13" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5l5 5-5 5"/></svg>
      </span>
      <span class="trend-chart">${points.length >= 2 ? trendSvg(points, title) : placeholder ? `<span class="trend-note">${esc(placeholder)}</span>` : '<span class="spinner small-spin"></span>'}</span>
    </button>`;
}
