"""Every assistant tool, declared once (see tools/registry.py)."""
from __future__ import annotations

from backend import movement_tools, write_tools
from backend.tools import finance as finance_tools
from backend.tools.registry import REQUIRED, Param, Tool

_DATE = "YYYY-MM-DD"


def _legacy(fn):
    """Handlers not yet taking the Container (they use the database facade)."""
    return lambda _c, inputs: fn(inputs)


def _int(name, default, description=None, **kw):
    return Param(name, "integer", description, annotation=int, default=default, **kw)


def _str(name, description=None, default="", **kw):
    return Param(name, "string", description, annotation=str, default=default, **kw)


def _bool(name, description, default, **kw):
    return Param(name, "boolean", description, annotation=bool, default=default, **kw)


TOOLS: tuple[Tool, ...] = (
    Tool("get_net_worth_summary",
         "Current net worth total, breakdown by account type, change vs 1M/1Y ago.",
         finance_tools.get_net_worth_summary,
         mcp_description="Current net worth total, breakdown by account type, and 1M/1Y change."),
    Tool("get_account_balances", "Latest balance for each account sorted by size.",
         finance_tools.get_account_balances,
         mcp_description="Latest balance for each account sorted by base-currency value."),
    Tool("get_spending_by_category", "Spending broken down by category for the last N months.",
         finance_tools.get_spending_by_category,
         (_int("months", 3, "Months to look back (default 3)"),),
         mcp_description="Spending by category for the last N months."),
    Tool("get_monthly_cash_flow", "Income vs expenses per calendar month for the last N months.",
         finance_tools.get_monthly_cash_flow,
         (_int("months", 6, "Months to look back (default 6)"),),
         mcp_description="Income, expenses, and net cash flow per calendar month."),
    Tool("get_recent_transactions", "Recent transactions, optionally filtered by category or account.",
         finance_tools.get_recent_transactions,
         (_int("limit", 20, "Max rows (default 20)"), _str("category", "Filter by category"),
          _str("account", "Filter by account name substring")),
         mcp_description="Recent transactions, optionally filtered by category or account substring."),
    Tool("get_net_worth_trend", "Monthly net worth snapshots for the last N months.",
         finance_tools.get_net_worth_trend,
         (_int("months", 12, "Months to look back (default 12)"),),
         mcp_description="Monthly net worth snapshots for the last N months."),
    Tool("get_schema",
         "Return the SQLite schema (CREATE TABLE statements) for every queryable table. "
         "Call this before run_sql to learn the exact table and column names.",
         finance_tools.get_schema,
         mcp_description="SQLite schema for queryable tables, excluding app_settings/secrets."),
    Tool("run_sql",
         "Run a read-only SQL query against the finance database for anything the other tools "
         "don't cover. Rules: a single SELECT (or WITH…SELECT) statement only — no INSERT/UPDATE/"
         "DELETE/PRAGMA/ATTACH. Key tables: transactions(date, description, amount, amount_base, "
         "category, account_id), accounts(id, name, currency, account_type), balances(account_id, "
         "date, amount_native, amount_base), categories(name, is_income, is_transfer), budgets, "
         "fx_rates. Spending = amount < 0; amounts in base currency use COALESCE(amount_base, amount). "
         "Call get_schema first if unsure about columns. Results are capped at 200 rows.",
         finance_tools.run_sql,
         (_str("query", "A single read-only SELECT statement", default=REQUIRED,
               required=True),),
         mcp_description="Run one read-only SELECT/WITH query. Results are capped at 200 rows."),
    Tool("create_category",
         "WRITE: Create a new category only after the user explicitly asks for or approves it. "
         "If a matching category already exists, returns it without creating a duplicate.",
         _legacy(write_tools.create_category),
         (_str("name", "Category name", default=REQUIRED, required=True),
          _str("color", "Hex color, e.g. #6b7280", default="#6b7280"),
          _bool("is_income", "Whether this category is income", False),
          _bool("is_transfer", "Whether this category is a transfer/excluded category", False)),
         mcp_description="Create a category if it does not already exist."),
    Tool("create_keyword_rule",
         "WRITE: Create a keyword rule only after the user explicitly asks for or approves it. "
         "The category must already exist.",
         _legacy(write_tools.create_keyword_rule),
         (_str("keyword", "Keyword to match in transaction text", default=REQUIRED,
               required=True),
          _str("category_name", "Existing category name", default=REQUIRED,
               required=True),
          _str("match_field", "Field to match", default="any", enum=("description", "reference", "any")),
          _int("priority", 0, "Higher priority rules run first")),
         mcp_description="Create a keyword-to-category rule after the user asks for it."),
    Tool("update_transaction_category",
         "WRITE: Update one transaction category only after the user explicitly asks for or approves it.",
         _legacy(write_tools.update_transaction_category),
         (_int("transaction_id", REQUIRED, "Transaction id", required=True),
          _str("category_name", "Existing category name", default=REQUIRED,
               required=True)),
         mcp_description="Set one transaction's category after the user asks for it."),
    Tool("create_budget",
         "WRITE: Create a monthly budget only after the user explicitly asks for or approves it. "
         "Category must be an existing expense category, or __total__ for all spending.",
         _legacy(write_tools.create_budget),
         (_str("category_name", "Existing expense category name or __total__",
               default=REQUIRED, required=True),
          Param("monthly_amount", "number", "Budget amount in base currency, greater than 0", required=True,
                annotation=float),
          _bool("rollover", "Whether unused budget rolls over", False),
          _bool("active", "Whether budget is active", True)),
         mcp_description="Create a monthly budget for an existing expense category."),
    Tool("preview_reapply_keyword_rules",
         "Preview category changes from matching keyword rules. Unmatched transactions keep their existing category.",
         _legacy(write_tools.preview_reapply_keyword_rules),
         (_int("limit", 20, "Maximum sample rows to return"),),
         mcp_description="Preview changes from matching rules; unmatched categories are preserved."),
    Tool("reapply_keyword_rules",
         "WRITE: Apply matching keyword rules only after showing preview_reapply_keyword_rules "
         "and receiving explicit user approval. Unmatched transactions keep their existing category. "
         "Must pass confirm=true.",
         _legacy(write_tools.reapply_keyword_rules),
         (_bool("confirm", "Must be true after explicit user approval", False, required=True),),
         mcp_description="Apply matching rules after preview approval; preserve unmatched categories."),
    Tool("get_movement_summary",
         "Where the user went (Google Timeline import), aggregated by country, region or city: visits, "
         "time spent, km per transport mode, first/last date, spending linked to places by day, and long "
         "trips between cities. No coordinates are returned.",
         _legacy(movement_tools.get_movement_summary),
         (_str("level", default="country", enum=("country", "region", "city")),
          _str("date_from", _DATE), _str("date_to", _DATE),
          Param("modes", "array", "Transport modes, e.g. IN_PASSENGER_VEHICLE, FLYING, IN_TRAIN",
                items={"type": "string"}, annotation=list[str] | None, default=None),
          _str("category", "Only days with spending in this category"),
          _int("limit", 20, "Max groups (default 20)")),
         mcp_description="Movements aggregated by country/region/city (visits, time, km per mode, spending by day). "
                         "No coordinates."),
    Tool("get_trips",
         "Trips: runs of consecutive days spent away from the home active at the time, with countries, "
         "cities, km per mode and on-the-spot spending (food, groceries, transport, entertainment) during those days.",
         _legacy(movement_tools.get_trips),
         (_str("date_from", _DATE), _str("date_to", _DATE), _int("limit", 20)),
         mcp_description="Trips away from home (home changes over time) with countries, km and total spending."),
    Tool("get_movement_highlights",
         "Headline travel facts for a period: countries/cities visited, km and Earth laps, days away and abroad, "
         "longest trip, farthest place, favourite city away from home, new countries, spending abroad.",
         _legacy(movement_tools.get_movement_highlights),
         (_str("date_from", _DATE), _str("date_to", _DATE)),
         mcp_description="Headline travel facts for a period (countries, km, longest trip, farthest place, "
                         "spending abroad)."),
    Tool("get_fuel_report",
         "Monthly fuel reconciliation: car km from the Timeline vs fuel spending, estimated litres from the "
         "national average price, l/100 km, € per 100 km and months flagged 'check'.",
         _legacy(movement_tools.get_fuel_report),
         (_int("year", 0), _bool("exclude_flags", "Exclude trip flags (rental cars, taxis). Default true", True)),
         mcp_description="Monthly car km vs fuel spending, estimated litres, l/100 km and months to check."),
    Tool("get_trip_flag_suggestions",
         "Suggested date ranges abroad whose car km are probably not the user's own car, plus existing flags.",
         _legacy(movement_tools.get_trip_flag_suggestions),
         mcp_description="Suggested not-my-car date ranges (abroad with car km) and existing trip flags."),
)

BY_NAME = {tool.name: tool for tool in TOOLS}
