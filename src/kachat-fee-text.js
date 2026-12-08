// Username Fees' figures as text - no imports, so tools/test-ios-46bde0ad-kusdt-bell.mjs runs it.

/** A figure the source couldn't tell (K iOS 5d9bb760, audit 2026-12-01 M10). */
export const NO_FIGURE = "–";

/** Whole KAS, grouped ("37,222 KAS"); under 100 KAS, two decimals (K iOS 30eefd5b kasText). */
export function feeKasText(sompi, unit = "KAS", locale = undefined) {
  const kas = Number(sompi) / 100_000_000;
  return `${kas.toLocaleString(locale, { useGrouping: true, maximumFractionDigits: kas < 100 ? 2 : 0 })} ${unit}`;
}
