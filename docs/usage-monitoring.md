# Local usage monitoring

Fuoco records how the app is used so the next UX review can start from data
instead of guesses. Everything stays on this machine.

## What is recorded

| Event | Fields kept |
|---|---|
| `page_view` | route path (no query string), previous route |
| `page_leave` | route path, visible time on page (ms) |
| `action` | id from a `data-track="…"` attribute (or `trackAction('…')`) |
| `form_start` / `form_submit` / `form_abandon` | id from `data-track-form="…"`, time before abandoning |
| `error` | source (`window`, `promise`, `boundary`, `api`, …), error kind (`typeerror`, `http`), HTTP status |
| `env` | viewport rounded to 10 px, theme (`synthwave/dark`) |

Each tab gets a random session id (sessionStorage) so paths can be grouped.
No cookies, no third-party scripts, no requests outside `/api/usage/events`.

## What is never recorded

Amounts, descriptions, account or category names, anything typed, query
strings, coordinates. `backend/usage_tools.py` enforces this server-side: every
field must match a strict pattern (paths without `?`/`.`, lower-case slugs with
no run of 3+ digits, whitelisted kinds and sources) or the event is dropped.
`backend/tests/test_usage.py` covers the redaction.

`ui_events` is private like `movement_*`: it is blocked in `run_sql` and
`get_schema`, and no chat or MCP tool reads it.

## Controls

- Impostazioni → Preferenze → **Dati di utilizzo**: on/off (default on). Off is
  enforced by the backend too (`usage_tracking_enabled` setting).
- Impostazioni → **Utilizzo**: most/least used pages and actions, never-used
  features, common paths, abandoned forms, errors, screens and themes;
  **Cancella dati di utilizzo** deletes everything.
- Rows older than 180 days are deleted on startup and on every write.

## Adding tracking to a new feature

1. Add `data-track="area.verb"` to the primary button/link (not every click).
2. Add the id with an Italian label to `ACTIONS` in `backend/usage_tools.py`
   (forms: `data-track-form` + `FORMS`; new pages: `PAGES`).
3. `pytest backend/tests/test_usage.py` fails if a frontend id is missing from
   the catalog.

## Using it in the next review

```bash
.venv/bin/python scripts/usage_report.py            # → usage-reports/usage-summary-YYYY-MM-DD.md
.venv/bin/python scripts/usage_report.py --days 180 --stdout
```

or **Scarica riepilogo** in Impostazioni → Utilizzo (same report, served at
`GET /api/usage/summary.md`). `usage-reports/` is gitignored.
