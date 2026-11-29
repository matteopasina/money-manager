import type { FeatureCollection } from 'geojson'
import { track } from '../usage/tracker'
const BASE = '/api'

// Placeholder the backend returns for saved secrets (API keys, tokens, private
// keys) instead of their real values — secrets are write-only from the browser.
export const SECRET_MASK = '__secret__'

// FastAPI error bodies are {"detail": "message"} for HTTPException, or
// {"detail": [{msg, ...}, ...]} for Pydantic validation errors. Pull a
// readable message out of either shape instead of showing the raw JSON.
function extractErrorMessage(text: string): string {
  try {
    const body = JSON.parse(text) as { detail?: unknown }
    if (typeof body.detail === 'string') return body.detail
    if (Array.isArray(body.detail)) {
      const messages = body.detail
        .map(d => (d && typeof d === 'object' && 'msg' in d ? String((d as { msg: unknown }).msg) : null))
        .filter((m): m is string => m !== null)
      if (messages.length) return messages.join('; ')
    }
  } catch {
    // not JSON — fall through to the raw text
  }
  return text
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isFormData = init?.body instanceof FormData
  const res = await fetch(BASE + path, {
    headers: isFormData ? { ...init?.headers } : { 'Content-Type': 'application/json', ...init?.headers },
    ...init,
  })
  if (!res.ok) {
    // Only the status code is recorded, never the path's query or the error text.
    track({ kind: 'error', page: window.location.pathname, target: 'http', source: 'api', status: res.status })
    const text = await res.text()
    throw new Error(`${res.status}: ${extractErrorMessage(text)}`)
  }
  return res.json()
}

export const api = {
  stockPositions: {
    list: () => request<StockPosition[]>('/stock-positions'),
    save: (id: number, quantity: number) => request('/stock-positions/' + id, { method: 'PUT', body: JSON.stringify({ quantity }) }),
    sync: () => request<{ message: string }>('/stock-positions/sync', { method: 'POST' }),
  },
  // Accounts
  accounts: {
    list: (activeOnly = false) =>
      request<Account[]>(`/accounts?active_only=${activeOnly}`),
    create: (body: { name: string; currency: string; account_type: string }) =>
      request<Account>('/accounts', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: number, body: Partial<Account>) =>
      request<void>(`/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    fxRates: () => request<FxRate[]>('/accounts/fx-rates'),
    upsertFxRate: (currency: string, rate: number) =>
      request<void>(`/accounts/fx-rates/${currency}`, {
        method: 'PUT', body: JSON.stringify({ rate }),
      }),
  },

  // Balances
  balances: {
    list: () => request<BalanceRow[]>('/balances'),
    create: (body: BalanceIn) =>
      request<void>('/balances', { method: 'POST', body: JSON.stringify(body) }),
    createBatch: (rows: BalanceIn[]) =>
      request<{ inserted: number }>('/balances/batch', { method: 'POST', body: JSON.stringify(rows) }),
    update: (id: number, body: { amount_native: number; amount_base: number }) =>
      request<void>(`/balances/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
    delete: (id: number) =>
      request<void>(`/balances/${id}`, { method: 'DELETE' }),
  },

  // Transactions
  transactions: {
    list: (params: { account_id?: number; start?: string; end?: string } = {}) => {
      const q = new URLSearchParams()
      if (params.account_id) q.set('account_id', String(params.account_id))
      if (params.start) q.set('start', params.start)
      if (params.end) q.set('end', params.end)
      return request<TransactionRow[]>(`/transactions?${q}`)
    },
    updateCategory: (id: number, category: string | null) =>
      request<void>(`/transactions/${id}/category`, {
        method: 'PATCH', body: JSON.stringify({ category }),
      }),
  },

  // Categories
  categories: {
    list: () => request<Category[]>('/categories'),
    create: (body: CategoryIn) =>
      request<Category>('/categories', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: number, body: CategoryIn) =>
      request<void>(`/categories/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
    delete: (id: number) =>
      request<void>(`/categories/${id}`, { method: 'DELETE' }),
    resetColors: () =>
      request<{ updated: number }>('/categories/reset-colors', { method: 'POST' }),
    rules: {
      list: () => request<KeywordRule[]>('/categories/rules'),
      create: (body: KeywordRuleIn) =>
        request<KeywordRule>('/categories/rules', { method: 'POST', body: JSON.stringify(body) }),
      update: (id: number, body: KeywordRuleIn) =>
        request<void>(`/categories/rules/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
      delete: (id: number) =>
        request<void>(`/categories/rules/${id}`, { method: 'DELETE' }),
      reapply: () =>
        request<{ updated: number }>('/categories/rules/reapply', { method: 'POST' }),
      seedDefaults: () =>
        request<{ inserted: number; skipped: number }>('/categories/rules/seed-defaults', { method: 'POST' }),
    },
  },

  // Budgets
  budgets: {
    list: () => request<BudgetsStatus>('/budgets'),
    create: (body: BudgetIn) =>
      request<BudgetRow>('/budgets', { method: 'POST', body: JSON.stringify(body) }),
    update: (id: number, body: BudgetIn) =>
      request<{ ok: boolean }>(`/budgets/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
    delete: (id: number) =>
      request<{ ok: boolean }>(`/budgets/${id}`, { method: 'DELETE' }),
    history: (months = 6) =>
      request<BudgetHistory>(`/budgets/history?months=${months}`),
    suggest: () => request<BudgetSuggestions>('/budgets/suggest'),
  },

  // Settings
  usage: {
    summary: (days = 90) => request<UsageSummary>(`/usage/summary?days=${days}`),
    markdownUrl: (days = 90) => `${BASE}/usage/summary.md?days=${days}`,
    clear: () => request<{ deleted: number }>('/usage/events', { method: 'DELETE' }),
  },

  settings: {
    all: () => request<Record<string, string>>('/settings'),
    set: (key: string, value: string) =>
      request<void>(`/settings/${key}`, { method: 'PUT', body: JSON.stringify({ value }) }),
  },

  // Import
  import: {
    adapters: () => request<AdapterInfo[]>('/import/adapters'),
    preview: (formData: FormData) =>
      request<ImportPreviewResult>('/import/preview', { method: 'POST', body: formData }),
    confirm: (formData: FormData) =>
      request<ImportConfirmResult>('/import/confirm', { method: 'POST', body: formData }),
  },

  // Analytics
  analytics: {
    forecast: (monthsAhead = 12) =>
      request<ForecastResult>(`/analytics/forecast?months_ahead=${monthsAhead}`),
    fire: (body: FireParams) =>
      request<FireResult>('/analytics/fire', { method: 'POST', body: JSON.stringify(body) }),
    accountReturns: () =>
      request<AccountReturnsResult>('/analytics/account-returns'),
  },

  // BBVA live sync via Enable Banking
  bbva: {
    aspsps: (country = 'IT', search = 'bbva') =>
      request<{ name: string; country: string }[]>(`/bbva/aspsps?country=${country}&search=${encodeURIComponent(search)}`),
    connect: (redirectUri?: string) =>
      request<{ url: string }>(
        `/bbva/connect${redirectUri ? `?redirect_uri=${encodeURIComponent(redirectUri)}` : ''}`,
        { method: 'POST' }
      ),
    exchangeCode: (code: string) =>
      request<{ session_id: string; accounts: { uid: string; name: string; currency: string }[] }>(
        `/bbva/exchange-code?code=${encodeURIComponent(code)}`, { method: 'POST' }
      ),
    linkStatus: () =>
      request<BankLinkStatus>('/bbva/link-status'),
    syncTransactions: (accountId: number, days = 90) =>
      request<{ inserted: number; skipped: number }>(
        `/bbva/sync/transactions?account_id=${accountId}&days=${days}`, { method: 'POST' }
      ),
    syncBalances: (accountId: number) =>
      request<{ inserted: number; skipped: number }>(
        `/bbva/sync/balances?account_id=${accountId}`, { method: 'POST' }
      ),
  },

  // Revolut live sync via Enable Banking
  revolut: {
    aspsps: (country = 'LT', search = 'revolut') =>
      request<{ name: string; country: string }[]>(`/revolut/aspsps?country=${country}&search=${encodeURIComponent(search)}`),
    connect: (redirectUri?: string) =>
      request<{ url: string }>(
        `/revolut/connect${redirectUri ? `?redirect_uri=${encodeURIComponent(redirectUri)}` : ''}`,
        { method: 'POST' }
      ),
    exchangeCode: (code: string) =>
      request<{ session_id: string; accounts: { uid: string; name: string; currency: string }[] }>(
        `/revolut/exchange-code?code=${encodeURIComponent(code)}`, { method: 'POST' }
      ),
    linkStatus: () =>
      request<BankLinkStatus>('/revolut/link-status'),
    syncTransactions: (accountId: number, days = 90) =>
      request<{ inserted: number; skipped: number }>(
        `/revolut/sync/transactions?account_id=${accountId}&days=${days}`, { method: 'POST' }
      ),
    syncBalances: (accountId: number) =>
      request<{ inserted: number; skipped: number }>(
        `/revolut/sync/balances?account_id=${accountId}`, { method: 'POST' }
      ),
  },

  // Binance live sync
  binance: {
    syncTransactions: (accountId: number) =>
      request<{ inserted: number; skipped: number }>(
        `/binance/sync/transactions?account_id=${accountId}`, { method: 'POST' }
      ),
    syncPortfolio: (accountId: number) =>
      request<{ inserted: number; skipped: number }>(
        `/binance/sync/portfolio?account_id=${accountId}`, { method: 'POST' }
      ),
  },

  // Interactive Brokers live sync
  ib: {
    syncTransactions: (accountId: number) =>
      request<{ inserted: number; skipped: number }>(
        `/ib/sync/transactions?account_id=${accountId}`, { method: 'POST' }
      ),
    syncNav: (accountId: number) =>
      request<{ inserted: number; skipped: number }>(
        `/ib/sync/nav?account_id=${accountId}`, { method: 'POST' }
      ),
  },

  // Automatic sync (scheduler status + controls)
  sync: {
    status: () => request<SyncStatus>('/sync/status'),
    runNow: (integration?: string) =>
      request<SyncStatus>(`/sync/run-now${integration ? `?integration=${encodeURIComponent(integration)}` : ''}`, { method: 'POST' }),
    updateSettings: (enabled: boolean, intervalHours: number) =>
      request<void>('/sync/settings', {
        method: 'PUT', body: JSON.stringify({ enabled, interval_hours: intervalHours }),
      }),
  },

  // Chat
  chat: (body: { messages: ChatMessage[]; model: string; page_context?: string }) =>
    request<{ reply: string; messages: ChatMessage[] }>('/chat', {
      method: 'POST', body: JSON.stringify(body),
    }),

  // Financial helper
  assistant: {
    insights: () => request<AssistantInsights>('/assistant/insights'),
    review: (month?: string) =>
      request<AssistantReview>(`/assistant/review${month ? `?month=${encodeURIComponent(month)}` : ''}`),
    cleanup: (limit = 80) =>
      request<AssistantCleanup>(`/assistant/cleanup?limit=${limit}`),
  },
}

export interface StockPosition {
  account_id: number
  account: string
  symbol: string
  quantity: number
  valuation: null | {
    price_usd: number
    quoted_at: string
    fx_date: string
    usd_to_base: number
    base_currency: string
    amount_base: number
    updated_at: string
    source: string
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface Account {
  id: number
  name: string
  currency: string
  account_type: string
  active: boolean
}

export interface FxRate {
  currency: string
  rate_to_base: number
  updated_at: string
}

export interface BalanceRow {
  id: number
  date: string
  amount_native: number
  amount_base: number
  account_id: number
  account: string
  currency: string
  account_type: string
}

export interface BalanceIn {
  account_id: number
  date: string
  amount_native: number
  amount_base: number
}

export interface TransactionRow {
  id: number
  date: string
  value_date: string | null
  description: string
  reference: string | null
  amount: number
  amount_base: number | null
  balance: number | null
  notes: string | null
  category: string | null
  account: string
  account_id: number
}

export interface Category {
  id: number
  name: string
  color: string
  is_income: boolean
  is_transfer: boolean
}

export interface CategoryIn {
  name: string
  color: string
  is_income: boolean
  is_transfer: boolean
}

export interface KeywordRule {
  id: number
  keyword: string
  category_name: string
  match_field: string
  priority: number
}

export interface KeywordRuleIn {
  keyword: string
  category_name: string
  match_field: string
  priority: number
}

export interface AdapterInfo {
  name: string
  file_types: string[]
  imports: string
}

export interface ImportPreviewTransactionRow {
  date: string
  description: string
  amount: number
  category: string | null
  reference: string | null
}

export interface ImportPreviewBalanceRow {
  date: string
  amount_native: number
  amount_base: number
}

export interface ImportPreviewResult {
  total: number
  imports: 'transactions' | 'balances'
  preview: ImportPreviewTransactionRow[] | ImportPreviewBalanceRow[]
}

export interface ImportConfirmResult {
  inserted: number
  skipped: number
}

export interface ForecastResult {
  historical: { date: string; amount: number }[]
  forecast: { date: string; amount: number }[]
  monthly_growth: number
  currency: string
}

export interface FireParams {
  target_amount: number
  /** Nominal, on invested (non-cash) accounts. */
  annual_return_pct?: number
  /** Nominal, on cash-like accounts (liquid, credit cards). */
  cash_return_pct?: number
  inflation_pct?: number
  monthly_contribution?: number
  withdrawal_rate_pct?: number
  monthly_expenses?: number
}

export interface DetectedSavings {
  total: number
  /** Income − spending of accounts with transactions (dividends excluded). */
  from_transactions: number
  /** Net transfers into accounts without transactions (negative = money moved there). */
  to_untracked_accounts: number
  /** Balance change minus scenario growth, for accounts without transactions. */
  untracked_accounts: { account: string; account_type: string; monthly: number; since: string }[]
  months: number
}

export interface ReturnExclusion {
  account: string
  account_type: string
  reason: 'no_transactions' | 'short_history'
}

/** All amounts are in today's money (inflation-adjusted). */
export interface FireResult {
  current_nw: number
  invested?: number
  cash?: number
  monthly_contribution: number
  monthly_expenses: number
  fire_number: number
  target_amount: number
  months_to_target: number | null
  years_to_target: number | null
  real_return_pct?: number
  real_cash_return_pct?: number
  blended_real_return_pct?: number
  projection: { date: string; amount: number }[]
  currency: string
  detected_income?: number
  detected_expenses?: number
  detected_savings?: DetectedSavings
  detected_return_pct?: number | null
  detected_return_excluded?: ReturnExclusion[]
}

export interface AccountReturnsResult {
  accounts: {
    account: string
    account_type: string
    current_balance: number
    annual_return_pct: number
    monthly_return_pct: number
    data_points: number
    first_date: string
    latest_date: string
  }[]
  by_type: {
    account_type: string
    total_balance: number
    annual_return_pct: number
  }[]
  weighted_annual_return_pct: number
  excluded?: ReturnExclusion[]
  currency: string
}

export interface BudgetIn {
  category_name: string
  monthly_amount: number
  rollover: boolean
  active: boolean
}

export interface BudgetRow {
  id: number
  category_name: string
  monthly_amount: number
  rollover: boolean
  start_month: string
  active: boolean
  category_color: string | null
  orphaned: boolean
  spent: number
  carry: number
  effective: number
  remaining: number
  pct: number | null
}

export interface BudgetsStatus {
  month: string
  currency: string
  budgets: BudgetRow[]
  totals: { budgeted: number; effective: number; spent: number; remaining: number }
  total_budget: BudgetRow | null   // the "All spending" cap, if one exists
}

// Reserved pseudo-category name for the "All spending" budget.
export const TOTAL_BUDGET = '__total__'

export interface BudgetHistory {
  months: string[]
  currency: string
  series: {
    id: number
    category_name: string
    active: boolean
    rollover: boolean
    budget: (number | null)[]
    effective: (number | null)[]
    spent: (number | null)[]
  }[]
}

export interface BudgetSuggestions {
  window_months: number
  suggestions: { category_name: string; avg_monthly_spend: number; months_with_data: number }[]
}

export interface SyncIntegrationStatus {
  id: string
  name: string
  configured: boolean
  last_status: 'success' | 'error' | null
  last_message: string | null
  last_run_at: string | null
  last_success_at: string | null
  due: boolean
}

export interface SyncStatus {
  enabled: boolean
  interval_hours: number
  integrations: SyncIntegrationStatus[]
  results?: { id: string; name: string; result: string; message?: string }[]
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool' | 'system'
  content: string
  tool_calls?: unknown[]
  tool_call_id?: string
}

export interface AssistantInsight {
  title: string
  body: string
  severity: 'info' | 'good' | 'warning'
  action_label: string | null
  action_prompt: string | null
}

export interface AssistantInsights {
  insights: AssistantInsight[]
  generated_at: string
  ai_enabled: boolean
}

export interface AssistantEvidenceTransaction {
  id: number
  date: string
  description: string
  amount: number
  amount_base: number | null
  category: string | null
  account: string
  account_id: number
}

export interface AssistantAction {
  type: string
  label: string
  payload: Record<string, unknown>
}

export interface AssistantCleanupGroup {
  merchant: string
  count: number
  total_spend: number
  suggested_category: string | null
  evidence: AssistantEvidenceTransaction[]
  actions: AssistantAction[]
}

export interface AssistantCleanup {
  currency: string
  total: number
  sampled?: number
  groups: AssistantCleanupGroup[]
}

export interface AssistantBudgetRisk {
  category_name: string
  spent: number
  monthly_amount: number
  remaining: number
  pct: number
  severity: 'watch' | 'high' | 'over'
  action: AssistantAction
}

export interface AssistantReview {
  period: string
  currency: string
  summary: {
    income: number
    spending: number
    previous_spending: number
    net_cash_flow: number
    savings_rate: number | null
  }
  top_categories: { category: string; spent: number }[]
  category_changes: { category: string; current: number; previous: number; change: number }[]
  budget_risks: AssistantBudgetRisk[]
  cleanup: { total: number; groups: AssistantCleanupGroup[] }
  sections: {
    title: string
    body: string
    severity: 'info' | 'good' | 'warning'
    evidence: unknown[]
    actions: AssistantAction[]
  }[]
  guardrail: string
}

export interface BankLinkStatus {
  status: 'active' | 'expired' | 'unknown' | 'not_connected' | 'checking'
  valid_until?: string | null
  message?: string
  account_uid?: string
  account_count?: number
}

// ── Spostamenti (movement history) ─────────────────────────────────────────────
// Every endpoint returns aggregates; raw location points never reach the client
// in bulk. Area selections are POSTed so drawn shapes stay out of URLs.

export type MovementLevel = 'country' | 'region' | 'city' | 'place'

export interface MovementFilters {
  from?: string
  to?: string
  modes?: string[]
  category?: string | null
}

export interface MovementBubble {
  key: string
  name: string
  country: string
  lat: number | null
  lon: number | null
  visits: number
  seconds: number
  km: number
  km_by_mode: Record<string, number>
  spend: number
  spend_by_category: Record<string, number>
  first: string | null
  last: string | null
}

export interface MovementArc {
  key: string
  from_name: string
  to_name: string
  from: [number, number]
  to: [number, number]
  trips: number
  km: number
  modes: Record<string, number>
  first: string
  last: string
}

export interface MovementSpend {
  key: string
  name: string
  lat: number | null
  lon: number | null
  amount: number
  by_category: Record<string, number>
  top_category: string
  color: string
  days: number
}

export interface MovementPlace {
  key: string
  lat: number
  lon: number
  visits: number
  seconds: number
  semantic_type: string
  label: string | null
  label_id: number | null
  city: string
  country: string
  first: string
  last: string
}

export interface MovementTotals {
  visits: number
  seconds: number
  km: number
  km_by_mode: Record<string, number>
  spend: number
  spend_by_category: Record<string, number>
}

export interface MovementMapView {
  level: MovementLevel
  geo_available: boolean
  bubbles: MovementBubble[]
  arcs: MovementArc[]
  spending?: MovementSpend[]
  places?: MovementPlace[]
  heat?: { lat: number; lon: number; w: number }[]
  totals: MovementTotals
}

export interface MovementTxDay {
  date: string
  total: number
  place: string | null
  lat: number | null
  lon: number | null
  transactions: { id: number; description: string; amount: number; category: string; account: string }[]
}

export interface MovementDetail extends MovementBubble {
  found: boolean
  level: MovementLevel
  label: { id: number; label: string } | null
  semantic_types: Record<string, number>
  children: { name: string; visits: number; seconds: number }[]
  transactions_by_day: MovementTxDay[]
  days_with_spend: number
}

export interface MovementArcDetail {
  key: string
  count: number
  km: number
  modes: Record<string, number>
  trips: { date: string; start_time: string; mode: string; km: number; duration_s: number; from: string | null; to: string | null }[]
}

export interface MovementSelection extends MovementTotals {
  places: { key: string; name: string; seconds: number; visits: number }[]
  transactions_by_day: MovementTxDay[]
}

export interface MovementRoutes {
  limited: boolean
  max_days: number
  lines: { mode: string; date: string; km: number; coords: [number, number][] }[]
}

export interface MovementStatus {
  segments: number
  visits: number
  first: string | null
  last: string | null
  modes: string[]
  geo_available: boolean
  transactions_first: string | null
  transactions_last: string | null
}

export interface MovementHighlights {
  home: { city: string | null; country: string | null }
  countries: number
  cities: number
  km: number
  earth_laps: number
  days_away: number
  days_abroad: number
  modes: { mode: string; km: number; share: number }[]
  top_countries: { country: string; code: string; days: number }[]
  new_countries: { country: string; code: string; first: string }[]
  favourite_city: { city: string; country: string; days: number } | null
  longest_trip: { from: string | null; to: string | null; from_country: string | null; to_country: string | null; mode: string; km: number; date: string } | null
  farthest: { city: string | null; country: string | null; km: number; date: string } | null
  busiest_month: { month: string; km: number } | null
  trips: number
  spend_travel: number
  spend_travel_top: { name: string; start_date: string; amount: number }[]
}

export interface MovementTrip {
  id: string
  start_date: string
  end_date: string
  days: number
  name: string
  abroad: boolean
  countries: string[]
  cities: string[]
  km: number
  km_by_mode: Record<string, number>
  spend: number
  spend_on_spot: number
  spend_travel: number
  spend_by_category: Record<string, number>
  travel_costs: { date: string; description: string; amount: number; kind: string; reason: string }[]
}

export interface MovementTripDetail extends MovementTrip {
  movements: { date: string; start_time: string; mode: string; km: number; duration_s: number; from: string | null; to: string | null; coords: [number, number][] }[]
  places: { key: string; name: string; country: string; lat: number; lon: number; seconds: number; visits: number }[]
  transactions_by_day: MovementTxDay[]
  bbox?: [number, number, number, number]
}

export interface MovementHome {
  id: number
  label: string
  lat: number
  lon: number
  radius_km: number
  start_date: string | null
  end_date: string | null
}

export interface CityHit { name: string; region: string; country: string; lat: number; lon: number }

export interface MovementImportResult {
  read: number
  imported: number
  imported_segments: number
  imported_visits: number
  duplicates: number
  discarded: number
  discarded_reasons: Record<string, number>
}

export interface TripFlag { id: number; start_date: string; end_date: string; note: string }
export interface TripFlagSuggestion { start_date: string; end_date: string; country: string; country_name: string; km_car: number; note: string }
export interface TripFlagPreview {
  start_date: string
  end_date: string
  km_before: number
  km_after: number
  spend_before: number
  spend_after: number
  months: { month: string; km_before: number; km_after: number; spend_before: number; spend_after: number; l_per_100km_before: number | null; l_per_100km_after: number | null }[]
}

export interface FuelMonth {
  month: string
  km: number
  km_excluded: number
  km_abroad: number
  spend: number
  refunds: number
  net_spend: number
  spend_excluded: number
  fills: number
  eur_per_litre: number | null
  litres: number | null
  l_per_100km: number | null
  eur_per_100km: number | null
  checks: string[]
  check: boolean
  reliable: boolean
}

export interface FuelYear {
  year: string
  km: number
  net_spend: number
  litres: number
  fills: number
  months_to_check: number
  l_per_100km: number | null
  eur_per_100km: number | null
}

export interface FuelReport {
  months: FuelMonth[]
  years: FuelYear[]
  exclude_flags: boolean
  consumption_range: [number, number]
}

function movementQuery(f: MovementFilters, extra: Record<string, string | number | undefined> = {}) {
  const q = new URLSearchParams()
  if (f.from) q.set('from', f.from)
  if (f.to) q.set('to', f.to)
  if (f.modes?.length) q.set('modes', f.modes.join(','))
  if (f.category) q.set('category', f.category)
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') q.set(k, String(v))
  return q.toString()
}

export const movementsApi = {
  status: () => request<MovementStatus>('/movements/status'),
  trips: (f: MovementFilters) => request<MovementTrip[]>(`/movements/trips?${movementQuery(f)}`),
  trip: (start: string, end: string) => request<MovementTripDetail>(`/movements/trips/${start}/${end}`),
  homes: () => request<MovementHome[]>('/movements/homes'),
  createHome: (body: Omit<MovementHome, 'id'>) => request<MovementHome>('/movements/homes', { method: 'POST', body: JSON.stringify(body) }),
  updateHome: (id: number, body: Omit<MovementHome, 'id'>) => request<MovementHome>(`/movements/homes/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteHome: (id: number) => request<{ ok: boolean }>(`/movements/homes/${id}`, { method: 'DELETE' }),
  searchCities: (q: string) => request<CityHit[]>(`/movements/geo/cities?q=${encodeURIComponent(q)}`),
  highlights: (f: MovementFilters) => request<MovementHighlights>(`/movements/highlights?${movementQuery(f)}`),
  map: (f: MovementFilters, view: { zoom: number; bbox?: string; layers: string[] }) =>
    request<MovementMapView>(`/movements/map?${movementQuery(f, { zoom: view.zoom.toFixed(2), bbox: view.bbox, layers: view.layers.join(',') })}`),
  detail: (key: string, f: MovementFilters) => request<MovementDetail>(`/movements/detail?${movementQuery(f, { key })}`),
  arc: (key: string, f: MovementFilters) => request<MovementArcDetail>(`/movements/arc?${movementQuery(f, { key })}`),
  routes: (f: MovementFilters) => request<MovementRoutes>(`/movements/routes?${movementQuery(f)}`),
  selection: (polygon: [number, number][], f: MovementFilters) =>
    request<MovementSelection>('/movements/selection', {
      method: 'POST',
      body: JSON.stringify({ polygon, date_from: f.from || null, date_to: f.to || null, modes: f.modes ?? [], category: f.category || null }),
    }),
  countries: () => request<FeatureCollection>('/movements/geo/countries'),
  importTimeline: (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<MovementImportResult>('/movements/import', { method: 'POST', body: form })
  },
  setPlaceLabel: (lat: number, lon: number, label: string) =>
    request<{ id: number; label: string }>('/movements/places', { method: 'PUT', body: JSON.stringify({ lat, lon, label }) }),
  deletePlaceLabel: (id: number) => request<{ ok: boolean }>(`/movements/places/${id}`, { method: 'DELETE' }),
  tripFlags: () => request<TripFlag[]>('/movements/trip-flags'),
  tripFlagSuggestions: () => request<TripFlagSuggestion[]>('/movements/trip-flags/suggestions'),
  previewTripFlag: (body: Omit<TripFlag, 'id'>) =>
    request<TripFlagPreview>('/movements/trip-flags/preview', { method: 'POST', body: JSON.stringify(body) }),
  createTripFlag: (body: Omit<TripFlag, 'id'>) =>
    request<TripFlag>('/movements/trip-flags', { method: 'POST', body: JSON.stringify(body) }),
  updateTripFlag: (id: number, body: Omit<TripFlag, 'id'>) =>
    request<TripFlag>(`/movements/trip-flags/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteTripFlag: (id: number) => request<{ ok: boolean }>(`/movements/trip-flags/${id}`, { method: 'DELETE' }),
  fuel: (excludeFlags: boolean) => request<FuelReport>(`/movements/fuel?exclude_flags=${excludeFlags}`),
  setFuelPrice: (month: string, eurPerLitre: number) =>
    request<{ month: string; eur_per_litre: number }>(`/movements/fuel/prices/${month}`, { method: 'PUT', body: JSON.stringify({ eur_per_litre: eurPerLitre }) }),
}

export interface UsageSummary {
  days: number
  enabled: boolean
  events: number
  sessions: number
  first_event: string | null
  pages: { page: string; label: string; views: number; total_seconds: number; avg_seconds: number | null }[]
  never_visited: string[]
  actions: { action: string; label: string; count: number }[]
  never_used_actions: string[]
  forms: { form: string; label: string; started: number; submitted: number; abandoned: number }[]
  transitions: { from: string; to: string; count: number }[]
  paths: { steps: string[]; count: number }[]
  errors: { source: string; kind: string; status: number | null; count: number }[]
  error_total: number
  viewports: { bucket: string; count: number }[]
  themes: { theme: string; count: number }[]
}
