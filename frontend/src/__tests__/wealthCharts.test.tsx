import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { BalanceRow } from '../api/client'
import TimeSeriesChart from '../components/TimeSeriesChart'
import AccountAllocationCard from '../pages/wealth/AccountAllocationCard'
import { buildAccountAllocation } from '../pages/dashboard/data'
import { chartDateRange } from '../utils/chartRange'

vi.mock('../components/MoneyChart', () => ({ default: ({ data, layout }: { data: unknown; layout: unknown }) =>
  <output data-testid="chart">{JSON.stringify({ data, layout })}</output>,
}))
afterEach(cleanup)
const balance = (account_id: number, date: string, amount_base: number, account = `Conto ${account_id}`): BalanceRow => ({
  id: account_id, account_id, date, amount_base, amount_native: amount_base * 2,
  account, currency: 'USD', account_type: 'liquid',
})

describe('chart periods', () => {
  it('anchors history to the latest recorded date, even with sparse old data', async () => {
    render(<TimeSeriesChart data={[]} dates={['2025-01-01', '2026-10-27']} anchor="2026-10-27" height={280} />)
    await userEvent.click(screen.getByRole('button', { name: '3M' }))
    expect(JSON.parse(screen.getByTestId('chart').textContent!).layout.xaxis.range).toEqual(['2026-07-27', '2026-10-27'])
    await userEvent.click(screen.getByRole('button', { name: '6M' }))
    expect(JSON.parse(screen.getByTestId('chart').textContent!).layout.xaxis.range).toEqual(['2026-04-27', '2026-10-27'])
    await userEvent.click(screen.getByRole('button', { name: 'Tutto' }))
    expect(JSON.parse(screen.getByTestId('chart').textContent!).layout.xaxis.range).toEqual(['2025-01-01', '2026-10-27'])
  })
  it('keeps actual history visible at 3M and 6M with a long forecast', async () => {
    const { rerender } = render(<TimeSeriesChart data={[]} dates={['2025-01-01', '2026-10-01', '2027-10-01']} anchor="2026-10-01" forecast height={380} />)
    await userEvent.click(screen.getByRole('button', { name: '3M' }))
    expect(JSON.parse(screen.getByTestId('chart').textContent!).layout.xaxis.range).toEqual(['2026-07-01', '2027-01-01'])
    expect(screen.getByRole('button', { name: '3M' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: '6M' }))
    expect(JSON.parse(screen.getByTestId('chart').textContent!).layout.xaxis.range).toEqual(['2026-04-01', '2027-04-01'])
    rerender(<TimeSeriesChart data={[]} dates={['2025-01-01', '2026-10-01', '2031-10-01']} anchor="2026-10-01" forecast height={380} />)
    expect(JSON.parse(screen.getByTestId('chart').textContent!).layout.xaxis.range).toEqual(['2026-04-01', '2027-04-01'])
  })
  it('clamps month ends and handles empty series', () => {
    expect(chartDateRange(['2024-05-31'], '2024-05-31', 3, true)).toEqual(['2024-02-29', '2024-08-31'])
    expect(chartDateRange([], '', 3)).toBeUndefined()
  })
})

describe('account allocation', () => {
  it('uses latest base balances by account ID, ignoring future snapshots', () => {
    const rows = [balance(1, '2026-01-01', 10), balance(1, '2026-10-01', 300, 'Same'),
      balance(2, '2026-09-01', 100, 'Same'), balance(1, '2026-11-01', 999), balance(3, '2026-10-01', 0)]
    const result = buildAccountAllocation(rows, '2026-10-27')
    expect(result.map(a => [a.id, a.amount, a.percent])).toEqual([[1, 300, 75], [2, 100, 25], [3, 0, 0]])
    expect(rows[0].amount_base).toBe(10)
  })
  it('lists negative and zero balances without giving them misleading pie slices', () => {
    render(<MemoryRouter><AccountAllocationCard balances={[balance(1, '2026-10-01', 300), balance(2, '2026-10-01', 100), balance(3, '2026-10-01', -50), balance(4, '2026-10-01', 0)]} asOf="2026-10-27" currency="EUR" /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Il peso di ogni conto' })).toBeInTheDocument()
    expect(screen.getByText('75,0%')).toBeInTheDocument()
    expect(screen.getByText('25,0%')).toBeInTheDocument()
    expect(screen.getByText('Saldo negativo')).toBeInTheDocument()
    expect(JSON.parse(screen.getByTestId('chart').textContent!).data[0].values).toEqual([300, 100])
    expect(screen.getAllByRole('listitem')).toHaveLength(4)
  })
  it('handles an empty portfolio and an all-negative portfolio', () => {
    const { rerender } = render(<MemoryRouter><AccountAllocationCard balances={[]} asOf="2026-10-27" currency="EUR" /></MemoryRouter>)
    expect(screen.getByText(/Aggiungi un saldo/)).toBeInTheDocument()
    rerender(<MemoryRouter><AccountAllocationCard balances={[balance(1, '2026-10-01', -50)]} asOf="2026-10-27" currency="EUR" /></MemoryRouter>)
    expect(screen.getByText(/Nessun saldo positivo da rappresentare/)).toBeInTheDocument()
    expect(screen.queryByTestId('chart')).not.toBeInTheDocument()
  })
})
