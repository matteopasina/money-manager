/** The first sheet of an .xlsx workbook as rows of cell values, like openpyxl's
 * load_workbook(read_only=True, data_only=True).worksheets[0].iter_rows(values_only=True):
 * strings, numbers, booleans, Dates for date-formatted cells, null for empty cells. */
import { iter, parseXml, type XmlElement } from "../xml";

export type CellValue = string | number | boolean | Date | null;

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The files of a zip archive, by name (stored and deflated entries). */
export async function unzip(data: Uint8Array): Promise<Map<string, () => Promise<Uint8Array>>> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let eocd = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("File is not a zip file");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const files = new Map<string, () => Promise<Uint8Array>>();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error("Bad zip central directory");
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(data.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const body = data.subarray(start, start + size);
    files.set(name, async () => (method === 0 ? body : method === 8 ? inflateRaw(body) : Promise.reject(new Error("Unsupported zip compression"))));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormat(code: string): boolean {
  const stripped = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, "");
  return /[dmyhs]/i.test(stripped) && !/^general$/i.test(stripped.trim());
}

const textOf = (el: XmlElement): string =>
  el.tag === "t" ? el.text : el.tag === "rPh" ? "" : el.children.map(textOf).join("");

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function excelDate(serial: number, date1904: boolean): Date {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : serial < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30);
  return new Date(epoch + Math.round(serial * 86400_000));
}

export async function sheetRows(data: Uint8Array, limit?: number): Promise<CellValue[][]> {
  const files = await unzip(data);
  const read = async (name: string) => {
    const f = files.get(name);
    return f ? new TextDecoder().decode(await f()) : null;
  };
  const workbook = parseXml((await read("xl/workbook.xml")) ?? "");
  const date1904 = [...iter(workbook, "workbookPr")].some((w) => ["1", "true"].includes(w.attrs.date1904 ?? ""));
  const firstSheet = [...iter(workbook, "sheet")][0];
  const relId = firstSheet?.attrs["r:id"] ?? Object.entries(firstSheet?.attrs ?? {}).find(([k]) => k.endsWith(":id"))?.[1];
  let target = "worksheets/sheet1.xml";
  const rels = await read("xl/_rels/workbook.xml.rels");
  if (rels && relId) {
    const rel = [...iter(parseXml(rels), "Relationship")].find((r) => r.attrs.Id === relId);
    if (rel) target = rel.attrs.Target;
  }
  const sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  const shared: string[] = [];
  const sst = await read("xl/sharedStrings.xml");
  if (sst) for (const si of iter(parseXml(sst), "si")) shared.push(textOf(si));
  const dateStyles = new Set<number>();
  const styles = await read("xl/styles.xml");
  if (styles) {
    const doc = parseXml(styles);
    const custom = new Map<number, string>();
    for (const f of iter(doc, "numFmt")) custom.set(Number(f.attrs.numFmtId), f.attrs.formatCode ?? "");
    const cellXfs = [...iter(doc, "cellXfs")][0];
    (cellXfs?.children ?? []).filter((x) => x.tag === "xf").forEach((xf, i) => {
      const id = Number(xf.attrs.numFmtId ?? 0);
      if (BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) dateStyles.add(i);
    });
  }
  const sheet = parseXml((await read(sheetPath)) ?? "");
  const byRow = new Map<number, Map<number, CellValue>>();
  let maxRow = 0;
  let maxCol = 0;
  const dim = [...iter(sheet, "dimension")][0]?.attrs.ref;
  if (dim && /^[A-Z]+\d+(:[A-Z]+\d+)?$/.test(dim)) {
    const end = dim.split(":").at(-1)!;
    maxRow = Number(end.replace(/^[A-Z]+/, ""));
    maxCol = colIndex(end) + 1;
  }
  for (const row of iter(sheet, "row")) {
    const r = Number(row.attrs.r);
    const cells = new Map<number, CellValue>();
    let next = 0;
    for (const c of row.children.filter((x) => x.tag === "c")) {
      const col = c.attrs.r ? colIndex(c.attrs.r) : next;
      next = col + 1;
      const v = c.children.find((x) => x.tag === "v")?.text ?? null;
      const type = c.attrs.t ?? "n";
      let value: CellValue = null;
      if (type === "s") value = v === null ? null : shared[Number(v)] ?? null;
      else if (type === "inlineStr") value = c.children.filter((x) => x.tag === "is").map(textOf).join("");
      else if (type === "str") value = v;
      else if (type === "b") value = v === null ? null : v === "1";
      else if (type === "e") value = v;
      else if (v !== null && v !== "") {
        const num = Number(v);
        value = dateStyles.has(Number(c.attrs.s ?? 0)) ? excelDate(num, date1904) : num;
      }
      cells.set(col, value);
      maxCol = Math.max(maxCol, col + 1);
    }
    byRow.set(r, cells);
    maxRow = Math.max(maxRow, r);
  }
  const rows: CellValue[][] = [];
  const last = limit === undefined ? maxRow : Math.min(maxRow, limit);
  for (let r = 1; r <= last; r++) {
    const cells = byRow.get(r);
    rows.push(Array.from({ length: maxCol }, (_, i) => cells?.get(i) ?? null));
  }
  return rows;
}
