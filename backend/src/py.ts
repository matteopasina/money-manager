/** Number and string semantics the API has always had (it began as a Python
 * backend): float sums, rounding, float/int parsing, regex word boundaries.
 * The golden snapshots in test/snapshots/ pin them. */

/** repr(float): shortest round-trip digits, Python's layout ("5.0", "1e-05", "1e+16"). */
export function floatRepr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const [mant, expStr] = x.toExponential().split("e");
  const exp = Number(expStr);
  const neg = mant.startsWith("-");
  const digits = mant.replace("-", "").replace(".", "");
  let out: string;
  if (exp >= -5 + 1 && exp < 16) {
    if (exp >= 0) {
      const int = digits.slice(0, exp + 1).padEnd(exp + 1, "0");
      const frac = digits.slice(exp + 1) || "0";
      out = `${int}.${frac}`;
    } else {
      out = `0.${"0".repeat(-exp - 1)}${digits}`;
    }
  } else {
    const m = digits.length > 1 ? `${digits[0]}.${digits.slice(1)}` : digits;
    out = `${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  return neg ? `-${out}` : out;
}

/** round(x, n) for floats: the exact binary value rounded half-even, like CPython. */
export function pyRound(x: number, n = 0): number {
  if (!Number.isFinite(x)) return x;
  if (Math.abs(x) >= 1e21 || n > 20) return x;
  if (n < 0) {
    const p = 10 ** -n;
    return pyRound(x / p, 0) * p;   // only used with ints (vw/vh to tens)
  }
  const exact = Math.abs(x).toFixed(Math.min(100, n + 40));
  const [ip, fp] = exact.split(".");
  const keep = `${ip}${fp.slice(0, n)}`;
  const rest = fp.slice(n);
  let up = rest[0] > "5" || (rest[0] === "5" && /[1-9]/.test(rest.slice(1)));
  if (rest[0] === "5" && !/[1-9]/.test(rest.slice(1))) up = Number(keep.at(-1)) % 2 === 1;   // a true tie
  const digits = BigInt(keep) + (up ? 1n : 0n);
  const s = digits.toString().padStart(n + 1, "0");
  const value = Number(n ? `${s.slice(0, -n)}.${s.slice(-n)}` : s);
  return x < 0 ? -value : value;
}

/** float(str): Python's parser (whitespace, underscores, inf/nan); throws ValueError-like. */
export function pyFloat(raw: string): number {
  const s = raw.trim().toLowerCase();
  if (/^[-+]?(inf|infinity)$/.test(s)) return s.startsWith("-") ? -Infinity : Infinity;
  if (/^[-+]?nan$/.test(s)) return NaN;
  if (!/^[-+]?((\d(_?\d)*)?\.?\d(_?\d)*|\d(_?\d)*\.)(e[-+]?\d(_?\d)*)?$/.test(s)) {
    throw new PyValueError(`could not convert string to float: '${raw}'`);
  }
  return Number(s.replace(/_/g, ""));
}

export class PyValueError extends Error {}

/** str(value) as an f-string prints it: floats via repr, None as "None", bools as True/False. */
export function pyStr(value: unknown, isFloat = false): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return isFloat || !Number.isInteger(value) ? floatRepr(value) : String(value);
  return String(value);
}

/** Python's sum() over floats (3.12+): Neumaier-compensated, left to right. */
export function fsum(values: Iterable<number>): number {
  let total = 0;
  let c = 0;
  for (const x of values) {
    const t = total + x;
    c += Math.abs(total) >= Math.abs(x) ? (total - t) + x : (x - t) + total;
    total = t;
  }
  return c && Number.isFinite(c) ? total + c : total;
}

/** Code-point order, like Python comparing str. */
export const cmp = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);

/** sorted(items, key=...) with tuple keys compared element by element. */
export function sortBy<T>(items: Iterable<T>, key: (t: T) => (string | number | null)[], reverse = false): T[] {
  const arr = [...items];
  const sign = reverse ? -1 : 1;
  return arr.sort((x, y) => {
    const a = key(x);
    const b = key(y);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const c = cmp(a[i] as string, b[i] as string);
      if (c) return c * sign;
    }
    return 0;
  });
}

/** Counter.most_common(n): count desc, ties in insertion order. */
export function mostCommon<K>(counter: Map<K, number>, n?: number): [K, number][] {
  const out = [...counter.entries()].sort((a, b) => b[1] - a[1]);
  return n === undefined ? out : out.slice(0, n);
}

export const inc = <K>(m: Map<K, number>, k: K, by = 1): void => {
  m.set(k, (m.get(k) ?? 0) + by);
};

/** json.dumps(value) with Python's separators and key order; numbers under
 * `floatKeys` are written as floats ("2.0"), others as JS prints them. */
export function pyDumps(value: unknown, floatKeys: Set<string> = new Set(), asFloat = false, ensureAscii = true): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return Number.isNaN(value) ? "NaN" : value > 0 ? "Infinity" : "-Infinity";
    return asFloat || !Number.isInteger(value) ? floatRepr(value) : String(value);
  }
  if (typeof value === "string") return pyString(value, ensureAscii);
  if (Array.isArray(value)) return `[${value.map((v) => pyDumps(v, floatKeys, asFloat, ensureAscii)).join(", ")}]`;
  const entries = Object.entries(value as object);
  return `{${entries.map(([k, v]) => `${pyString(k, ensureAscii)}: ${pyDumps(v, floatKeys, floatKeys.has(k), ensureAscii)}`).join(", ")}}`;
}

function pyString(s: string, ensureAscii: boolean): string {
  const json = JSON.stringify(s);
  if (!ensureAscii) return json;
  return json.replace(/[\u0080-\uffff]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** A Python `re` pattern in JS: `\b` and `\w` are Unicode-aware there. */
export function pyRe(pattern: string, flags = ""): RegExp {
  const W = "[\\p{L}\\p{N}\\p{M}_]";
  const src = pattern.replace(/\\b/g, `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`).replace(/\\w/g, W);
  return new RegExp(src, `${flags}u`);
}

/** str.title(). */
export const pyTitle = (s: string): string =>
  s.replace(/[\p{L}\p{M}]+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

/** max(items, key=...): the first item with the largest key. */
export function maxBy<T>(items: Iterable<T>, key: (t: T) => number): T | undefined {
  let best: T | undefined;
  let bestKey = -Infinity;
  let first = true;
  for (const x of items) {
    const k = key(x);
    if (first || k > bestKey) {
      best = x;
      bestKey = k;
      first = false;
    }
  }
  return best;
}

/** "%.Nf" formatting (Python rounds the exact binary value half-even). */
export const fixed = (x: number, n: number): string => pyRound(x, n).toFixed(n);

/** date.fromisoformat for YYYY-MM-DD (and YYYYMMDD) → epoch days; throws ValueError-like. */
export function isoDays(s: unknown): number {
  if (typeof s !== "string") throw new PyValueError("Invalid isoformat string");
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s);
  if (!m || (s.length !== 10 && s.length !== 8)) throw new PyValueError(`Invalid isoformat string: '${s}'`);
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (mo < 1 || mo > 12 || d < 1 || back.getUTCDate() !== d || y < 1) throw new PyValueError("day is out of range for month");
  return Math.round(t / 86400_000);
}

export const fromDays = (n: number): string => new Date(n * 86400_000).toISOString().slice(0, 10);

/** int(x) as the tools call it on model-sent arguments, with Python's error text. */
export function pyInt(v: unknown): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new PyValueError(Number.isNaN(v) ? "cannot convert float NaN to integer" : "cannot convert float infinity to integer");
    return Math.trunc(v);
  }
  if (typeof v === "string") {
    if (/^\s*[-+]?\d+(_\d+)*\s*$/.test(v)) return Number(v.replace(/_/g, ""));
    throw new PyValueError(`invalid literal for int() with base 10: ${pyRepr(v)}`);
  }
  if (v === null || v === undefined) throw new TypeError("int() argument must be a string, a bytes-like object or a real number, not 'NoneType'");
  throw new TypeError(`int() argument must be a string, a bytes-like object or a real number, not '${Array.isArray(v) ? "list" : "dict"}'`);
}

/** float(x) for model-sent arguments. */
export function pyFloatOf(v: unknown): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") return v;
  if (typeof v === "string") return pyFloat(v);
  throw new TypeError(`float() argument must be a string or a real number, not '${v === null || v === undefined ? "NoneType" : Array.isArray(v) ? "list" : "dict"}'`);
}

/** Python truthiness. */
export const truthy = (v: unknown): boolean =>
  !(v === null || v === undefined || v === false || v === 0 || v === "" || (Array.isArray(v) && !v.length)
    || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0));

/** repr() of a str. */
export const pyRepr = (s: string): string => (s.includes("'") && !s.includes('"') ? `"${s}"` : `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`);

/** str(x) of a JSON value, as `str(inputs.get(...) or "")` sees it. */
export function pyStrValue(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || v === null) return pyStr(v);
  return pyDumps(v).replace(/"/g, "'").replace(/\btrue\b/g, "True").replace(/\bfalse\b/g, "False").replace(/\bnull\b/g, "None");
}
