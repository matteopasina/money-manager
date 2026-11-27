import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import GoalCalculator from '../pages/GoalCalculator'
import { api } from '../api/client'

vi.mock('../api/client', () => ({ api: { analytics: { fire: vi.fn(), accountReturns: vi.fn() } } }))
vi.mock('../components/MoneyChart', () => ({ default: () => <div>Chart</div> }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('uses a separate scenario rate and reuses return information from the projection response', async () => {
  vi.mocked(api.analytics.fire).mockResolvedValue({
    current_nw: 50000, monthly_contribution: 500, monthly_expenses: 1000,
    fire_number: 300000, target_amount: 1000000, months_to_target: 360, years_to_target: 30,
    projection: [{date: '2026-11-01',amount: 50700}], currency: 'EUR',
    detected_income: 1500, detected_expenses: 1000, detected_return_pct: 24,
  })
  render(<MemoryRouter><GoalCalculator /></MemoryRouter>)
  expect(await screen.findByText(/Rendimento annualizzato registrato: 24.0%/)).toBeInTheDocument()
  expect(api.analytics.accountReturns).not.toHaveBeenCalled()
  expect(api.analytics.fire).toHaveBeenCalledWith(expect.objectContaining({annual_return_pct: 7}))
  expect(screen.getAllByDisplayValue('7')).toHaveLength(2)
})

it('sends inflation and cash rate, and shows where detected savings come from', async () => {
  vi.mocked(api.analytics.fire).mockResolvedValue({
    current_nw: 50000, monthly_contribution: 800, monthly_expenses: 1000,
    fire_number: 300000, target_amount: 1000000, months_to_target: 360, years_to_target: 30,
    real_return_pct: 4.9, real_cash_return_pct: 0,
    projection: [{date: '2026-11-01',amount: 50700}], currency: 'EUR',
    detected_income: 1500, detected_expenses: 1000, detected_return_pct: 8,
    detected_savings: {
      total: 800, from_transactions: 500, to_untracked_accounts: -100, months: 12,
      untracked_accounts: [{ account: 'Pension', account_type: 'pension', monthly: 400, since: '2025-11-01' }],
    },
    detected_return_excluded: [{ account: 'Pension', account_type: 'pension', reason: 'no_transactions' }],
  })
  render(<MemoryRouter><GoalCalculator /></MemoryRouter>)
  expect(await screen.findByText('Pension · stimato')).toBeInTheDocument()
  expect(screen.getByText(/Esclusi: Pension/)).toBeInTheDocument()
  expect(screen.getByText(/euro di oggi\./)).toBeInTheDocument()
  expect(api.analytics.fire).toHaveBeenCalledWith(expect.objectContaining({ inflation_pct: 2, cash_return_pct: 2 }))
})
