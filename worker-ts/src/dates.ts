/** Calendar helpers on ISO strings (YYYY-MM-DD / YYYY-MM): what dateutil's
 * relativedelta(months=n) does in the Python backend. */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}${d === undefined ? "" : `-${String(Math.min(d, last)).padStart(2, "0")}`}`;
}

export const firstOfMonth = (iso: string): string => `${iso.slice(0, 7)}-01`;

export const monthsBetween = (start: string, end: string): number => {
  const [ys, ms] = start.split("-").map(Number);
  const [ye, me] = end.split("-").map(Number);
  return (ye - ys) * 12 + me - ms;
};

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Python's sum() over floats (3.12+): Neumaier-compensated, left to right,
 * so results match the Python backend to the last bit. */
export function sum(values: Iterable<number>): number {
  let total = 0;
  let c = 0;
  for (const x of values) {
    const t = total + x;
    c += Math.abs(total) >= Math.abs(x) ? (total - t) + x : (x - t) + total;
    total = t;
  }
  return c && Number.isFinite(c) ? total + c : total;
}
