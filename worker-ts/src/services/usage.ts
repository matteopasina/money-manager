/** Local, privacy-first usage monitoring (port of backend/services/usage.py).
 * Every field is validated against a strict shape; anything else is dropped,
 * so amounts, names, free text, query strings and coordinates are never stored. */
import type { Container } from "../context";
import { ACTIONS, FORMS, PAGES } from "../generated/usageCatalog";
import { floatRepr, inc, mostCommon, pyRound, sortBy } from "../py";

export const RETENTION_DAYS = 180;
export const MAX_BATCH = 100;
const SETTING_KEY = "usage_tracking_enabled";
const KINDS = new Set(["page_view", "page_leave", "action", "form_start", "form_submit", "form_abandon", "error", "env"]);

// Python's re.match(...$) also accepts one trailing newline.
const SLUG = /^[a-z][a-z0-9_.-]{0,47}\n?$/;
const PAGE = /^\/[a-z0-9/:_-]{0,63}\n?$/;
const THEME = /^[a-z]{2,16}\/(light|dark)\n?$/;
const ERROR_SOURCES = new Set(["window", "promise", "boundary", "api", "chart", "map"]);

/** Path only: strip query/fragment, lower-case, numeric segments → :id. */
export function normalizePage(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  const path = raw.split("?")[0].split("#")[0].toLowerCase().replace(/\/+$/, "") || "/";
  const out = path.split("/").map((seg) => (/^\d+$/.test(seg) ? ":id" : seg)).join("/");
  return PAGE.test(out) ? out : null;
}

function slug(raw: unknown): string | null {
  // Three or more digits in a row look like an amount or an id: never stored.
  return typeof raw === "string" && SLUG.test(raw) && !/\d{3,}/.test(raw) ? raw : null;
}

function int(raw: unknown, lo: number, hi: number): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const v = Math.trunc(raw);
  return lo <= v && v <= hi ? v : null;
}

interface Event {
  kind: string;
  page: string;
  session: string | null;
  target: string | null;
  ref: string | null;
  duration_ms: number | null;
  vw: number | null;
  vh: number | null;
  theme: string | null;
  status: number | null;
}

export function sanitizeEvent(raw: unknown): Event | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.kind !== "string" || !KINDS.has(r.kind)) return null;
  const kind = r.kind;
  const page = normalizePage(r.page);
  if (page === null) return null;
  const e: Event = { kind, page, session: null, target: null, ref: null, duration_ms: null, vw: null, vh: null, theme: null, status: null };
  if (typeof r.session === "string" && /^[a-f0-9]{8,32}$/.test(r.session)) e.session = r.session;
  if (["action", "form_start", "form_submit", "form_abandon", "error"].includes(kind)) {
    e.target = slug(r.target);
    if (e.target === null) return null;
  }
  if (kind === "page_view") e.ref = normalizePage(r.ref);
  if (kind === "page_leave" || kind === "form_abandon") e.duration_ms = int(r.duration_ms, 0, 24 * 3600 * 1000);
  if (kind === "env") {
    // Rounded to 10 px: enough for layout decisions, useless as a fingerprint.
    const vw = int(r.vw, 0, 10000);
    const vh = int(r.vh, 0, 10000);
    e.vw = vw === null ? null : pyRound(vw, -1);
    e.vh = vh === null ? null : pyRound(vh, -1);
    e.theme = typeof r.theme === "string" && THEME.test(r.theme) ? r.theme : null;
  }
  if (kind === "error") {
    e.ref = typeof r.source === "string" && ERROR_SOURCES.has(r.source) ? r.source : null;
    e.status = int(r.status, 100, 599);
  }
  return e;
}

export const isEnabled = async (c: Container): Promise<boolean> => (await c.settings.get(SETTING_KEY, "true")) !== "false";

const cutoff = (c: Container, days: number): string => c.clock.isoSeconds(new Date(c.clock.now().getTime() - days * 86400_000));

export const purgeOld = (c: Container, days = RETENTION_DAYS): Promise<number> => c.usage.purge(cutoff(c, days));

export async function recordEvents(c: Container, rawEvents: unknown[]) {
  if (!(await isEnabled(c))) return { accepted: 0, dropped: 0, enabled: false };
  const list = rawEvents.slice(0, MAX_BATCH);
  const clean = list.map(sanitizeEvent).filter((e): e is Event => e !== null);
  const ts = c.clock.isoSeconds(c.clock.now());
  await c.usage.add(clean.map((e) => [ts, e.session, e.kind, e.page, e.target, e.ref, e.duration_ms, e.vw, e.vh, e.theme, e.status]),
    cutoff(c, RETENTION_DAYS));
  return { accepted: clean.length, dropped: list.length - clean.length, enabled: true };
}

export const clearEvents = (c: Container): Promise<number> => c.usage.clear();

function viewportBucket(vw: number | null): string {
  if (vw === null) return "sconosciuto";
  return vw < 768 ? "telefono (<768)" : vw < 1200 ? "tablet (768–1199)" : "desktop (≥1200)";
}

const key = (...parts: unknown[]): string => JSON.stringify(parts);
const unkey = (k: string): unknown[] => JSON.parse(k);

/** Aggregated view of the last `days` days. Never returns raw rows. */
export async function summary(c: Container, days = 90) {
  days = Math.max(1, Math.min(days, RETENTION_DAYS));
  const rows = await c.usage.since(cutoff(c, days));
  const views = new Map<string, number>();
  const timeMs = new Map<string, number>();
  const leaves = new Map<string, number>();
  const actions = new Map<string, number>();
  const formStart = new Map<string, number>();
  const formSubmit = new Map<string, number>();
  const formAbandon = new Map<string, number>();
  const errors = new Map<string, number>();
  const transitions = new Map<string, number>();
  const viewports = new Map<string, number>();
  const themes = new Map<string, number>();
  const bySession = new Map<string, string[]>();
  const sessions = new Set<string>();
  for (const r of rows) {
    const { kind, page } = r;
    if (r.session) sessions.add(r.session);
    if (kind === "page_view") {
      inc(views, page);
      if (r.ref && r.ref !== page) inc(transitions, key(r.ref, page));
      if (r.session) {
        if (!bySession.has(r.session)) bySession.set(r.session, []);
        bySession.get(r.session)!.push(page);
      }
    } else if (kind === "page_leave" && r.duration_ms !== null) {
      inc(timeMs, page, r.duration_ms);
      inc(leaves, page);
    } else if (kind === "action") inc(actions, r.target!);
    else if (kind === "form_start") inc(formStart, r.target!);
    else if (kind === "form_submit") inc(formSubmit, r.target!);
    else if (kind === "form_abandon") inc(formAbandon, r.target!);
    else if (kind === "error") inc(errors, key(r.ref || "sconosciuto", r.target, r.status));
    else if (kind === "env") {
      inc(viewports, viewportBucket(r.vw));
      if (r.theme) inc(themes, r.theme);
    }
  }
  const paths = new Map<string, number>();
  for (const seq of bySession.values()) {
    const dedup = seq.filter((p, i) => i === 0 || seq[i - 1] !== p);
    for (let i = 0; i < dedup.length - 2; i++) inc(paths, key(...dedup.slice(i, i + 3)));
  }
  const label = (p: string) => PAGES[p] ?? p;
  const get = (m: Map<string, number>, k: string) => m.get(k) ?? 0;
  const pages = sortBy(new Set([...views.keys(), ...Object.keys(PAGES)]), (p) => [-get(views, p), p]).map((p) => ({
    page: p, label: label(p), views: get(views, p), total_seconds: pyRound(get(timeMs, p) / 1000),
    avg_seconds: get(leaves, p) ? pyRound(get(timeMs, p) / get(leaves, p) / 1000) : null,
  }));
  const actionRows = sortBy(new Set([...actions.keys(), ...Object.keys(ACTIONS)]), (a) => [-get(actions, a), a])
    .map((a) => ({ action: a, label: ACTIONS[a] ?? a, count: get(actions, a) }));
  const forms = sortBy(new Set([...formStart.keys(), ...formSubmit.keys(), ...formAbandon.keys()]),
    (f) => [-get(formAbandon, f), -get(formStart, f), f])
    .map((f) => ({ form: f, label: FORMS[f] ?? f, started: get(formStart, f), submitted: get(formSubmit, f), abandoned: get(formAbandon, f) }));
  let errorTotal = 0;
  for (const n of errors.values()) errorTotal += n;
  return {
    days,
    enabled: await isEnabled(c),
    events: rows.length,
    sessions: sessions.size,
    first_event: rows.length ? rows[0].ts : null,
    pages,
    never_visited: pages.filter((p) => p.views === 0).map((p) => p.label),
    actions: actionRows,
    never_used_actions: actionRows.filter((a) => a.count === 0).map((a) => a.label),
    forms,
    transitions: mostCommon(transitions, 10).map(([k, n]) => {
      const [a, b] = unkey(k) as string[];
      return { from: label(a), to: label(b), count: n };
    }),
    paths: mostCommon(paths, 8).map(([k, n]) => ({ steps: (unkey(k) as string[]).map(label), count: n })),
    errors: mostCommon(errors, 15).map(([k, n]) => {
      const [s, kind, st] = unkey(k);
      return { source: s, kind, status: st, count: n };
    }),
    error_total: errorTotal,
    viewports: mostCommon(viewports).map(([b, n]) => ({ bucket: b, count: n })),
    themes: mostCommon(themes).map(([t, n]) => ({ theme: t, count: n })),
  };
}

type Cell = string | number | null | { float: number };
const cell = (v: Cell): string => (v === null ? "—" : typeof v === "object" ? floatRepr(v.float) : String(v));

export async function summaryMarkdown(c: Container, days = 90): Promise<string> {
  const s = await summary(c, days);
  const today = c.clock.nowIso().slice(0, 10);
  const out = [`# Fuoco — riepilogo di utilizzo (${today})`, "",
    `Ultimi ${s.days} giorni · ${s.events} eventi · ${s.sessions} sessioni` + (s.first_event ? ` · primo evento ${s.first_event.slice(0, 10)}` : ""),
    "", "Dati aggregati e locali: nessun importo, descrizione, nome di conto, testo libero o coordinata.",
    "Usalo come punto di partenza per la prossima revisione UX (docs/ux-review/).", ""];
  if (!s.enabled) out.push("> La raccolta è disattivata in Preferenze.", "");
  const table = (headers: string[], rows: Cell[][]) => {
    if (!rows.length) {
      out.push("_Nessun dato._", "");
      return;
    }
    out.push(`| ${headers.join(" | ")} |`, `|${"---|".repeat(headers.length)}`);
    for (const r of rows) out.push(`| ${r.map(cell).join(" | ")} |`);
    out.push("");
  };
  const visited = s.pages.filter((p) => p.views);
  out.push("## Pagine più usate");
  table(["Pagina", "Visite", "Tempo totale (min)", "Tempo medio (s)"],
    visited.slice(0, 12).map((p) => [p.label, p.views, { float: pyRound(p.total_seconds / 60, 1) }, p.avg_seconds]));
  out.push("## Pagine mai visitate");
  out.push(...(s.never_visited.length ? s.never_visited.map((p) => `- ${p}`) : ["_Tutte le pagine sono state visitate._"]));
  out.push("");
  const used = s.actions.filter((a) => a.count);
  out.push("## Azioni principali più usate");
  table(["Azione", "Clic"], used.slice(0, 15).map((a) => [a.label, a.count]));
  out.push("## Azioni meno usate (almeno un clic)");
  table(["Azione", "Clic"], [...used].sort((a, b) => a.count - b.count).slice(0, 8).map((a) => [a.label, a.count]));
  out.push("## Azioni mai usate");
  out.push(...(s.never_used_actions.length ? s.never_used_actions.map((a) => `- ${a}`) : ["_Nessuna._"]));
  out.push("");
  out.push("## Moduli");
  table(["Modulo", "Iniziati", "Inviati", "Abbandonati"], s.forms.map((f) => [f.label, f.started, f.submitted, f.abandoned]));
  out.push("## Percorsi frequenti");
  table(["Percorso", "Volte"], s.paths.map((p) => [p.steps.join(" → "), p.count]));
  out.push("## Passaggi tra pagine");
  table(["Da", "A", "Volte"], s.transitions.map((t) => [t.from, t.to, t.count]));
  out.push(`## Errori (${s.error_total})`);
  table(["Origine", "Tipo", "Stato HTTP", "Volte"], s.errors.map((e) => [e.source as string, e.kind as string, e.status as number, e.count]));
  out.push("## Schermi e temi");
  table(["Schermo", "Sessioni"], s.viewports.map((v) => [v.bucket, v.count]));
  table(["Tema", "Sessioni"], s.themes.map((t) => [t.theme, t.count]));
  out.push("## Domande per la prossima revisione", "",
    "- Le pagine mai visitate servono ancora, o vanno rese più trovabili?",
    "- I moduli con molti abbandoni chiedono troppo, o arrivano nel momento sbagliato?",
    "- Il rapporto telefono/desktop giustifica le priorità del layout attuale?",
    "- Gli errori ricorrenti hanno una causa comune?", "");
  return out.join("\n");
}
