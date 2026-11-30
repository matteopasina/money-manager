// The MCP tool listing: the same tools as the chat (handlers in tools/catalog.ts), with MCP descriptions
// and argument schemas. test/golden.tools.test.ts pins it.

export const MCP_TOOLS = [
 {
  "description": "Current net worth total, breakdown by account type, and 1M/1Y change.",
  "inputSchema": {
   "properties": {},
   "title": "get_net_worth_summaryArguments",
   "type": "object"
  },
  "name": "get_net_worth_summary"
 },
 {
  "description": "Latest balance for each account sorted by base-currency value.",
  "inputSchema": {
   "properties": {},
   "title": "get_account_balancesArguments",
   "type": "object"
  },
  "name": "get_account_balances"
 },
 {
  "description": "Spending by category for the last N months.",
  "inputSchema": {
   "properties": {
    "months": {
     "default": 3,
     "title": "Months",
     "type": "integer"
    }
   },
   "title": "get_spending_by_categoryArguments",
   "type": "object"
  },
  "name": "get_spending_by_category"
 },
 {
  "description": "Income, expenses, and net cash flow per calendar month.",
  "inputSchema": {
   "properties": {
    "months": {
     "default": 6,
     "title": "Months",
     "type": "integer"
    }
   },
   "title": "get_monthly_cash_flowArguments",
   "type": "object"
  },
  "name": "get_monthly_cash_flow"
 },
 {
  "description": "Recent transactions, optionally filtered by category or account substring.",
  "inputSchema": {
   "properties": {
    "account": {
     "default": "",
     "title": "Account",
     "type": "string"
    },
    "category": {
     "default": "",
     "title": "Category",
     "type": "string"
    },
    "limit": {
     "default": 20,
     "title": "Limit",
     "type": "integer"
    }
   },
   "title": "get_recent_transactionsArguments",
   "type": "object"
  },
  "name": "get_recent_transactions"
 },
 {
  "description": "Monthly net worth snapshots for the last N months.",
  "inputSchema": {
   "properties": {
    "months": {
     "default": 12,
     "title": "Months",
     "type": "integer"
    }
   },
   "title": "get_net_worth_trendArguments",
   "type": "object"
  },
  "name": "get_net_worth_trend"
 },
 {
  "description": "SQLite schema for queryable tables, excluding app_settings/secrets.",
  "inputSchema": {
   "properties": {},
   "title": "get_schemaArguments",
   "type": "object"
  },
  "name": "get_schema"
 },
 {
  "description": "Run one read-only SELECT/WITH query. Results are capped at 200 rows.",
  "inputSchema": {
   "properties": {
    "query": {
     "title": "Query",
     "type": "string"
    }
   },
   "required": [
    "query"
   ],
   "title": "run_sqlArguments",
   "type": "object"
  },
  "name": "run_sql"
 },
 {
  "description": "Create a category if it does not already exist.",
  "inputSchema": {
   "properties": {
    "color": {
     "default": "#6b7280",
     "title": "Color",
     "type": "string"
    },
    "is_income": {
     "default": false,
     "title": "Is Income",
     "type": "boolean"
    },
    "is_transfer": {
     "default": false,
     "title": "Is Transfer",
     "type": "boolean"
    },
    "name": {
     "title": "Name",
     "type": "string"
    }
   },
   "required": [
    "name"
   ],
   "title": "create_categoryArguments",
   "type": "object"
  },
  "name": "create_category"
 },
 {
  "description": "Create a keyword-to-category rule after the user asks for it.",
  "inputSchema": {
   "properties": {
    "category_name": {
     "title": "Category Name",
     "type": "string"
    },
    "keyword": {
     "title": "Keyword",
     "type": "string"
    },
    "match_field": {
     "default": "any",
     "title": "Match Field",
     "type": "string"
    },
    "priority": {
     "default": 0,
     "title": "Priority",
     "type": "integer"
    }
   },
   "required": [
    "keyword",
    "category_name"
   ],
   "title": "create_keyword_ruleArguments",
   "type": "object"
  },
  "name": "create_keyword_rule"
 },
 {
  "description": "Set one transaction's category after the user asks for it.",
  "inputSchema": {
   "properties": {
    "category_name": {
     "title": "Category Name",
     "type": "string"
    },
    "transaction_id": {
     "title": "Transaction Id",
     "type": "integer"
    }
   },
   "required": [
    "transaction_id",
    "category_name"
   ],
   "title": "update_transaction_categoryArguments",
   "type": "object"
  },
  "name": "update_transaction_category"
 },
 {
  "description": "Create a monthly budget for an existing expense category.",
  "inputSchema": {
   "properties": {
    "active": {
     "default": true,
     "title": "Active",
     "type": "boolean"
    },
    "category_name": {
     "title": "Category Name",
     "type": "string"
    },
    "monthly_amount": {
     "title": "Monthly Amount",
     "type": "number"
    },
    "rollover": {
     "default": false,
     "title": "Rollover",
     "type": "boolean"
    }
   },
   "required": [
    "category_name",
    "monthly_amount"
   ],
   "title": "create_budgetArguments",
   "type": "object"
  },
  "name": "create_budget"
 },
 {
  "description": "Preview changes from matching rules; unmatched categories are preserved.",
  "inputSchema": {
   "properties": {
    "limit": {
     "default": 20,
     "title": "Limit",
     "type": "integer"
    }
   },
   "title": "preview_reapply_keyword_rulesArguments",
   "type": "object"
  },
  "name": "preview_reapply_keyword_rules"
 },
 {
  "description": "Apply matching rules after preview approval; preserve unmatched categories.",
  "inputSchema": {
   "properties": {
    "confirm": {
     "default": false,
     "title": "Confirm",
     "type": "boolean"
    }
   },
   "title": "reapply_keyword_rulesArguments",
   "type": "object"
  },
  "name": "reapply_keyword_rules"
 },
 {
  "description": "Movements aggregated by country/region/city (visits, time, km per mode, spending by day). No coordinates.",
  "inputSchema": {
   "properties": {
    "category": {
     "default": "",
     "title": "Category",
     "type": "string"
    },
    "date_from": {
     "default": "",
     "title": "Date From",
     "type": "string"
    },
    "date_to": {
     "default": "",
     "title": "Date To",
     "type": "string"
    },
    "level": {
     "default": "country",
     "title": "Level",
     "type": "string"
    },
    "limit": {
     "default": 20,
     "title": "Limit",
     "type": "integer"
    },
    "modes": {
     "anyOf": [
      {
       "items": {
        "type": "string"
       },
       "type": "array"
      },
      {
       "type": "null"
      }
     ],
     "default": null,
     "title": "Modes"
    }
   },
   "title": "get_movement_summaryArguments",
   "type": "object"
  },
  "name": "get_movement_summary"
 },
 {
  "description": "Trips away from home (home changes over time) with countries, km and total spending.",
  "inputSchema": {
   "properties": {
    "date_from": {
     "default": "",
     "title": "Date From",
     "type": "string"
    },
    "date_to": {
     "default": "",
     "title": "Date To",
     "type": "string"
    },
    "limit": {
     "default": 20,
     "title": "Limit",
     "type": "integer"
    }
   },
   "title": "get_tripsArguments",
   "type": "object"
  },
  "name": "get_trips"
 },
 {
  "description": "Headline travel facts for a period (countries, km, longest trip, farthest place, spending abroad).",
  "inputSchema": {
   "properties": {
    "date_from": {
     "default": "",
     "title": "Date From",
     "type": "string"
    },
    "date_to": {
     "default": "",
     "title": "Date To",
     "type": "string"
    }
   },
   "title": "get_movement_highlightsArguments",
   "type": "object"
  },
  "name": "get_movement_highlights"
 },
 {
  "description": "Monthly car km vs fuel spending, estimated litres, l/100 km and months to check.",
  "inputSchema": {
   "properties": {
    "exclude_flags": {
     "default": true,
     "title": "Exclude Flags",
     "type": "boolean"
    },
    "year": {
     "default": 0,
     "title": "Year",
     "type": "integer"
    }
   },
   "title": "get_fuel_reportArguments",
   "type": "object"
  },
  "name": "get_fuel_report"
 },
 {
  "description": "Suggested not-my-car date ranges (abroad with car km) and existing trip flags.",
  "inputSchema": {
   "properties": {},
   "title": "get_trip_flag_suggestionsArguments",
   "type": "object"
  },
  "name": "get_trip_flag_suggestions"
 }
] as const;
