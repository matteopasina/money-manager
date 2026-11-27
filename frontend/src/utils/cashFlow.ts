import type { Category, TransactionRow } from '../api/client'

export type CashFlowKind = 'income' | 'spending' | 'transfer' | 'trade'
export const baseAmount = (row: TransactionRow) => row.amount_base ?? row.amount

/** Signs determine incoming/outgoing cash. Income labels never hide a debit. */
export function cashFlowKind(row: TransactionRow, transfers: Set<string>): CashFlowKind {
  if (row.category === 'Trade') return 'trade'
  if (transfers.has(row.category ?? '')) return 'transfer'
  return baseAmount(row) > 0 ? 'income' : 'spending'
}

export function summarizeCashFlow(rows: TransactionRow[], categories: Category[], asOf: string) {
  const transfers = new Set(categories.filter(c => c.is_transfer).map(c => c.name))
  const months = new Map<string, { income: number; spend: number; transfersOut: number }>()
  let income = 0, spending = 0, transfersOut = 0, investmentFunding = 0, futureCount = 0
  for (const row of rows) {
    if (row.date > asOf) { futureCount++; continue }
    const kind = cashFlowKind(row, transfers)
    if (kind === 'trade') continue
    const month = row.date.slice(0, 7)
    if (!months.has(month)) months.set(month, { income: 0, spend: 0, transfersOut: 0 })
    const totals = months.get(month)!
    const amount = baseAmount(row)
    if (kind === 'income') { income += amount; totals.income += amount }
    else if (kind === 'spending') { spending -= amount; totals.spend -= amount }
    else if (amount < 0) {
      transfersOut -= amount
      totals.transfersOut -= amount
      if (row.category === 'Investment') investmentFunding -= amount
    }
  }
  return { income, spending, transfersOut, investmentFunding, futureCount, months }
}

/** Calendar months up to the selected month, with gaps visible as zero activity. */
export function monthlyNetCashFlow(rows: TransactionRow[], categories: Category[], asOf: string, endMonth: string) {
  const { months } = summarizeCashFlow(rows, categories, asOf)
  const end = endMonth < asOf.slice(0, 7) ? endMonth : asOf.slice(0, 7)
  const first = [...months.keys()].filter(month => month <= end).sort()[0]
  if (!first) return []
  const [year, month] = end.split('-').map(Number)
  const endIndex = year * 12 + month - 1
  const [firstYear, firstMonth] = first.split('-').map(Number)
  const startIndex = Math.max(firstYear * 12 + firstMonth - 1, endIndex - 11)
  return Array.from({ length: endIndex - startIndex + 1 }, (_, i) => {
    const index = startIndex + i
    const key = `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
    const totals = months.get(key)
    return { month: key, income: totals?.income ?? 0, spending: totals?.spend ?? 0,
      net: (totals?.income ?? 0) - (totals?.spend ?? 0) }
  })
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function quantile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b)
  const position = p * (sorted.length - 1)
  const lower = Math.floor(position)
  const upper = Math.min(lower + 1, sorted.length - 1)
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)
}

const SPENDING_HISTORY_MONTHS = 18
const RECURRING_LOOKBACK_MONTHS = 4
const RECURRING_MIN_MONTHS = 3
const RECURRING_MIN_AMOUNT = 15

/**
 * Spending still to come this month, split so one-offs don't distort it:
 * recurring charges not yet seen + mean daily non-recurring spend x days left.
 * The range is the P10-P90 of what past months actually spent after this day.
 * Parameters were chosen by backtesting; more complex variants did not beat it.
 */
function estimateRemainingSpending(spend: TransactionRow[], monthIndex: number, day: number, lastDay: number) {
  const none = { remainingSpending: 0, remainingLow: 0, remainingHigh: 0, recurringDue: 0, spendingSamples: 0 }
  const rowIndex = (row: TransactionRow) => Number(row.date.slice(0, 4)) * 12 + Number(row.date.slice(5, 7)) - 1
  const amount = (row: TransactionRow) => Math.abs(baseAmount(row))
  const chargeKey = (row: TransactionRow) => `${row.account_id}:${amount(row).toFixed(2)}`
  const byMonth = new Map<number, TransactionRow[]>()
  for (const row of spend) byMonth.set(rowIndex(row), [...(byMonth.get(rowIndex(row)) ?? []), row])
  const history = Array.from({ length: SPENDING_HISTORY_MONTHS }, (_, i) => monthIndex - i - 1).filter(index => byMonth.has(index))
  if (!history.length) return none

  // Bank descriptions are generic, so a repeated exact amount on one account identifies a recurring charge.
  const seen = new Map<string, { value: number; monthsAgo: Set<number> }>()
  for (let monthsAgo = 1; monthsAgo <= RECURRING_LOOKBACK_MONTHS; monthsAgo++) {
    for (const row of byMonth.get(monthIndex - monthsAgo) ?? []) {
      if (amount(row) < RECURRING_MIN_AMOUNT) continue
      const entry = seen.get(chargeKey(row)) ?? { value: amount(row), monthsAgo: new Set<number>() }
      seen.set(chargeKey(row), { ...entry, monthsAgo: entry.monthsAgo.add(monthsAgo) })
    }
  }
  const recurring = new Map([...seen].filter(([, { monthsAgo }]) =>
    monthsAgo.size >= RECURRING_MIN_MONTHS && (monthsAgo.has(1) || monthsAgo.has(2))))
  const paid = new Set((byMonth.get(monthIndex) ?? []).map(chargeKey))
  const recurringDue = day === lastDay ? 0 : [...recurring].reduce((sum, [key, { value }]) => paid.has(key) ? sum : sum + value, 0)
  if (day === lastDay) return { ...none, spendingSamples: history.length }

  const nonRecurring = (index: number) => (byMonth.get(index) ?? []).filter(row => !recurring.has(chargeKey(row)))
  const daysIn = (index: number) => new Date(Math.floor(index / 12), index % 12 + 1, 0).getDate()
  const dailyRates = history.map(index => nonRecurring(index).reduce((sum, row) => sum + amount(row), 0) / daysIn(index))
  const spentAfterDay = history.map(index => nonRecurring(index)
    .reduce((sum, row) => sum + (Number(row.date.slice(8, 10)) > day ? amount(row) : 0), 0))
  const remainingSpending = recurringDue + (lastDay - day) * dailyRates.reduce((sum, rate) => sum + rate, 0) / dailyRates.length
  return {
    remainingSpending, recurringDue, spendingSamples: history.length,
    remainingLow: Math.min(remainingSpending, recurringDue + quantile(spentAfterDay, 0.1)),
    remainingHigh: Math.max(remainingSpending, recurringDue + quantile(spentAfterDay, 0.9)),
  }
}

/** End-of-month estimate: actual cash + outstanding payroll - estimated remaining spending. */
export function expectedMonthCashFlow(rows: TransactionRow[], categories: Category[], asOf: string) {
  const month = asOf.slice(0, 7)
  const day = Number(asOf.slice(8, 10))
  const transfers = new Set(categories.filter(c => c.is_transfer).map(c => c.name))
  const relevant = rows.filter(row => row.date <= asOf && !['transfer', 'trade'].includes(cashFlowKind(row, transfers)))
  const payroll = (row: TransactionRow) => baseAmount(row) > 0 && /stipendio|salary|payroll|n[oó]mina/i.test(`${row.description} ${row.reference ?? ''}`)
  const [year, number] = month.split('-').map(Number)
  const index = year * 12 + number - 1
  const history = Array.from({ length: 3 }, (_, i) => {
    const previous = index - i - 1
    const key = `${Math.floor(previous / 12)}-${String(previous % 12 + 1).padStart(2, '0')}`
    return relevant.filter(row => row.date.slice(0, 7) === key)
  }).filter(monthRows => monthRows.length > 0)
  const salaries = history.map(monthRows => monthRows.filter(payroll).reduce((sum, row) => sum + baseAmount(row), 0)).filter(value => value > 0)
  if (history.length < 2 || salaries.length < 2) return null
  const current = relevant.filter(row => row.date.slice(0, 7) === month)
  const actual = current.reduce((sum, row) => sum + baseAmount(row), 0)
  const salaryReceived = current.some(payroll)
  const expectedSalary = salaryReceived ? 0 : median(salaries)
  const lastDay = new Date(year, number, 0).getDate()
  const estimate = estimateRemainingSpending(relevant.filter(row => baseAmount(row) < 0), index, day, lastDay)
  const base = actual + expectedSalary
  return { actual, expected: base - estimate.remainingSpending, expectedLow: base - estimate.remainingHigh, expectedHigh: base - estimate.remainingLow,
    expectedSalary, ...estimate, salaryReceived, salarySamples: salaries.length, payday: 27 }
}
