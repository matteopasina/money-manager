// The chat tools as the model sees them (handlers in tools/catalog.ts; test/golden.tools.test.ts pins both).

export const TOOL_SCHEMAS = [
 {
  "type": "function",
  "function": {
   "name": "get_net_worth_summary",
   "description": "Current net worth total, breakdown by account type, change vs 1M/1Y ago.",
   "parameters": {
    "type": "object",
    "properties": {},
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_account_balances",
   "description": "Latest balance for each account sorted by size.",
   "parameters": {
    "type": "object",
    "properties": {},
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_spending_by_category",
   "description": "Spending broken down by category for the last N months.",
   "parameters": {
    "type": "object",
    "properties": {
     "months": {
      "type": "integer",
      "description": "Months to look back (default 3)"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_monthly_cash_flow",
   "description": "Income vs expenses per calendar month for the last N months.",
   "parameters": {
    "type": "object",
    "properties": {
     "months": {
      "type": "integer",
      "description": "Months to look back (default 6)"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_recent_transactions",
   "description": "Recent transactions, optionally filtered by category or account.",
   "parameters": {
    "type": "object",
    "properties": {
     "limit": {
      "type": "integer",
      "description": "Max rows (default 20)"
     },
     "category": {
      "type": "string",
      "description": "Filter by category"
     },
     "account": {
      "type": "string",
      "description": "Filter by account name substring"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_net_worth_trend",
   "description": "Monthly net worth snapshots for the last N months.",
   "parameters": {
    "type": "object",
    "properties": {
     "months": {
      "type": "integer",
      "description": "Months to look back (default 12)"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_schema",
   "description": "Return the SQLite schema (CREATE TABLE statements) for every queryable table. Call this before run_sql to learn the exact table and column names.",
   "parameters": {
    "type": "object",
    "properties": {},
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "run_sql",
   "description": "Run a read-only SQL query against the finance database for anything the other tools don't cover. Rules: a single SELECT (or WITH…SELECT) statement only — no INSERT/UPDATE/DELETE/PRAGMA/ATTACH. Key tables: transactions(date, description, amount, amount_base, category, account_id), accounts(id, name, currency, account_type), balances(account_id, date, amount_native, amount_base), categories(name, is_income, is_transfer), budgets, fx_rates. Spending = amount < 0; amounts in base currency use COALESCE(amount_base, amount). Call get_schema first if unsure about columns. Results are capped at 200 rows.",
   "parameters": {
    "type": "object",
    "properties": {
     "query": {
      "type": "string",
      "description": "A single read-only SELECT statement"
     }
    },
    "required": [
     "query"
    ]
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "create_category",
   "description": "WRITE: Create a new category only after the user explicitly asks for or approves it. If a matching category already exists, returns it without creating a duplicate.",
   "parameters": {
    "type": "object",
    "properties": {
     "name": {
      "type": "string",
      "description": "Category name"
     },
     "color": {
      "type": "string",
      "description": "Hex color, e.g. #6b7280"
     },
     "is_income": {
      "type": "boolean",
      "description": "Whether this category is income"
     },
     "is_transfer": {
      "type": "boolean",
      "description": "Whether this category is a transfer/excluded category"
     }
    },
    "required": [
     "name"
    ]
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "create_keyword_rule",
   "description": "WRITE: Create a keyword rule only after the user explicitly asks for or approves it. The category must already exist.",
   "parameters": {
    "type": "object",
    "properties": {
     "keyword": {
      "type": "string",
      "description": "Keyword to match in transaction text"
     },
     "category_name": {
      "type": "string",
      "description": "Existing category name"
     },
     "match_field": {
      "type": "string",
      "enum": [
       "description",
       "reference",
       "any"
      ],
      "description": "Field to match"
     },
     "priority": {
      "type": "integer",
      "description": "Higher priority rules run first"
     }
    },
    "required": [
     "keyword",
     "category_name"
    ]
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "update_transaction_category",
   "description": "WRITE: Update one transaction category only after the user explicitly asks for or approves it.",
   "parameters": {
    "type": "object",
    "properties": {
     "transaction_id": {
      "type": "integer",
      "description": "Transaction id"
     },
     "category_name": {
      "type": "string",
      "description": "Existing category name"
     }
    },
    "required": [
     "transaction_id",
     "category_name"
    ]
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "create_budget",
   "description": "WRITE: Create a monthly budget only after the user explicitly asks for or approves it. Category must be an existing expense category, or __total__ for all spending.",
   "parameters": {
    "type": "object",
    "properties": {
     "category_name": {
      "type": "string",
      "description": "Existing expense category name or __total__"
     },
     "monthly_amount": {
      "type": "number",
      "description": "Budget amount in base currency, greater than 0"
     },
     "rollover": {
      "type": "boolean",
      "description": "Whether unused budget rolls over"
     },
     "active": {
      "type": "boolean",
      "description": "Whether budget is active"
     }
    },
    "required": [
     "category_name",
     "monthly_amount"
    ]
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "preview_reapply_keyword_rules",
   "description": "Preview category changes from matching keyword rules. Unmatched transactions keep their existing category.",
   "parameters": {
    "type": "object",
    "properties": {
     "limit": {
      "type": "integer",
      "description": "Maximum sample rows to return"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "reapply_keyword_rules",
   "description": "WRITE: Apply matching keyword rules only after showing preview_reapply_keyword_rules and receiving explicit user approval. Unmatched transactions keep their existing category. Must pass confirm=true.",
   "parameters": {
    "type": "object",
    "properties": {
     "confirm": {
      "type": "boolean",
      "description": "Must be true after explicit user approval"
     }
    },
    "required": [
     "confirm"
    ]
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_movement_summary",
   "description": "Where the user went (Google Timeline import), aggregated by country, region or city: visits, time spent, km per transport mode, first/last date, spending linked to places by day, and long trips between cities. No coordinates are returned.",
   "parameters": {
    "type": "object",
    "properties": {
     "level": {
      "type": "string",
      "enum": [
       "country",
       "region",
       "city"
      ]
     },
     "date_from": {
      "type": "string",
      "description": "YYYY-MM-DD"
     },
     "date_to": {
      "type": "string",
      "description": "YYYY-MM-DD"
     },
     "modes": {
      "type": "array",
      "items": {
       "type": "string"
      },
      "description": "Transport modes, e.g. IN_PASSENGER_VEHICLE, FLYING, IN_TRAIN"
     },
     "category": {
      "type": "string",
      "description": "Only days with spending in this category"
     },
     "limit": {
      "type": "integer",
      "description": "Max groups (default 20)"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_trips",
   "description": "Trips: runs of consecutive days spent away from the home active at the time, with countries, cities, km per mode and on-the-spot spending (food, groceries, transport, entertainment) during those days.",
   "parameters": {
    "type": "object",
    "properties": {
     "date_from": {
      "type": "string",
      "description": "YYYY-MM-DD"
     },
     "date_to": {
      "type": "string",
      "description": "YYYY-MM-DD"
     },
     "limit": {
      "type": "integer"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_movement_highlights",
   "description": "Headline travel facts for a period: countries/cities visited, km and Earth laps, days away and abroad, longest trip, farthest place, favourite city away from home, new countries, spending abroad.",
   "parameters": {
    "type": "object",
    "properties": {
     "date_from": {
      "type": "string",
      "description": "YYYY-MM-DD"
     },
     "date_to": {
      "type": "string",
      "description": "YYYY-MM-DD"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_fuel_report",
   "description": "Monthly fuel reconciliation: car km from the Timeline vs fuel spending, estimated litres from the national average price, l/100 km, € per 100 km and months flagged 'check'.",
   "parameters": {
    "type": "object",
    "properties": {
     "year": {
      "type": "integer"
     },
     "exclude_flags": {
      "type": "boolean",
      "description": "Exclude trip flags (rental cars, taxis). Default true"
     }
    },
    "required": []
   }
  }
 },
 {
  "type": "function",
  "function": {
   "name": "get_trip_flag_suggestions",
   "description": "Suggested date ranges abroad whose car km are probably not the user's own car, plus existing flags.",
   "parameters": {
    "type": "object",
    "properties": {},
    "required": []
   }
  }
 }
] as const;
