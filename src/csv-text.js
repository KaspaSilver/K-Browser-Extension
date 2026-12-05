// A text cell of the portfolio's CSV export, safe to open in a spreadsheet: Excel, Numbers and
// Google Sheets run a cell starting with = + - @ (or a tab or carriage return) as a formula, so a
// note or portfolio name like that is written with a leading ' - the spreadsheets' own "this is
// text" mark, which they don't show. Text that already starts with ' before such a character gets
// one more, so the import can take exactly one off and every note comes back as it was. Numbers
// are never passed through here: "-1.0" stays a number. No DOM: tools/test-csv-text.mjs.

const FORMULA = /^'*[=+\-@\t\r]/;

/** `value` as the inside of a quoted CSV field: a formula-looking start defused, quotes doubled. */
export function csvText(value) {
  const text = String(value ?? "");
  return (FORMULA.test(text) ? `'${text}` : text).replace(/"/g, '""');
}

/** A text field read back from this app's own export: the ' `csvText` added taken off. */
export function csvTextBack(value) {
  const text = String(value ?? "");
  return text.startsWith("'") && FORMULA.test(text) ? text.slice(1) : text;
}

// --- Which rows an import replaces (iOS PortfolioViewModel.importCsv, KaPay iOS 1652437) -----------
//
// A row in the file replaces a row the portfolio already had at that time - on the second, since the
// export writes whole seconds and rows from an address import or Add to Portfolio carry
// milliseconds. Only rows from before this import, each at most once: two rows of the same second
// in the file are two transactions.

/** -> take(portfolioId, timestamp, row): the index in `transactions` (the rows before the import) of
 *  the row a file row at `timestamp` (ms) replaces, or -1; each row is handed out once. With `row`
 *  ({ type, amountSompi }) only a row of that type and amount is: another transaction that happened
 *  in the same second isn't overwritten, nor does the file's row take its source (audit 2026-12-05
 *  P11). The amount within a sompi or so, as the export's KAS figure reads back. */
export function csvRowMatcher(transactions) {
  const list = Array.isArray(transactions) ? transactions : [];
  const bySecond = new Map(); // "portfolioId|second" -> indexes still to hand out
  list.forEach((tx, index) => {
    const key = `${tx?.portfolioId}|${Math.floor(Number(tx?.timestamp) / 1000)}`;
    if (!bySecond.has(key)) bySecond.set(key, []);
    bySecond.get(key).push(index);
  });
  const sameRow = (tx, row) => {
    if (!row) return true;
    if (row.type != null && tx?.type !== row.type) return false;
    if (row.amountSompi == null) return true;
    const a = Number(tx?.amountSompi);
    const b = Number(row.amountSompi);
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(1, Math.abs(b) * 1e-12);
  };
  return (portfolioId, timestamp, row = null) => {
    const waiting = bySecond.get(`${portfolioId}|${Math.floor(Number(timestamp) / 1000)}`);
    if (!waiting?.length) return -1;
    const at = waiting.findIndex((index) => sameRow(list[index], row));
    return at < 0 ? -1 : waiting.splice(at, 1)[0];
  };
}
