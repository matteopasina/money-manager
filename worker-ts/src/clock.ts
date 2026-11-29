/** "Now" for the app (port of backend.ports.Clock / worker.ZonedClock). Dates
 * the user sees ("today", the current month) are in the configured timezone;
 * Workers run in UTC. */
export interface Clock {
  now(): Date;
  /** UTC, as Python's datetime.now(UTC).isoformat(): 2026-11-15T12:00:00+00:00. */
  nowIso(): string;
  /** A UTC instant in Python's aware isoformat (microseconds only when non-zero). */
  iso(d: Date): string;
  /** isoformat(timespec="seconds"). */
  isoSeconds(d: Date): string;
  /** Local wall-clock time, naive, as Python's local_now().isoformat(). */
  localNowIso(): string;
  /** YYYY-MM-DD in the app's timezone. */
  today(): string;
  /** YYYY-MM-DD of a UTC instant in a timezone (default: UTC). */
  dateIn(d: Date, timeZone?: string): string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

export function wall(date: Date, timeZone: string): string {
  if (timeZone === "UTC") return date.toISOString().slice(0, 19);
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    formatters.set(timeZone, fmt);
  }
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

const micros = (d: Date): string => (d.getUTCMilliseconds() ? `.${String(d.getUTCMilliseconds() * 1000).padStart(6, "0")}` : "");

export class ZonedClock implements Clock {
  /** `source` pins "now" (tests move it forward like freezegun's tick()). */
  constructor(private readonly timeZone = "UTC", private readonly source: () => Date = () => new Date()) {}

  now(): Date {
    return new Date(this.source().getTime());
  }

  iso(d: Date): string {
    return `${wall(d, "UTC")}${micros(d)}+00:00`;
  }

  isoSeconds(d: Date): string {
    return `${wall(d, "UTC")}+00:00`;
  }

  nowIso(): string {
    return this.iso(this.now());
  }

  localNowIso(): string {
    const d = this.now();
    return `${wall(d, this.timeZone)}${micros(d)}`;
  }

  today(): string {
    return wall(this.now(), this.timeZone).slice(0, 10);
  }

  dateIn(d: Date, timeZone = "UTC"): string {
    return wall(d, timeZone).slice(0, 10);
  }
}

/** datetime.fromisoformat for the timestamps the app writes (aware or naive-UTC). */
export function parseIso(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s.trim());
  if (!m) throw new Error(`Invalid isoformat string: '${s}'`);
  const [, y, mo, d, h = "0", mi = "0", sec = "0", frac = "0", tz] = m;
  let ms = Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec, Math.floor(Number(frac.padEnd(6, "0")) / 1000));
  if (tz && tz !== "Z") {
    const sign = tz[0] === "-" ? -1 : 1;
    const digits = tz.slice(1).replace(":", "");
    ms -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
  }
  return new Date(ms);
}
