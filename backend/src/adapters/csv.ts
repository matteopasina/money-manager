/** Python's csv.reader (excel dialect) over decoded text: quoted fields,
 * doubled quotes, \r\n / \n / \r line ends, [] for a blank line. */
export function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let atFieldStart = true;
  let inQuotes = false;
  let afterQuote = false;
  let touched = false;   // the current line has content
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        inQuotes = false;
        afterQuote = true;
      } else field += ch;
      continue;
    }
    if (afterQuote && ch === '"') {   // "" inside a quoted field
      field += '"';
      inQuotes = true;
      afterQuote = false;
      continue;
    }
    afterQuote = false;
    if (ch === ",") {
      row.push(field);
      field = "";
      atFieldStart = true;
      touched = true;
    } else if (ch === "\r" || ch === "\n") {
      if (touched || field) {
        row.push(field);
        rows.push(row);
      } else rows.push([]);
      row = [];
      field = "";
      atFieldStart = true;
      touched = false;
      if (ch === "\r" && text[i + 1] === "\n") i++;
    } else if (ch === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      touched = true;
    } else {
      field += ch;
      atFieldStart = false;
      touched = true;
    }
  }
  if (inQuotes) throw new Error("unexpected end of data");
  if (touched || field) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
