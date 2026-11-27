import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import UsageTracker from '../usage/UsageTracker'
import { _pendingEvents, normalizePage, safeSlug, setUsageEnabled, stopUsageTracking, track } from '../usage/tracker'

vi.mock('../api/client', () => ({ api: { settings: { all: vi.fn().mockResolvedValue({ usage_tracking_enabled: 'true' }) } } }))
vi.mock('../useTheme', () => ({ useTheme: () => ({ visualStyle: 'candy', isDark: true }) }))

function Page() {
  const navigate = useNavigate()
  return <>
    <button data-track="stale.save">Salva</button>
    <button>Untracked</button>
    <form data-track-form="budget" onSubmit={e => e.preventDefault()}>
      <label htmlFor="amount">Importo</label><input id="amount" />
    </form>
    <button onClick={() => navigate('/budgets?category=AFFITTO&amount=1491')}>Vai</button>
  </>
}

beforeEach(() => { vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true })) })
afterEach(() => { cleanup(); stopUsageTracking(); setUsageEnabled(true); vi.unstubAllGlobals() })

describe('usage tracker privacy helpers', () => {
  it('keeps only the route path, with numeric ids masked', () => {
    expect(normalizePage('/transactions?search=AFFITTO&start=2026-01-01')).toBe('/transactions')
    expect(normalizePage('/accounts/42/')).toBe('/accounts/:id')
    expect(normalizePage('/wealth/accounts#record')).toBe('/wealth/accounts')
  })

  it.each(['Conto Demo', 'spesa 1491,50', 'note-12345', '45.46,9.19', ''])('drops non-slug target %j', raw => {
    expect(safeSlug(raw)).toBeNull()
  })

  it('accepts code-defined ids', () => {
    expect(safeSlug('stale.save')).toBe('stale.save')
  })
})

describe('UsageTracker', () => {
  it('records page views, tracked clicks and abandoned forms — never typed text or query strings', async () => {
    render(<MemoryRouter initialEntries={['/wealth/accounts?action=update']}><UsageTracker /><Page /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: 'Salva' }))
    await userEvent.click(screen.getByRole('button', { name: 'Untracked' }))
    await userEvent.type(screen.getByLabelText('Importo'), '1491,50 AFFITTO')
    await userEvent.click(screen.getByRole('button', { name: 'Vai' }))

    const events = _pendingEvents()
    expect(events.map(e => e.kind)).toEqual(['page_view', 'env', 'action', 'form_start', 'page_leave', 'form_abandon', 'page_view'])
    expect(events[0]).toMatchObject({ kind: 'page_view', page: '/wealth/accounts' })
    expect(events[1]).toMatchObject({ kind: 'env', theme: 'candy/dark' })
    expect(events.filter(e => e.kind === 'action').map(e => e.target)).toEqual(['stale.save'])
    expect(events.at(-1)).toMatchObject({ kind: 'page_view', page: '/budgets', ref: '/wealth/accounts' })

    const flat = JSON.stringify(events)
    for (const secret of ['1491', 'AFFITTO', 'action=update', 'category=']) expect(flat).not.toContain(secret)
  })

  it('stops queueing when switched off', () => {
    render(<MemoryRouter><UsageTracker /></MemoryRouter>)
    setUsageEnabled(false)
    track({ kind: 'action', page: '/dashboard', target: 'nav.more' })
    expect(_pendingEvents()).toEqual([])
  })
})
