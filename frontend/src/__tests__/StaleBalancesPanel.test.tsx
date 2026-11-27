import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import StaleBalancesPanel from '../pages/wealth/StaleBalancesPanel'
import { api, type Account, type BalanceRow } from '../api/client'
import { parseAmountInput } from '../utils/staleBalances'

vi.mock('../api/client', () => ({ api: {
  balances: { list: vi.fn(), createBatch: vi.fn() }, accounts: { list: vi.fn(), fxRates: vi.fn() }, settings: { all: vi.fn() },
} }))

const account = (id: number, name: string, currency = 'EUR'): Account => ({ id, name, currency, account_type: 'crypto', active: true })
const bal = (account_id: number, date: string, amount: number, currency = 'EUR'): BalanceRow => ({ id: account_id * 100, account_id, account: '', date, amount_native: amount, amount_base: amount, currency, account_type: 'crypto' })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-30T12:00:00'))
  vi.mocked(api.accounts.list).mockResolvedValue([account(1, 'Wallet A'), account(2, 'Wallet B'), account(3, 'Fresh'), account(4, 'Koruna', 'CZK')])
  vi.mocked(api.balances.list).mockResolvedValue([bal(1, '2026-09-01', 1000), bal(2, '2026-09-10', 250.5), bal(3, '2026-09-29', 5), bal(4, '2026-09-01', 20000, 'CZK')])
  vi.mocked(api.accounts.fxRates).mockResolvedValue([])
  vi.mocked(api.settings.all).mockResolvedValue({ base_currency: 'EUR' })
  vi.mocked(api.balances.createBatch).mockResolvedValue({ inserted: 2 })
})
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers() })

describe('stale balances checklist', () => {
  it('lists every stale account and saves the filled ones in one batch', async () => {
    const onSaved = vi.fn()
    render(<MemoryRouter><StaleBalancesPanel focusOnMount onSaved={onSaved} /></MemoryRouter>)
    const panel = await screen.findByRole('region', { name: '3 saldi da aggiornare' })
    expect(within(panel).queryByText('Fresh')).not.toBeInTheDocument()
    expect(screen.getByLabelText(/Koruna/)).toHaveFocus() // oldest first; ties by name
    await userEvent.type(screen.getByLabelText(/Wallet A/), '1.491,50')
    expect(screen.getByText(/\+.*491\.50/)).toBeInTheDocument()
    await userEvent.click(within(screen.getByLabelText(/Wallet B/).closest('li')!).getByRole('button', { name: 'Invariato' }))
    await userEvent.click(screen.getByRole('button', { name: 'Salva 2 saldi' }))
    expect(api.balances.createBatch).toHaveBeenCalledWith([
      { account_id: 1, date: '2026-09-30', amount_native: 1491.5, amount_base: 1491.5 },
      { account_id: 2, date: '2026-09-30', amount_native: 250.5, amount_base: 250.5 },
    ])
    expect(onSaved).toHaveBeenCalled()
  })

  it('explains what to fix instead of saving silently', async () => {
    render(<MemoryRouter><StaleBalancesPanel focusOnMount={false} onSaved={() => {}} /></MemoryRouter>)
    await userEvent.click(await screen.findByRole('button', { name: 'Salva saldo' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Inserisci almeno un importo')
    await userEvent.type(screen.getByLabelText(/Koruna/), '21000')
    await userEvent.click(screen.getByRole('button', { name: 'Salva saldo' }))
    expect(screen.getByText(/Manca il cambio CZK/)).toBeInTheDocument()
    expect(screen.getByLabelText(/Koruna/)).toHaveValue('21000')
    expect(api.balances.createBatch).not.toHaveBeenCalled()
  })
})

describe('stale balances checklist — progress, unchanged and impact', () => {
  it('shows Italian placeholders, toggles Invariato, fills the rest and reports the impact', async () => {
    vi.mocked(api.accounts.fxRates).mockResolvedValue([{ currency: 'CZK', rate_to_base: 0.04, updated_at: '2026-09-01' }])
    vi.mocked(api.balances.createBatch).mockResolvedValue({ inserted: 3 })
    render(<MemoryRouter><StaleBalancesPanel focusOnMount={false} onSaved={() => {}} /></MemoryRouter>)
    await screen.findByText('0 di 3 compilati')
    expect(screen.getByLabelText(/Wallet B/)).toHaveAttribute('placeholder', '250,50')

    const unchangedB = within(screen.getByLabelText(/Wallet B/).closest('li')!).getByRole('button', { name: 'Invariato' })
    await userEvent.click(unchangedB)
    expect(unchangedB).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText(/Wallet B/)).toHaveValue('250,50')
    await userEvent.click(unchangedB)
    expect(unchangedB).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByLabelText(/Wallet B/)).toHaveValue('')

    await userEvent.type(screen.getByLabelText(/Wallet A/), '1100')
    expect(screen.getByText('1 di 3 compilati')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Segna gli altri invariati' }))
    expect(screen.getByText('3 di 3 compilati')).toBeInTheDocument()
    expect(screen.getByLabelText(/Koruna/)).toHaveValue('20000,00')

    await userEvent.click(screen.getByRole('button', { name: 'Salva 3 saldi' }))
    expect(api.balances.createBatch).toHaveBeenCalledWith(expect.arrayContaining([
      { account_id: 1, date: '2026-09-30', amount_native: 1100, amount_base: 1100 },
      { account_id: 4, date: '2026-09-30', amount_native: 20000, amount_base: 800 },
    ]))
    expect(await screen.findByText(/Patrimonio \+€100 rispetto ai valori precedenti/)).toBeInTheDocument()
  })
})

describe('parseAmountInput', () => {
  it.each([
    ['1.491,50', 1491.5], ['1,491.50', 1491.5], ['1491.5', 1491.5], ['1491,5', 1491.5], ['1.491', 1491],
    ['0.125', 0.125], ['€ 1 491', 1491], ['-20', -20], ['12.000.000', 12000000], ['', null], ['abc', null],
  ])('%s → %s', (raw, expected) => expect(parseAmountInput(raw)).toBe(expected))
})
