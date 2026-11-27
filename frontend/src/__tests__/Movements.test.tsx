// Spostamenti page: MapLibre and the API are mocked; data is synthetic.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FuelMonth, MovementHighlights, MovementMapView, MovementTrip } from '../api/client'

const mapInstances: FakeMap[] = []
class FakeMap {
  handlers: Record<string, ((...a: unknown[]) => void)[]> = {}
  sources: Record<string, { setData: ReturnType<typeof vi.fn> }> = {}
  layers = new Set<string>()
  dragPan = { enable: vi.fn(), disable: vi.fn() }
  flyTo = vi.fn()
  fitBounds = vi.fn()
  setSky = vi.fn()
  setProjection = vi.fn()
  constructor() {
    mapInstances.push(this)
    setTimeout(() => this.fire('load'), 0)
  }
  on(type: string, a: unknown, b?: unknown) {
    const fn = (typeof a === 'function' ? a : b) as (...x: unknown[]) => void
    const key = typeof a === 'string' ? `${type}:${a}` : type
    ;(this.handlers[key] ??= []).push(fn)
    return this
  }
  once(type: string, fn: () => void) { return this.on(type, fn) }
  fire(type: string, ...args: unknown[]) { (this.handlers[type] ?? []).forEach(f => f(...args)) }
  addControl() { return this }
  addSource(id: string) { this.sources[id] = { setData: vi.fn() } }
  getSource(id: string) { return this.sources[id] }
  removeSource(id: string) { delete this.sources[id] }
  addLayer(l: { id: string }) { this.layers.add(l.id) }
  getLayer(id: string) { return this.layers.has(id) ? { id } : undefined }
  removeLayer(id: string) { this.layers.delete(id) }
  setPaintProperty() {}
  setFeatureState() {}
  getZoom() { return 1.4 }
  getBounds() { return { getWest: () => -10, getSouth: () => 30, getEast: () => 30, getNorth: () => 60 } }
  getCanvas() { return { style: {} as Record<string, string> } }
  getCanvasContainer() { return document.createElement('div') }
  queryRenderedFeatures() { return [] }
  unproject() { return { lng: 0, lat: 0 } }
  remove() {}
}
vi.mock('maplibre-gl', () => ({
  Map: FakeMap,
  NavigationControl: class {},
  Popup: class { setLngLat() { return this } setText() { return this } addTo() { return this } remove() {} },
  Marker: class { setLngLat() { return this } addTo() { return this } remove() {} },
  setWorkerUrl: vi.fn(),
}))
vi.mock('maplibre-gl/dist/maplibre-gl.css', () => ({}))
vi.mock('maplibre-gl/dist/maplibre-gl-worker.mjs?url', () => ({ default: '/worker.mjs' }))
vi.mock('../components/MoneyChart', () => ({ default: () => <div data-testid="money-chart" /> }))

const webgl = { ok: true }
vi.mock('../pages/movements/format', async importOriginal => ({
  ...(await importOriginal<typeof import('../pages/movements/format')>()),
  webglAvailable: () => webgl.ok,
}))

vi.mock('../api/client', () => ({
  api: { categories: { list: vi.fn() } },
  movementsApi: {
    status: vi.fn(), highlights: vi.fn(), trips: vi.fn(), trip: vi.fn(), homes: vi.fn(), createHome: vi.fn(),
    updateHome: vi.fn(), deleteHome: vi.fn(), searchCities: vi.fn(), map: vi.fn(), detail: vi.fn(), arc: vi.fn(), routes: vi.fn(), selection: vi.fn(), countries: vi.fn(),
    importTimeline: vi.fn(), setPlaceLabel: vi.fn(), deletePlaceLabel: vi.fn(),
    tripFlags: vi.fn(), tripFlagSuggestions: vi.fn(), previewTripFlag: vi.fn(), createTripFlag: vi.fn(),
    updateTripFlag: vi.fn(), deleteTripFlag: vi.fn(), fuel: vi.fn(), setFuelPrice: vi.fn(),
  },
}))

import { api, movementsApi } from '../api/client'
import Movements from '../pages/movements/Movements'
import { ReconciliationTable } from '../pages/movements/FuelTab'
import { arcsToGeoJSON, boxPolygon, bubblesToGeoJSON, closePolygon, curvedLine, flyZoomFor, spendingToGeoJSON } from '../pages/movements/mapData'

const VIEW: MovementMapView = {
  level: 'country', geo_available: true,
  bubbles: [
    { key: 'country:AA', name: 'Paese Uno', country: 'AA', lat: 10, lon: 20, visits: 30, seconds: 864000, km: 500,
      km_by_mode: { IN_PASSENGER_VEHICLE: 400, WALKING: 100 }, spend: 300, spend_by_category: { Food: 200, Groceries: 100 }, first: '2026-01-01', last: '2026-03-01' },
    { key: 'country:BB', name: 'Paese Due', country: 'BB', lat: 40, lon: -5, visits: 3, seconds: 86400, km: 0,
      km_by_mode: {}, spend: 0, spend_by_category: {}, first: '2026-02-01', last: '2026-02-03' },
  ],
  arcs: [{ key: 'city:AA|R|X~city:BB|S|Y', from_name: 'Città X', to_name: 'Città Y', from: [20, 10], to: [-5, 40], trips: 2, km: 3000,
    modes: { FLYING: 2 }, first: '2026-02-01', last: '2026-02-03' }],
  spending: [{ key: 'country:AA', name: 'Paese Uno', lat: 10, lon: 20, amount: 300, by_category: { Food: 200, Groceries: 100 }, top_category: 'Food', color: '#3F7A55', days: 4 }],
  totals: { visits: 33, seconds: 950400, km: 500, km_by_mode: { IN_PASSENGER_VEHICLE: 400, WALKING: 100 }, spend: 300, spend_by_category: { Food: 200, Groceries: 100 } },
}

const HIGHLIGHTS: MovementHighlights = {
  home: { city: 'Città X', country: 'Paese Uno' }, countries: 2, cities: 5, km: 41000, earth_laps: 1.02, days_away: 40, days_abroad: 12,
  modes: [{ mode: 'IN_PASSENGER_VEHICLE', km: 30000, share: 0.73 }, { mode: 'FLYING', km: 11000, share: 0.27 }],
  top_countries: [{ country: 'Paese Uno', code: 'AA', days: 300 }, { country: 'Paese Due', code: 'BB', days: 12 }],
  new_countries: [{ country: 'Paese Due', code: 'BB', first: '2026-02-01' }],
  favourite_city: { city: 'Città Y', country: 'Paese Due', days: 9 },
  longest_trip: { from: 'Città X', to: 'Città Y', from_country: 'Paese Uno', to_country: 'Paese Due', mode: 'FLYING', km: 1500, date: '2026-02-01' },
  farthest: { city: 'Città Z', country: 'Paese Due', km: 1800, date: '2026-02-02' },
  busiest_month: { month: '2026-02', km: 5000 }, trips: 1, spend_travel: 640, spend_travel_top: [{ name: 'Paese Due', start_date: '2026-02-01', amount: 640 }],
}

const TRIP: MovementTrip = { id: '2026-02-01', start_date: '2026-02-01', end_date: '2026-02-07', days: 7, name: 'Paese Due', abroad: true,
  countries: ['Paese Due'], cities: ['Città Y'], km: 3200, km_by_mode: { FLYING: 3000, IN_PASSENGER_VEHICLE: 200 }, spend: 640, spend_on_spot: 400, spend_travel: 240,
  travel_costs: [{ date: '2026-01-10', description: 'Compagnia aerea finta', amount: 240, kind: 'volo', reason: 'volo pagato 22 giorni prima della partenza' }],
  spend_by_category: { Food: 400, Shopping: 240 } }

function month(m: Partial<FuelMonth> & { month: string }): FuelMonth {
  return { km: 0, km_excluded: 0, km_abroad: 0, spend: 0, refunds: 0, net_spend: 0, spend_excluded: 0, fills: 0, eur_per_litre: 1.8,
    litres: null, l_per_100km: null, eur_per_100km: null, checks: [], check: false, reliable: true, ...m }
}

beforeEach(() => {
  webgl.ok = true
  mapInstances.length = 0
  vi.mocked(api.categories.list).mockResolvedValue([
    { id: 1, name: 'Food', color: '#3F7A55', is_income: false, is_transfer: false },
    { id: 2, name: 'Transfer', color: '#000', is_income: false, is_transfer: true },
  ])
  vi.mocked(movementsApi.status).mockResolvedValue({ segments: 10, visits: 33, first: '2025-01-01', last: '2026-03-31',
    modes: ['IN_PASSENGER_VEHICLE', 'FLYING', 'WALKING'], geo_available: true, transactions_first: '2025-06-01', transactions_last: '2026-03-31' })
  vi.mocked(movementsApi.map).mockResolvedValue(VIEW)
  vi.mocked(movementsApi.highlights).mockResolvedValue(HIGHLIGHTS)
  vi.mocked(movementsApi.trips).mockResolvedValue([TRIP])
  vi.mocked(movementsApi.trip).mockResolvedValue({ ...TRIP,
    movements: [
      { date: '2026-02-01', start_time: '2026-02-01T08:00:00+01:00', mode: 'FLYING', km: 1500, duration_s: 9000, from: 'Città X', to: 'Città Y', coords: [[20, 10], [-5, 40]] },
      { date: '2026-02-03', start_time: '2026-02-03T10:00:00+01:00', mode: 'IN_PASSENGER_VEHICLE', km: 200, duration_s: 9000, from: 'Città Y', to: 'Città W', coords: [[-5, 40], [-4, 41]] },
    ],
    places: [{ key: 'tripcity:BB|Città Y', name: 'Città Y', country: 'Paese Due', lat: 40, lon: -5, seconds: 400000, visits: 9 }],
    transactions_by_day: [{ date: '2026-02-03', total: 55, place: 'Città Y', lat: 40, lon: -5, transactions: [] }],
    bbox: [-5, 10, 20, 41] })
  vi.mocked(movementsApi.routes).mockResolvedValue({ limited: false, max_days: 31, lines: [] })
  vi.mocked(movementsApi.countries).mockResolvedValue({ type: 'FeatureCollection', features: [] })
  vi.mocked(movementsApi.detail).mockResolvedValue({ ...VIEW.bubbles[0], found: true, level: 'country', label: null, semantic_types: {},
    children: [{ name: 'Regione Alfa', visits: 20, seconds: 500000 }], days_with_spend: 1,
    transactions_by_day: [{ date: '2026-02-02', total: 42, place: 'Città X', lat: 10, lon: 20,
      transactions: [{ id: 7, description: 'Trattoria finta', amount: -42, category: 'Food', account: 'Conto' }] }] })
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('mapData helpers', () => {
  it('scales bubbles by the chosen metric and skips unlocated groups', () => {
    const fc = bubblesToGeoJSON([...VIEW.bubbles, { ...VIEW.bubbles[1], key: 'x', lat: null }], 'visits')
    expect(fc.features).toHaveLength(2)
    const [big, small] = fc.features.map(f => f.properties!.radius as number)
    expect(big).toBeGreaterThan(small)
  })

  it('draws curved arcs that end on both cities, short way across the antimeridian', () => {
    const line = curvedLine([170, 0], [-170, 0])
    expect(line[0]).toEqual([170, 0])
    expect(line[line.length - 1][0]).toBe(190)
    expect(line[16][1]).not.toBe(0)   // bulges sideways
    const fc = arcsToGeoJSON(VIEW.arcs)
    expect(fc.features[0].properties).toMatchObject({ trips: 2, label: 'Città X ↔ Città Y' })
  })

  it('sizes spending bubbles by the filtered category', () => {
    const all = spendingToGeoJSON(VIEW.spending, null).features[0].properties!
    const food = spendingToGeoJSON(VIEW.spending, 'Food').features[0].properties!
    expect(all.amount).toBe(300)
    expect(food.amount).toBe(200)
    expect(spendingToGeoJSON(VIEW.spending, 'Health').features).toHaveLength(0)
  })

  it('builds selection polygons and fly-to zooms', () => {
    expect(boxPolygon([0, 0], [2, 1])).toEqual([[0, 0], [2, 0], [2, 1], [0, 1]])
    expect(closePolygon([[0, 0], [1, 0], [1, 1]])).toHaveLength(4)
    expect(flyZoomFor('country:IT')).toBeLessThan(flyZoomFor('city:IT|L|M'))
  })
})

describe('Movements page', () => {
  it('shows the empty state with the importer when there is no data', async () => {
    vi.mocked(movementsApi.status).mockResolvedValue({ segments: 0, visits: 0, first: null, last: null, modes: [], geo_available: true, transactions_first: null, transactions_last: null })
    render(<Movements />)
    expect(await screen.findByText(/Non ci sono ancora spostamenti/)).toBeInTheDocument()
    expect(screen.getByLabelText('File della Timeline')).toBeInTheDocument()
  })

  it('shows headline numbers and highlights, with few controls', async () => {
    render(<Movements />)
    expect(await screen.findByText('41.000 km')).toBeInTheDocument()
    expect(screen.getByText('1,02 giri della Terra')).toBeInTheDocument()
    expect(screen.getByText('40')).toBeInTheDocument()
    expect(screen.getByText('Città X → Città Y')).toBeInTheDocument()
    expect(screen.getByText('Città Z')).toBeInTheDocument()
    expect(screen.getByText(/Prima volta: Paese Due/)).toBeInTheDocument()
    expect(screen.getAllByTitle(/i km in auto sono una sovrastima/).length).toBeGreaterThan(0)
    // No filter bar or layer toggles on the main view.
    expect(screen.queryByRole('checkbox', { name: /Posti/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Riquadro' })).not.toBeInTheDocument()
  })

  it('loads the globe with aggregated layers and changes period with one click', async () => {
    render(<Movements />)
    await screen.findByText('41.000 km')
    await waitFor(() => expect(mapInstances).toHaveLength(1))
    const map = mapInstances[0]
    await waitFor(() => {
      const last = map.sources.bubbles?.setData.mock.calls.at(-1)?.[0] as GeoJSON.FeatureCollection | undefined
      expect(last?.features).toHaveLength(2)
    })
    expect(vi.mocked(movementsApi.highlights).mock.calls[0][0]).toMatchObject({ from: '2025-03-31', to: '2026-03-31' })
    await userEvent.click(screen.getByRole('button', { name: '2025' }))
    await waitFor(() => expect(vi.mocked(movementsApi.highlights).mock.lastCall![0]).toMatchObject({ from: '2025-01-01', to: '2025-12-31' }))
    // Every year with data gets its own button (status: 2025-01-01 → 2026-03-31).
    const periods = within(screen.getByRole('group', { name: 'Periodo' })).getAllByRole('button').map(b => b.textContent)
    expect(periods).toEqual(['Ultimi 12 mesi', '2026', '2025', 'Sempre'])
    await userEvent.click(screen.getByRole('button', { name: 'Sempre' }))
    await waitFor(() => expect(vi.mocked(movementsApi.map).mock.lastCall![0]).toMatchObject({ from: '', to: '' }))
  })

  it('offers every year since the first data, not just the last two', async () => {
    vi.mocked(movementsApi.status).mockResolvedValue({ segments: 10, visits: 33, first: '2013-07-18', last: '2026-11-07',
      modes: ['WALKING'], geo_available: true, transactions_first: '2023-10-03', transactions_last: '2026-11-06' })
    render(<Movements />)
    const group = await screen.findByRole('group', { name: 'Periodo' })
    const labels = within(group).getAllByRole('button').map(b => b.textContent)
    expect(labels).toHaveLength(16)
    expect(labels.slice(0, 3)).toEqual(['Ultimi 12 mesi', '2026', '2025'])
    expect(labels.slice(-2)).toEqual(['2013', 'Sempre'])
    await userEvent.click(within(group).getByRole('button', { name: '2016' }))
    await waitFor(() => expect(vi.mocked(movementsApi.highlights).mock.lastCall![0]).toMatchObject({ from: '2016-01-01', to: '2016-12-31' }))
  })

  it('clicking a bubble flies there and shows a small card', async () => {
    render(<Movements />)
    await screen.findByText('41.000 km')
    await waitFor(() => {
      const last = mapInstances[0]?.sources.bubbles?.setData.mock.calls.at(-1)?.[0] as GeoJSON.FeatureCollection | undefined
      expect(last?.features).toHaveLength(2)
    })
    const map = mapInstances[0]
    map.queryRenderedFeatures = () => [{ layer: { id: 'bubbles' }, properties: { key: 'country:AA' }, geometry: { type: 'Point', coordinates: [20, 10] } }] as never
    map.fire('click', { point: { x: 1, y: 1 } })
    const card = await screen.findByRole('status')
    expect(within(card).getByText('Paese Uno')).toBeInTheDocument()
    expect(within(card).getByText('10 giorni · 30 visite')).toBeInTheDocument()
    await waitFor(() => expect(map.flyTo).toHaveBeenCalledWith(expect.objectContaining({ center: [20, 10] })))
    await userEvent.click(within(card).getByRole('button', { name: 'Chiudi' }))
    expect(screen.queryByText('10 giorni · 30 visite')).not.toBeInTheDocument()
  })

  it('keeps fuel, trip flags and import in a collapsed section, with the no-background switch', async () => {
    vi.mocked(movementsApi.fuel).mockResolvedValue({ months: [month({ month: '2026-02', km: 800, net_spend: 70, fills: 1 })],
      years: [{ year: '2026', km: 800, net_spend: 70, litres: 38.9, fills: 1, months_to_check: 0, l_per_100km: 4.86, eur_per_100km: 8.75 }],
      exclude_flags: true, consumption_range: [4, 9] })
    render(<Movements />)
    await screen.findByText('41.000 km')
    const details = screen.getByText('Case, carburante, viaggi esclusi e import').closest('details')!
    expect(details).not.toHaveAttribute('open')
    expect(movementsApi.fuel).not.toHaveBeenCalled()   // nothing loads until opened
    vi.mocked(movementsApi.homes).mockResolvedValue([])
    await userEvent.click(screen.getByText('Case, carburante, viaggi esclusi e import'))
    expect(await screen.findByText(/Dove abitavi e quando/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Carburante' }))
    expect(await screen.findByText('Escludi i viaggi segnati (noleggi, taxi)', { exact: false })).toBeInTheDocument()
    await waitFor(() => expect(mapInstances[0]?.sources.bubbles).toBeDefined())
    const map = mapInstances[0]
    expect(map.getSource('osm' as never)).toBeDefined()
    await userEvent.click(screen.getByLabelText(/Mappa senza sfondo/))
    await waitFor(() => expect(map.getSource('osm' as never)).toBeUndefined())
    expect(movementsApi.countries).toHaveBeenCalled()
  })

  it('lists trips and opens one with all its movements and total spending', async () => {
    render(<Movements />)
    const tripButton = await screen.findByRole('button', { name: /Paese Due.*7 giorni/ })
    expect(within(tripButton).getByText('640 €')).toBeInTheDocument()
    expect(within(tripButton).getByText('di cui 240 € voli e alloggi')).toBeInTheDocument()
    await userEvent.click(tripButton)
    const heading = await screen.findByRole('heading', { name: 'Paese Due', level: 2 })
    const panel = within(heading.closest('.spost-trip-panel') as HTMLElement)
    expect(movementsApi.trip).toHaveBeenCalledWith('2026-02-01', '2026-02-07')
    expect(panel.getByText('Città X → Città Y')).toBeInTheDocument()
    expect(panel.getByText('Città Y → Città W')).toBeInTheDocument()
    expect(panel.getByText('640 €')).toBeInTheDocument()           // trip total
    expect(panel.getByText('55 €')).toBeInTheDocument()            // spending of that day
    expect(panel.getByText('Compagnia aerea finta')).toBeInTheDocument()
    expect(panel.getByText(/volo pagato 22 giorni prima della partenza/)).toBeInTheDocument()
    expect(panel.getByText(/^Sul posto \(/).closest('li')).toHaveTextContent('400 €')
    expect(panel.getByText('Voli, alloggi e noleggi').closest('li')).toHaveTextContent('240 €')
    const map = mapInstances[0]
    await waitFor(() => expect(map.fitBounds).toHaveBeenCalledWith([[-5, 10], [20, 41]], expect.anything()))
    await waitFor(() => {
      const lines = map.sources.routes.setData.mock.calls.at(-1)![0] as GeoJSON.FeatureCollection
      expect(lines.features).toHaveLength(2)
    })
    await userEvent.click(screen.getByRole('button', { name: '← Tutti i viaggi' }))
    expect(screen.queryByText('Città Y → Città W')).not.toBeInTheDocument()
  })

  it('shows "—" instead of 0 € for trips before the bank data starts', async () => {
    vi.mocked(movementsApi.trips).mockResolvedValue([{ ...TRIP, id: '2019-05-01', start_date: '2019-05-01', end_date: '2019-05-04', spend: 0 }])
    render(<Movements />)
    const tripButton = await screen.findByRole('button', { name: /Paese Due/ })
    expect(within(tripButton).getByText('—')).toBeInTheDocument()
  })

  it('falls back to a flat SVG map without WebGL', async () => {
    webgl.ok = false
    render(<Movements />)
    await userEvent.click(await screen.findByRole('button', { name: 'Paese Uno' }))
    expect(mapInstances).toHaveLength(0)
    expect(await screen.findByRole('status')).toHaveTextContent('Paese Uno')
  })
})

describe('Fuel reconciliation table', () => {
  const months = [
    month({ month: '2026-01', km: 900, net_spend: 72, fills: 1, litres: 40, l_per_100km: 4.44, eur_per_100km: 8 }),
    month({ month: '2026-02', km: 600, checks: ['km senza rifornimenti'], check: true }),
    month({ month: '2026-03', km: 1000, km_abroad: 700, net_spend: 300, fills: 3, litres: 166, l_per_100km: 16.6, eur_per_100km: 30,
      checks: ['consumo fuori 4–9 l/100 km'], check: true, reliable: false }),
  ]

  it('labels months to check and less reliable estimates, newest first', () => {
    render(<ReconciliationTable months={months} selectedMonth={null} onMonth={() => {}} onPriceSaved={() => {}} />)
    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[0]).getByText('controlla')).toBeInTheDocument()
    expect(within(rows[0]).getByText('stima meno affidabile')).toBeInTheDocument()
    expect(within(rows[1]).getByText('km senza rifornimenti')).toBeInTheDocument()
    expect(within(rows[2]).getByText('ok')).toBeInTheDocument()
  })

  it('selects a month on click and edits its fuel price', async () => {
    const onMonth = vi.fn()
    const onPriceSaved = vi.fn()
    vi.mocked(movementsApi.setFuelPrice).mockResolvedValue({ month: '2026-01', eur_per_litre: 1.9 })
    render(<ReconciliationTable months={months} selectedMonth={null} onMonth={onMonth} onPriceSaved={onPriceSaved} />)
    await userEvent.click(screen.getAllByRole('row')[3])
    expect(onMonth).toHaveBeenCalledWith('2026-01')

    const priceButtons = screen.getAllByTitle('Modifica il prezzo medio del mese')
    await userEvent.click(priceButtons[2])
    const input = screen.getByLabelText('Prezzo 2026-01')
    await userEvent.clear(input)
    await userEvent.type(input, '1,9{Enter}')
    await waitFor(() => expect(movementsApi.setFuelPrice).toHaveBeenCalledWith('2026-01', 1.9))
    expect(onPriceSaved).toHaveBeenCalled()
    expect(onMonth).toHaveBeenCalledTimes(1)   // editing the price doesn't select the row
  })
})
