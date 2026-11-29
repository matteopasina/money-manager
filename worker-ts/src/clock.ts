/** "Now" for the app (port of backend.ports.Clock / worker.ZonedClock). Dates
 * the user sees ("today", the current month) are in the configured timezone;
 * Workers run in UTC. */
export interface Clock {
  now(): Date;
  /** UTC, as Python's datetime.now(UTC).isoformat(): 2026-11-15T12:00:00+00:00. */
  nowIso(): string;
  /** Local wall-clock time, naive (no offset), as Python's local_now().isoformat(). */
  localNowIso(): string;
  /** YYYY-MM-DD in the app's timezone. */
  today(): string;
}

function wall(date: Date, timeZone: string): string {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

const micros = (d: Date): string => (d.getUTCMilliseconds() ? `.${String(d.getUTCMilliseconds() * 1000).padStart(6, "0")}` : "");

export class ZonedClock implements Clock {
  constructor(private readonly timeZone = "UTC", private readonly fixed?: Date) {}

  now(): Date {
    return this.fixed ? new Date(this.fixed) : new Date();
  }

  nowIso(): string {
    const d = this.now();
    return `${wall(d, "UTC")}${micros(d)}+00:00`;
  }

  localNowIso(): string {
    const d = this.now();
    return `${wall(d, this.timeZone)}${micros(d)}`;
  }

  today(): string {
    return wall(this.now(), this.timeZone).slice(0, 10);
  }
}
