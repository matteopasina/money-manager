import { describe, expect, it } from 'vitest'
import { summarizeCashFlow, monthlyNetCashFlow, expectedMonthCashFlow } from '../utils/cashFlow'
import { computeMonthSummary, computeMetrics, computeNetWorthSeries } from '../pages/dashboard/data'
import type { Category, TransactionRow, BalanceRow } from '../api/client'

const categories: Category[] = [
  { id: 1, name: 'Investment', is_income: false, is_transfer: true, color: '#777' },
  { id: 2, name: 'Transfer', is_income: false, is_transfer: true, color: '#777' },
  { id: 3, name: 'Trade', is_income: false, is_transfer: true, color: '#777' },
  { id: 4, name: 'Dividends', is_income: true, is_transfer: false, color: '#777' },
]
const tx = (amount: number, category: string | null, date = '2026-10-01', amount_base = amount): TransactionRow => ({
  id: 1, account_id: 1, account: 'Bank', date, amount, amount_base, category,
  description: 'Example', value_date: null, reference: null, balance: null, notes: null,
})

describe('cash-flow accounting', () => {
  it('projects only outstanding payroll and remaining spending without double counting', () => {
    const salary = (amount: number, date: string) => ({ ...tx(amount, 'Income', date), description: 'INGRESO POR NÓMINA' })
    const rows = [salary(3000, '2026-07-27'), salary(3100, '2026-08-27'), salary(3200, '2026-09-25'),
      tx(-100, 'Food', '2026-07-20'), tx(-200, 'Food', '2026-08-20'), tx(-900, 'Food', '2026-09-20'),
      tx(-600, 'Housing', '2026-09-01'), tx(-10000, 'Investment', '2026-09-22'),
      tx(50, 'Reimbursements'), tx(-500, 'Housing'), salary(9999, '2026-10-27')]
    const forecast = expectedMonthCashFlow(rows, categories, '2026-10-17')
    expect(forecast).toMatchObject({ actual: -450, expectedSalary: 3100, salaryReceived: false, recurringDue: 0, spendingSamples: 3 })
    // Mean daily rate: (100/31 + 200/31 + 1500/30) / 3, for the 14 days left.
    expect(forecast!.remainingSpending).toBeCloseTo(278.49, 2)
    expect(forecast!.expected).toBeCloseTo(-450 + 3100 - 278.49, 2)
    const paid = expectedMonthCashFlow([...rows, salary(3000, '2026-10-16')], categories, '2026-10-17')
    expect(paid).toMatchObject({ actual: 2550, expectedSalary: 0, salaryReceived: true })
    expect(paid!.expected).toBeCloseTo(2550 - 278.49, 2)
    expect(expectedMonthCashFlow([salary(3000, '2026-09-27')], categories, '2026-10-17')).toBeNull()
  })
  describe('remaining spending estimate', () => {
    const salary = (date: string) => ({ ...tx(3000, 'Income', date), description: 'NOMINA' })
    const months = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09']
    // Amounts differ every month so groceries-style spending isn't detected as recurring.
    const base = months.flatMap((m, i) => [salary(`${m}-27`), tx(-(300 + i * 7), 'Food', `${m}-12`), tx(-(290 + i * 11), 'Food', `${m}-22`)])
    const rent = months.map(m => tx(-700, 'Housing', `${m}-20`))

    it('adds a recurring charge only until it has been paid this month', () => {
      const due = expectedMonthCashFlow([...base, ...rent], categories, '2026-10-10')!
      expect(due.recurringDue).toBe(700)
      const settled = expectedMonthCashFlow([...base, ...rent, tx(-700, 'Housing', '2026-10-09')], categories, '2026-10-10')!
      expect(settled.recurringDue).toBe(0)
      expect(due.remainingSpending - settled.remainingSpending).toBeCloseTo(700, 2)
    })
    it('does not let the most recent month alone set the estimate', () => {
      const plain = expectedMonthCashFlow(base, categories, '2026-10-10')!
      const oneOff = expectedMonthCashFlow([...base, tx(-3000, 'Other', '2026-09-26')], categories, '2026-10-10')!
      expect(oneOff.spendingSamples).toBe(6)
      expect(oneOff.remainingSpending - plain.remainingSpending).toBeLessThan(400)
    })
    it('uses up to 18 months and ignores anything older', () => {
      const old = tx(-90000, 'Other', '2025-03-15')
      const withOld = expectedMonthCashFlow([...base, old], categories, '2026-10-10')!
      expect(withOld.remainingSpending).toBeCloseTo(expectedMonthCashFlow(base, categories, '2026-10-10')!.remainingSpending, 2)
      const inWindow = expectedMonthCashFlow([...base, tx(-90, 'Other', '2025-04-15')], categories, '2026-10-10')!
      expect(inWindow.spendingSamples).toBe(7)
    })
    it('keeps the estimate inside its range and maps spending to the month-end bounds', () => {
      const varied = [...base, tx(-2000, 'Other', '2026-08-25'), tx(-40, 'Food', '2026-05-28')]
      const forecast = expectedMonthCashFlow(varied, categories, '2026-10-10')!
      expect(forecast.remainingLow).toBeLessThanOrEqual(forecast.remainingSpending)
      expect(forecast.remainingHigh).toBeGreaterThanOrEqual(forecast.remainingSpending)
      expect(forecast.expectedLow).toBeCloseTo(forecast.actual + forecast.expectedSalary - forecast.remainingHigh, 2)
      expect(forecast.expectedHigh).toBeCloseTo(forecast.actual + forecast.expectedSalary - forecast.remainingLow, 2)
    })
    it('expects nothing more on the last day of the month', () => {
      expect(expectedMonthCashFlow([...base, ...rent], categories, '2026-10-31')).toMatchObject({ remainingSpending: 0, remainingLow: 0, remainingHigh: 0, recurringDue: 0 })
    })
  })
  it('charts calendar gaps, converted cash flows and selected historical periods', () => {
    const rows = [tx(2000, 'Income', '2025-12-01'), tx(-100, 'Food', '2026-02-01', -90),
      tx(-500, 'Investment', '2026-02-02'), tx(-200, 'Trade', '2026-02-03'),
      tx(1000, 'Income', '2026-03-01'), tx(999, 'Income', '2026-10-19')]
    expect(monthlyNetCashFlow(rows, categories, '2026-10-17', '2026-02')).toEqual([
      { month: '2025-12', income: 2000, spending: 0, net: 2000 },
      { month: '2026-01', income: 0, spending: 0, net: 0 },
      { month: '2026-02', income: 0, spending: 90, net: -90 },
    ])
    expect(monthlyNetCashFlow(rows, categories, '2026-10-17', '2026-10').at(-1)?.net).toBe(0)
    expect(monthlyNetCashFlow([], categories, '2026-10-17', '2026-10')).toEqual([])
  })
  it('agrees with dashboard for funding, trades, rent, tax, refunds and future records', () => {
    const rows = [tx(2000, 'Income'), tx(-5000, 'Investment'), tx(5000, 'Transfer'),
      tx(-4000, 'Trade'), tx(1000, 'Trade'), tx(20, 'Dividends'), tx(-3, 'Dividends'),
      tx(-800, 'Housing'), tx(-10, null), tx(30, 'Shopping'), tx(-999, 'Housing', '2026-10-19')]
    const total = summarizeCashFlow(rows, categories, '2026-10-17')
    const dashboard = computeMonthSummary(rows, categories, '2026-10', '2026-10-17')
    expect([total.income, total.spending, total.transfersOut, total.investmentFunding, total.futureCount]).toEqual([2050, 813, 5000, 5000, 1])
    expect([dashboard.income, dashboard.spending, dashboard.net]).toEqual([2050, 813, 1237])
    expect([...total.months.values()]).toEqual([{ income: 2050, spend: 813, transfersOut: 5000 }])
  })
  it('distinguishes an ordinary own-account transfer from investment-labelled funding', () => {
    const result = summarizeCashFlow([tx(-100, 'Transfer'), tx(100, 'Transfer'), tx(-500, 'Investment')], categories, '2026-10-17')
    expect([result.transfersOut, result.investmentFunding, result.spending, result.income]).toEqual([600, 500, 0, 0])
  })
  it('uses converted amounts and preserves a zero conversion', () => {
    const result = summarizeCashFlow([tx(-100, 'Food', undefined, -90), tx(-100, 'Food', undefined, 0)], categories, '2026-10-17')
    expect(result.spending).toBe(90)
  })
  it('does not include future balance snapshots in current net worth or charts', () => {
    const balance = (date: string, amount: number): BalanceRow => ({ id: 1, account_id: 1, account: 'Bank', date, amount_base: amount, amount_native: amount, account_type: 'liquid', currency: 'EUR' })
    const rows = [balance('2026-10-01', 1000), balance('2026-10-19', 2000)]
    expect(computeMetrics(rows, '2026-10-17').totalNow).toBe(1000)
    expect(computeNetWorthSeries(rows, '2026-10-17')).toEqual({x: ['2026-10-01'], y: [1000]})
  })
})
