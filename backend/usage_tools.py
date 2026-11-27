"""Local, privacy-first usage monitoring.

The frontend batches small events (page views, time on page, primary-action
clicks, form starts/submits/abandons, frontend errors, viewport and theme) to
/api/usage/events. They are stored in the ``ui_events`` table of the same
SQLite file and never leave the machine.

Privacy rules enforced here, not just in the frontend:
- every field is validated against a strict shape; anything else is dropped,
  so amounts, descriptions, account names, free text, query strings and
  coordinates cannot be stored even if a caller tries;
- pages are reduced to their path (no query string or fragment), numeric
  segments become ``:id``;
- ``ui_events`` is hidden from run_sql/get_schema (see tools/finance.py) and no
  chat/MCP tool reads it;
- rows older than RETENTION_DAYS are deleted on startup and on every write;
- the ``usage_tracking_enabled`` setting turns collection off server-side.
"""
from __future__ import annotations

import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable

from backend import database as db

RETENTION_DAYS = 180
MAX_BATCH = 100
SETTING_KEY = "usage_tracking_enabled"

KINDS = {"page_view", "page_leave", "action", "form_start", "form_submit", "form_abandon", "error", "env"}

# Catalog: what exists in the app, so the summary can say what is never used.
# Keep in sync with frontend/src/navigation/config.ts and the data-track ids
# (backend/tests/test_usage.py checks the frontend against this catalog).
PAGES: dict[str, str] = {
    "/dashboard": "Il tuo quadro",
    "/transactions": "Movimenti",
    "/transactions/categories": "Categorie e regole",
    "/wealth": "Patrimonio · Vista d’insieme",
    "/wealth/accounts": "Patrimonio · Conti e saldi",
    "/wealth/investments": "Patrimonio · Investimenti",
    "/budgets": "Budget",
    "/projections": "Futuro · Previsioni",
    "/projections/goals": "Futuro · Obiettivi",
    "/movements": "Spostamenti",
    "/financial-helper": "Assistente",
    "/settings/connections": "Impostazioni · Connessioni",
    "/settings/currencies": "Impostazioni · Valute e cambi",
    "/settings/preferences": "Impostazioni · Preferenze",
    "/settings/usage": "Impostazioni · Utilizzo",
    "/import": "Importa",
}

ACTIONS: dict[str, str] = {
    "dashboard.explore-future": "Quadro → Esplora il tuo futuro",
    "dashboard.update-stale": "Quadro → Aggiorna saldi scaduti",
    "dashboard.ask": "Quadro → Chiedi all’assistente",
    "transactions.import": "Movimenti → Importa movimenti",
    "transactions.filters-toggle": "Movimenti → Mostra filtri",
    "transactions.recategorise": "Movimenti → Cambia categoria",
    "categories.create": "Categorie → Crea categoria",
    "categories.delete": "Categorie → Elimina categoria",
    "rules.create": "Regole → Crea regola",
    "wealth.add-balance": "Patrimonio → Aggiungi saldo",
    "wealth.import-balances": "Patrimonio → Importa saldi",
    "stale.unchanged": "Saldi da aggiornare → Invariato",
    "stale.all-unchanged": "Saldi da aggiornare → Tutti invariati",
    "stale.save": "Saldi da aggiornare → Salva",
    "accounts.create": "Conti → Nuovo conto",
    "budgets.create": "Budget → Crea budget",
    "budgets.edit": "Budget → Modifica",
    "budgets.delete": "Budget → Elimina",
    "budgets.toggle": "Budget → Attiva/Disattiva",
    "projections.horizon": "Previsioni → Cambia orizzonte",
    "projections.ask": "Previsioni → Approfondisci con Fuoco",
    "goals.reset": "Obiettivi → Ripristina parametri",
    "movements.period": "Spostamenti → Cambia periodo",
    "movements.import": "Spostamenti → Importa Timeline",
    "assistant.tab": "Assistente → Cambia scheda",
    "assistant.send": "Assistente → Invia messaggio",
    "assistant.clear": "Assistente → Svuota chat",
    "connections.sync-now": "Connessioni → Sincronizza ora",
    "connections.save": "Connessioni → Salva credenziali",
    "preferences.theme": "Preferenze → Tema",
    "preferences.mode": "Preferenze → Chiaro/Scuro",
    "preferences.save-assistant": "Preferenze → Salva assistente",
    "usage.toggle": "Utilizzo → Attiva/disattiva raccolta",
    "usage.clear": "Utilizzo → Cancella dati",
    "usage.export": "Utilizzo → Scarica riepilogo",
    "import.preview": "Importa → Mostra anteprima",
    "import.confirm": "Importa → Conferma importazione",
    "nav.more": "Navigazione → Altro",
}

FORMS: dict[str, str] = {
    "stale-balances": "Saldi da aggiornare",
    "add-balance": "Aggiungi saldo",
    "new-account": "Nuovo conto",
    "new-category": "Nuova categoria",
    "new-rule": "Nuova regola",
    "budget": "Nuovo/modifica budget",
    "goal-params": "Parametri obiettivo",
    "assistant-settings": "Impostazioni assistente",
    "assistant-chat": "Chat assistente",
    "connection-credentials": "Credenziali connessione",
    "import": "Importa file",
}

_SLUG = re.compile(r"^[a-z][a-z0-9_.-]{0,47}$")
_PAGE = re.compile(r"^/[a-z0-9/:_-]{0,63}$")
_THEME = re.compile(r"^[a-z]{2,16}/(light|dark)$")
_ERROR_SOURCES = {"window", "promise", "boundary", "api", "chart", "map"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def normalize_page(raw: Any) -> str | None:
    """Path only: strip query/fragment, lower-case, numeric segments → :id."""
    if not isinstance(raw, str) or not raw.startswith("/"):
        return None
    path = raw.split("?", 1)[0].split("#", 1)[0].lower().rstrip("/") or "/"
    path = "/".join(":id" if seg.isdigit() else seg for seg in path.split("/"))
    return path if _PAGE.match(path) else None


def _slug(raw: Any) -> str | None:
    # Three or more digits in a row look like an amount or an id: never stored.
    if isinstance(raw, str) and _SLUG.match(raw) and not re.search(r"\d{3,}", raw):
        return raw
    return None


def _int(raw: Any, lo: int, hi: int) -> int | None:
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    value = int(raw)
    return value if lo <= value <= hi else None


def sanitize_event(raw: Any) -> dict | None:
    """Return a storable event or None. Unknown keys are ignored, bad values dropped."""
    if not isinstance(raw, dict) or raw.get("kind") not in KINDS:
        return None
    kind = raw["kind"]
    page = normalize_page(raw.get("page"))
    if page is None:
        return None
    event: dict[str, Any] = {"kind": kind, "page": page, "session": None, "target": None,
                             "ref": None, "duration_ms": None, "vw": None, "vh": None,
                             "theme": None, "status": None}
    session = raw.get("session")
    if isinstance(session, str) and re.fullmatch(r"[a-f0-9]{8,32}", session):
        event["session"] = session
    if kind in {"action", "form_start", "form_submit", "form_abandon", "error"}:
        event["target"] = _slug(raw.get("target"))
        if event["target"] is None:
            return None
    if kind == "page_view":
        event["ref"] = normalize_page(raw.get("ref"))
    if kind in {"page_leave", "form_abandon"}:
        event["duration_ms"] = _int(raw.get("duration_ms"), 0, 24 * 3600 * 1000)
    if kind == "env":
        # Rounded to 10 px: enough for layout decisions, useless as a fingerprint.
        vw, vh = _int(raw.get("vw"), 0, 10000), _int(raw.get("vh"), 0, 10000)
        event["vw"] = None if vw is None else round(vw, -1)
        event["vh"] = None if vh is None else round(vh, -1)
        theme = raw.get("theme")
        event["theme"] = theme if isinstance(theme, str) and _THEME.match(theme) else None
    if kind == "error":
        source = raw.get("source")
        event["ref"] = source if source in _ERROR_SOURCES else None
        event["status"] = _int(raw.get("status"), 100, 599)
    return event


def is_enabled() -> bool:
    return db.get_setting(SETTING_KEY, "true") != "false"


def purge_old(conn=None, days: int = RETENTION_DAYS) -> int:
    cutoff = (_now() - timedelta(days=days)).isoformat(timespec="seconds")
    if conn is not None:
        return conn.execute("DELETE FROM ui_events WHERE ts < ?", (cutoff,)).rowcount
    with db.get_connection() as c:
        return c.execute("DELETE FROM ui_events WHERE ts < ?", (cutoff,)).rowcount


def record_events(raw_events: Iterable[Any]) -> dict:
    """Validate and store a batch. Returns accepted/dropped counts."""
    if not is_enabled():
        return {"accepted": 0, "dropped": 0, "enabled": False}
    raw_list = list(raw_events)[:MAX_BATCH]
    clean = [e for e in (sanitize_event(r) for r in raw_list) if e is not None]
    ts = _now().isoformat(timespec="seconds")
    with db.get_connection() as conn:
        conn.executemany(
            "INSERT INTO ui_events (ts, session, kind, page, target, ref, duration_ms, vw, vh, theme, status) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            [(ts, e["session"], e["kind"], e["page"], e["target"], e["ref"], e["duration_ms"],
              e["vw"], e["vh"], e["theme"], e["status"]) for e in clean],
        )
        purge_old(conn)
    return {"accepted": len(clean), "dropped": len(raw_list) - len(clean), "enabled": True}


def clear_events() -> int:
    with db.get_connection() as conn:
        return conn.execute("DELETE FROM ui_events").rowcount


def _viewport_bucket(vw: int | None) -> str:
    if vw is None:
        return "sconosciuto"
    return "telefono (<768)" if vw < 768 else "tablet (768–1199)" if vw < 1200 else "desktop (≥1200)"


def summary(days: int = 90) -> dict:
    """Aggregated view of the last ``days`` days. Never returns raw rows."""
    days = max(1, min(days, RETENTION_DAYS))
    since = (_now() - timedelta(days=days)).isoformat(timespec="seconds")
    with db.get_connection() as conn:
        rows = conn.execute(
            "SELECT ts, session, kind, page, target, ref, duration_ms, vw, theme, status "
            "FROM ui_events WHERE ts >= ? ORDER BY id", (since,)).fetchall()

    views: Counter = Counter()
    time_ms: Counter = Counter()
    leaves: Counter = Counter()
    actions: Counter = Counter()
    form_start: Counter = Counter()
    form_submit: Counter = Counter()
    form_abandon: Counter = Counter()
    errors: Counter = Counter()
    transitions: Counter = Counter()
    viewports: Counter = Counter()
    themes: Counter = Counter()
    by_session: dict[str, list[str]] = defaultdict(list)
    sessions: set[str] = set()
    for r in rows:
        kind, page = r["kind"], r["page"]
        if r["session"]:
            sessions.add(r["session"])
        if kind == "page_view":
            views[page] += 1
            if r["ref"] and r["ref"] != page:
                transitions[(r["ref"], page)] += 1
            if r["session"]:
                by_session[r["session"]].append(page)
        elif kind == "page_leave" and r["duration_ms"] is not None:
            time_ms[page] += r["duration_ms"]
            leaves[page] += 1
        elif kind == "action":
            actions[r["target"]] += 1
        elif kind == "form_start":
            form_start[r["target"]] += 1
        elif kind == "form_submit":
            form_submit[r["target"]] += 1
        elif kind == "form_abandon":
            form_abandon[r["target"]] += 1
        elif kind == "error":
            errors[(r["ref"] or "sconosciuto", r["target"], r["status"])] += 1
        elif kind == "env":
            viewports[_viewport_bucket(r["vw"])] += 1
            if r["theme"]:
                themes[r["theme"]] += 1

    paths: Counter = Counter()
    for seq in by_session.values():
        dedup = [p for i, p in enumerate(seq) if i == 0 or seq[i - 1] != p]
        for i in range(len(dedup) - 2):
            paths[tuple(dedup[i:i + 3])] += 1

    page_label = lambda p: PAGES.get(p, p)  # noqa: E731
    pages = sorted(
        ({"page": p, "label": page_label(p), "views": views[p],
          "total_seconds": round(time_ms[p] / 1000), "avg_seconds": round(time_ms[p] / leaves[p] / 1000) if leaves[p] else None}
         for p in set(views) | set(PAGES)),
        key=lambda x: (-x["views"], x["page"]))
    action_rows = sorted(
        ({"action": a, "label": ACTIONS.get(a, a), "count": actions[a]} for a in set(actions) | set(ACTIONS)),
        key=lambda x: (-x["count"], x["action"]))
    forms = sorted(
        ({"form": f, "label": FORMS.get(f, f), "started": form_start[f], "submitted": form_submit[f],
          "abandoned": form_abandon[f]} for f in set(form_start) | set(form_submit) | set(form_abandon)),
        key=lambda x: (-x["abandoned"], -x["started"], x["form"]))
    return {
        "days": days,
        "enabled": is_enabled(),
        "events": len(rows),
        "sessions": len(sessions),
        "first_event": rows[0]["ts"] if rows else None,
        "pages": pages,
        "never_visited": [p["label"] for p in pages if p["views"] == 0],
        "actions": action_rows,
        "never_used_actions": [a["label"] for a in action_rows if a["count"] == 0],
        "forms": forms,
        "transitions": [{"from": page_label(a), "to": page_label(b), "count": n} for (a, b), n in transitions.most_common(10)],
        "paths": [{"steps": [page_label(p) for p in k], "count": n} for k, n in paths.most_common(8)],
        "errors": [{"source": s, "kind": k, "status": st, "count": n} for (s, k, st), n in errors.most_common(15)],
        "error_total": sum(errors.values()),
        "viewports": [{"bucket": b, "count": n} for b, n in viewports.most_common()],
        "themes": [{"theme": t, "count": n} for t, n in themes.most_common()],
    }


def summary_markdown(days: int = 90) -> str:
    s = summary(days)
    today = _now().date().isoformat()
    out = [f"# Fuoco — riepilogo di utilizzo ({today})", "",
           f"Ultimi {s['days']} giorni · {s['events']} eventi · {s['sessions']} sessioni"
           + (f" · primo evento {s['first_event'][:10]}" if s["first_event"] else ""),
           "", "Dati aggregati e locali: nessun importo, descrizione, nome di conto, testo libero o coordinata.",
           "Usalo come punto di partenza per la prossima revisione UX (docs/ux-review/).", ""]
    if not s["enabled"]:
        out += ["> La raccolta è disattivata in Preferenze.", ""]

    def table(headers: list[str], rows: list[list[Any]]) -> None:
        if not rows:
            out.extend(["_Nessun dato._", ""])
            return
        out.append("| " + " | ".join(headers) + " |")
        out.append("|" + "---|" * len(headers))
        out.extend("| " + " | ".join("—" if v is None else str(v) for v in r) + " |" for r in rows)
        out.append("")

    visited = [p for p in s["pages"] if p["views"]]
    out.append("## Pagine più usate")
    table(["Pagina", "Visite", "Tempo totale (min)", "Tempo medio (s)"],
          [[p["label"], p["views"], round(p["total_seconds"] / 60, 1), p["avg_seconds"]] for p in visited[:12]])
    out.append("## Pagine mai visitate")
    out.extend([f"- {p}" for p in s["never_visited"]] or ["_Tutte le pagine sono state visitate._"])
    out.append("")
    used = [a for a in s["actions"] if a["count"]]
    out.append("## Azioni principali più usate")
    table(["Azione", "Clic"], [[a["label"], a["count"]] for a in used[:15]])
    out.append("## Azioni meno usate (almeno un clic)")
    table(["Azione", "Clic"], [[a["label"], a["count"]] for a in sorted(used, key=lambda a: a["count"])[:8]])
    out.append("## Azioni mai usate")
    out.extend([f"- {a}" for a in s["never_used_actions"]] or ["_Nessuna._"])
    out.append("")
    out.append("## Moduli")
    table(["Modulo", "Iniziati", "Inviati", "Abbandonati"],
          [[f["label"], f["started"], f["submitted"], f["abandoned"]] for f in s["forms"]])
    out.append("## Percorsi frequenti")
    table(["Percorso", "Volte"], [[" → ".join(p["steps"]), p["count"]] for p in s["paths"]])
    out.append("## Passaggi tra pagine")
    table(["Da", "A", "Volte"], [[t["from"], t["to"], t["count"]] for t in s["transitions"]])
    out.append(f"## Errori ({s['error_total']})")
    table(["Origine", "Tipo", "Stato HTTP", "Volte"], [[e["source"], e["kind"], e["status"], e["count"]] for e in s["errors"]])
    out.append("## Schermi e temi")
    table(["Schermo", "Sessioni"], [[v["bucket"], v["count"]] for v in s["viewports"]])
    table(["Tema", "Sessioni"], [[t["theme"], t["count"]] for t in s["themes"]])
    out += ["## Domande per la prossima revisione", "",
            "- Le pagine mai visitate servono ancora, o vanno rese più trovabili?",
            "- I moduli con molti abbandoni chiedono troppo, o arrivano nel momento sbagliato?",
            "- Il rapporto telefono/desktop giustifica le priorità del layout attuale?",
            "- Gli errori ricorrenti hanno una causa comune?", ""]
    return "\n".join(out)
