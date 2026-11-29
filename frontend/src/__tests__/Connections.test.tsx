import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Connections from '../pages/Connections'
import { api } from '../api/client'

vi.mock('../api/client', () => ({ SECRET_MASK: '__secret__', api: {
  settings: { all: vi.fn(), set: vi.fn() }, accounts: { list: vi.fn() },
  sync: { status: vi.fn(), runNow: vi.fn(), updateSettings: vi.fn() },
  bbva: { linkStatus: vi.fn(), exchangeCode: vi.fn(), connect: vi.fn() },
  revolut: { linkStatus: vi.fn(), exchangeCode: vi.fn() },
} }))

beforeEach(() => {
  window.history.replaceState(null, '', '/connections')
  vi.mocked(api.settings.all).mockResolvedValue({
    enablebanking_application_id: 'app', enablebanking_private_key: '__secret__',
    bbva_eb_session_id: 'session', bbva_eb_aspsp_name: 'BBVA', bbva_eb_aspsp_country: 'IT', bbva_account_id: '1',
  })
  vi.mocked(api.settings.set).mockResolvedValue(undefined)
  vi.mocked(api.accounts.list).mockResolvedValue([{ id: 1, name: 'Bank', currency: 'EUR', account_type: 'liquid', active: true }])
  vi.mocked(api.sync.status).mockResolvedValue({ enabled: true, interval_hours: 12, integrations: [] })
  vi.mocked(api.bbva.linkStatus).mockResolvedValue({ status: 'active', valid_until: '2026-12-28T21:05:43Z' })
})
afterEach(() => { cleanup(); vi.resetAllMocks(); window.history.replaceState(null, '', '/') })

describe('Connections', () => {
  it('shows bank consent expiry and can recheck it', async () => {
    render(<Connections />)
    expect(await screen.findByText(/Autorizzazione della banca valida fino al/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Verifica collegamento' }))
    await waitFor(() => expect(api.bbva.linkStatus).toHaveBeenCalledTimes(2))
  })

  it('keeps temporary failures distinct from expired consent', async () => {
    vi.mocked(api.bbva.linkStatus).mockRejectedValue(new Error('Bank temporarily unavailable'))
    render(<Connections />)
    expect(await screen.findByText(/Non significa che sia scaduta/)).toBeInTheDocument()
    expect(screen.getByText('Verifica non disponibile')).toBeInTheDocument()
    expect(screen.queryByText('Da ricollegare')).not.toBeInTheDocument()
  })

  it('disables imports after consent expiry and saves settings before reconnecting', async () => {
    vi.mocked(api.bbva.linkStatus).mockResolvedValue({ status: 'expired' })
    vi.mocked(api.bbva.connect).mockRejectedValue(new Error('Authorisation service unavailable'))
    render(<Connections />)
    const title = await screen.findByText('Da ricollegare')
    const card = within(title.closest('.card') as HTMLElement)
    expect(card.getByRole('button', { name: 'Sincronizza movimenti' })).toBeDisabled()
    await userEvent.click(card.getByRole('button', { name: 'Ricollega' }))
    await waitFor(() => expect(api.bbva.connect).toHaveBeenCalledWith(`${window.location.origin}/connections`))
    expect(api.settings.set).toHaveBeenCalledWith('bbva_account_id', '1')
    expect(api.settings.set).not.toHaveBeenCalledWith('enablebanking_private_key', '__secret__')
  })

  it('syncs one integration per request and reports each failure', async () => {
    const integration = (id: string, configured: boolean) => ({
      id, name: id.toUpperCase(), configured, last_status: null, last_message: null,
      last_run_at: null, last_success_at: null, due: configured,
    })
    vi.mocked(api.sync.status).mockResolvedValue({ enabled: true, interval_hours: 24, integrations: [
      integration('ib', true), integration('binance', false), integration('bbva', true)] })
    vi.mocked(api.sync.runNow)
      .mockResolvedValueOnce({ enabled: true, interval_hours: 24, integrations: [],
                               results: [{ id: 'ib', name: 'IB', result: 'success', message: 'ok' }] })
      .mockRejectedValueOnce(new Error('503 Service Unavailable'))
    render(<Connections />)
    await userEvent.click(await screen.findByRole('button', { name: 'Sincronizza ora' }))
    expect(await screen.findByText('Sync finished: 1 ok, 1 failed — see status below.')).toBeInTheDocument()
    expect(vi.mocked(api.sync.runNow).mock.calls).toEqual([['ib'], ['bbva']])
  })

  it('exchanges the bank callback once under StrictMode, after settings load', async () => {
    window.history.replaceState(null, '', '/connections?code=single-use&state=bbva')
    vi.mocked(api.bbva.exchangeCode).mockResolvedValue({ session_id: 'new-session', accounts: [] })
    render(<StrictMode><Connections /></StrictMode>)
    expect(await screen.findByText('BBVA collegato.')).toBeInTheDocument()
    expect(api.bbva.exchangeCode).toHaveBeenCalledExactlyOnceWith('single-use')
    await waitFor(() => expect(window.location.search).toBe(''))
  })
})
