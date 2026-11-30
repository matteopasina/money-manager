/** Every assistant tool: schemas in data/toolSchemas.ts (what the chat model
 * reads) and data/mcpTools.ts (the MCP listing), handlers here. */
import type { Container } from "../context";
import { TOOL_SCHEMAS } from "../data/toolSchemas";
import { pyDumps } from "../py";
import * as movement from "../services/movements/tools";
import * as finance from "./finance";
import * as writes from "./writes";

type Handler = (c: Container, inputs: Record<string, any>) => Promise<unknown>;

export const HANDLERS: Record<string, Handler> = {
  get_net_worth_summary: finance.getNetWorthSummary,
  get_account_balances: finance.getAccountBalances,
  get_spending_by_category: finance.getSpendingByCategory,
  get_monthly_cash_flow: finance.getMonthlyCashFlow,
  get_recent_transactions: finance.getRecentTransactions,
  get_net_worth_trend: finance.getNetWorthTrend,
  get_schema: finance.getSchema,
  run_sql: finance.runSql,
  create_category: writes.createCategory,
  create_keyword_rule: writes.createKeywordRule,
  update_transaction_category: writes.updateTransactionCategory,
  create_budget: writes.createBudget,
  preview_reapply_keyword_rules: writes.previewReapplyKeywordRules,
  reapply_keyword_rules: writes.reapplyKeywordRules,
  get_movement_summary: movement.getMovementSummary,
  get_trips: movement.getTrips,
  get_movement_highlights: movement.getMovementHighlights,
  get_fuel_report: movement.getFuelReport,
  get_trip_flag_suggestions: movement.getTripFlagSuggestions,
};

export const CHAT_TOOLS = TOOL_SCHEMAS;

/** The tool result as the chat model sees it: JSON, errors included. */
export async function runForChat(c: Container, name: string, inputs: Record<string, any>): Promise<string> {
  const handler = HANDLERS[name];
  if (!handler) return pyDumps({ error: `Unknown tool: ${name}` });
  try {
    return pyDumps(await handler(c, inputs));
  } catch (err) {
    return pyDumps({ error: err instanceof Error ? err.message : String(err) });
  }
}
