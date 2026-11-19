// Minimal RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF, newlines
// inside quotes. Pure (no Node imports), so the page can use it too.

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (c === '"' && field === '' && !wasQuoted) {
      quoted = wasQuoted = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
      wasQuoted = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      wasQuoted = false;
    } else {
      field += c;
    }
  }
  if (field !== '' || wasQuoted || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

// Spreadsheet apps run cells starting with these as formulas. Company and role
// names come from scraped posts, so neutralize them with a leading apostrophe
// (Excel and Sheets hide it) and strip it again on import.
const FORMULA_START = /^[=+\-@\t\r]/;

export const unescapeCell = (v: string) => (/^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v);

function cell(v: string): string {
  const s = FORMULA_START.test(v) ? `'${v}` : v;
  // Quote on ";" too: Excel in semicolon-separator locales splits unquoted
  // cells there, and "x;=HYPERLINK(...)" would become a formula cell.
  return /[",;\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV with a UTF-8 BOM so Excel reads non-ASCII names correctly. */
export function toCsv(rows: string[][]): string {
  return `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
