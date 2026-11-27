import { lazy, Suspense, useMemo, useState } from 'react'
import { movementsApi } from '../../api/client'
import type { MovementFilters, MovementHighlights, MovementLevel, MovementMapView, MovementRoutes, MovementTrip, MovementTripDetail } from '../../api/client'
import Alert from '../../components/Alert'
import LoadingSpinner from '../../components/LoadingSpinner'
import { useApi } from '../../hooks/useApi'
import { useTheme } from '../../useTheme'
import FlatMap from './FlatMap'
import FuelTab from './FuelTab'
import ImportTab from './ImportTab'
import TripFlagsTab from './TripFlagsTab'
import HomesTab from './HomesTab'
import { TripList, TripPanel } from './Trips'
import type { Background, FlyTarget, LayerToggles, ViewState } from './GlobeMap'
import { CAR, CAR_TOOLTIP, formatDate, formatDuration, formatEur, formatKm, formatMonth, modeColor, modeLabel, starfield, webglAvailable } from './format'
import { flyZoomFor } from './mapData'
import '../../styles/movements.css'

const GlobeMap = lazy(() => import('./GlobeMap'))
const STARS = starfield()

// The page is deliberately simple: a period, a few headline numbers, the globe
// and highlights. Fuel, trip flags and import live in a collapsed section.
const LAYERS: LayerToggles = { places: true, trips: true, routes: false, spending: false }
const TRIP_LAYERS: LayerToggles = { places: true, trips: false, routes: true, spending: false }
type Tool = 'homes' | 'fuel' | 'flags' | 'import'
type Picked = { kind: 'group'; key: string } | { kind: 'arc'; key: string }

function levelForZoom(zoom: number): MovementLevel {
  return zoom < 3.5 ? 'country' : zoom < 6 ? 'region' : zoom < 9.5 ? 'city' : 'place'
}

function shiftYears(iso: string, years: number) {
  const d = new Date(iso)
  d.setFullYear(d.getFullYear() + years)
  return d.toISOString().slice(0, 10)
}

function readBackground(): Background {
  try { return localStorage.getItem('movements-background') === 'none' ? 'none' : 'osm' } catch { return 'osm' }
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="spost-stat"><span>{label}</span><strong>{value}</strong>{note && <small>{note}</small>}</div>
}

interface Card { title: string; lines: string[] }

/** Card content is captured at click time: after the fly-to the map switches
 *  to a deeper level and the clicked group is no longer in the data. */
function describe(picked: Picked, data: MovementMapView | null): Card | null {
  if (!data) return null
  if (picked.kind === 'arc') {
    const a = data.arcs.find(x => x.key === picked.key)
    if (!a) return null
    const mode = Object.entries(a.modes).sort((x, y) => y[1] - x[1])[0]?.[0]
    return { title: `${a.from_name || '?'} ↔ ${a.to_name || '?'}`, lines: [
      `${a.trips} ${a.trips === 1 ? 'viaggio' : 'viaggi'} · ${formatKm(a.km)}`, mode ? `Di solito: ${modeLabel(mode)}` : '',
      a.first === a.last ? formatDate(a.first) : `${formatDate(a.first)} – ${formatDate(a.last)}`].filter(Boolean) }
  }
  const b = data.bubbles.find(x => x.key === picked.key)
  if (b) {
    const mode = Object.entries(b.km_by_mode)[0]
    return { title: b.name || 'Zona', lines: [
      `${formatDuration(b.seconds)} · ${b.visits} visite`, mode ? `${formatKm(mode[1])} in ${modeLabel(mode[0]).toLowerCase()}` : '',
      b.spend > 0 ? `${formatEur(b.spend)} spesi (stima per giorno)` : ''].filter(Boolean) }
  }
  const p = data.places?.find(x => x.key === picked.key)
  if (p) return { title: p.label || p.city || 'Luogo', lines: [`${formatDuration(p.seconds)} · ${p.visits} visite`, `${formatDate(p.first)} – ${formatDate(p.last)}`] }
  return null
}

function PickedCard({ card, onClose }: { card: Card; onClose: () => void }) {
  return (
    <div className="spost-picked" role="status">
      <button type="button" aria-label="Chiudi" onClick={onClose}>✕</button>
      <strong>{card.title}</strong>
      {card.lines.map(l => <span key={l}>{l}</span>)}
    </div>
  )
}

function Highlights({ h }: { h: MovementHighlights }) {
  const maxShare = Math.max(...h.modes.map(m => m.share), 0.01)
  return (
    <div className="spost-highlights">
      {h.longest_trip && (
        <article className="spost-card">
          <span className="spost-card-kicker">Il viaggio più lungo</span>
          <strong>{h.longest_trip.from ?? h.longest_trip.from_country ?? '?'} → {h.longest_trip.to ?? h.longest_trip.to_country ?? '?'}</strong>
          <span>{formatKm(h.longest_trip.km)} in {modeLabel(h.longest_trip.mode).toLowerCase()} · {formatDate(h.longest_trip.date)}</span>
        </article>
      )}
      {h.farthest && (
        <article className="spost-card">
          <span className="spost-card-kicker">Il punto più lontano da casa</span>
          <strong>{h.farthest.city ?? h.farthest.country ?? 'In mezzo al nulla'}</strong>
          <span>{formatKm(h.farthest.km)}{h.farthest.country && h.farthest.city ? ` · ${h.farthest.country}` : ''}</span>
        </article>
      )}
      {h.favourite_city && (
        <article className="spost-card">
          <span className="spost-card-kicker">La città dove torni di più</span>
          <strong>{h.favourite_city.city}</strong>
          <span>{h.favourite_city.days >= 1 ? `${Math.round(h.favourite_city.days)} giorni` : 'qualche ora'} · {h.favourite_city.country}</span>
        </article>
      )}
      {h.modes.length > 0 && (
        <article className="spost-card spost-card-wide">
          <span className="spost-card-kicker">Come ti muovi</span>
          <ul className="spost-modes">
            {h.modes.map(m => (
              <li key={m.mode} title={m.mode === CAR ? CAR_TOOLTIP : undefined}>
                <span>{modeLabel(m.mode)}</span>
                <span className="spost-mode-bar"><span style={{ width: `${(m.share / maxShare) * 100}%`, background: modeColor(m.mode) }} /></span>
                <span>{formatKm(m.km)}</span>
              </li>
            ))}
          </ul>
        </article>
      )}
      {h.top_countries.length > 0 && (
        <article className="spost-card spost-card-wide">
          <span className="spost-card-kicker">Dove sei stato</span>
          <div className="spost-countries">
            {h.top_countries.map(c => (
              <span key={c.code} className={h.new_countries.some(n => n.code === c.code) ? 'new' : ''}>
                {c.country} <em>{c.days} gg</em>
              </span>
            ))}
          </div>
          {h.new_countries.length > 0 && <span className="spost-muted">Prima volta: {h.new_countries.map(n => n.country).join(', ')}</span>}
        </article>
      )}
      {h.spend_travel > 0 && (
        <article className="spost-card">
          <span className="spost-card-kicker">Speso in viaggio</span>
          <strong>{formatEur(h.spend_travel)}</strong>
          <span>{h.spend_travel_top.map(t => `${t.name} ${formatEur(t.amount)}`).join(' · ')}</span>
        </article>
      )}
      {h.busiest_month && (
        <article className="spost-card">
          <span className="spost-card-kicker">Il mese più in movimento</span>
          <strong>{formatMonth(h.busiest_month.month)}</strong>
          <span>{formatKm(h.busiest_month.km)}</span>
        </article>
      )}
    </div>
  )
}

/** A trip shown on the globe: its cities as bubbles, its legs as lines. */
function tripView(t: MovementTripDetail): { data: MovementMapView; routes: MovementRoutes } {
  return {
    data: {
      level: 'city', geo_available: true, arcs: [],
      bubbles: t.places.map(p => ({ key: p.key, name: p.name, country: p.country, lat: p.lat, lon: p.lon, visits: p.visits, seconds: p.seconds,
        km: 0, km_by_mode: {}, spend: 0, spend_by_category: {}, first: t.start_date, last: t.end_date })),
      totals: { visits: 0, seconds: 0, km: t.km, km_by_mode: t.km_by_mode, spend: t.spend, spend_by_category: t.spend_by_category },
    },
    routes: { limited: false, max_days: 31, lines: t.movements.map(m => ({ mode: m.mode, date: m.date, km: m.km, coords: m.coords })) },
  }
}

export default function Movements() {
  const { isDark } = useTheme()
  const [refreshKey, setRefreshKey] = useState(0)
  const status = useApi(() => movementsApi.status(), [refreshKey])
  const s = status.data
  const last = s?.last ?? new Date().toISOString().slice(0, 10)
  const year = Number(last.slice(0, 4))
  // Every year with data, newest first, between "last 12 months" and "always".
  const firstYear = Number((s?.first ?? last).slice(0, 4))
  const years = Array.from({ length: Math.max(0, year - firstYear + 1) }, (_, i) => year - i)
  const periods = [
    { id: '12m', label: 'Ultimi 12 mesi', from: shiftYears(last, -1), to: last },
    ...years.map(y => ({ id: String(y), label: String(y), from: `${y}-01-01`, to: `${y}-12-31` })),
    { id: 'all', label: 'Sempre', from: '', to: '' },
  ]
  const [periodId, setPeriodId] = useState('12m')
  const period = periods.find(p => p.id === periodId) ?? periods[0]
  const filters: MovementFilters = { from: period.from, to: period.to }

  const [view, setView] = useState<ViewState>({ zoom: 1.4, bbox: '' })
  const [background, setBackground] = useState<Background>(readBackground)
  const [fallback, setFallback] = useState(() => !webglAvailable())
  const [picked, setPickedState] = useState<Picked | null>(null)
  const [card, setCard] = useState<Card | null>(null)
  const [fly, setFly] = useState<FlyTarget | null>(null)
  const [tool, setTool] = useState<Tool>('homes')
  const [trip, setTrip] = useState<MovementTrip | null>(null)
  const [toolsOpen, setToolsOpen] = useState(false)

  const hasData = !!s && (s.visits > 0 || s.segments > 0)
  const level = levelForZoom(view.zoom)
  const areaKey = level === 'country' ? 'world' : view.bbox
  const mapData = useApi(
    () => hasData ? movementsApi.map(filters, { zoom: view.zoom, bbox: level === 'country' ? undefined : view.bbox, layers: ['places'] }) : Promise.resolve(null),
    [hasData, level, areaKey, period.from, period.to, refreshKey], 250)
  const highlights = useApi(() => hasData ? movementsApi.highlights(filters) : Promise.resolve(null), [hasData, period.from, period.to, refreshKey])
  const trips = useApi(() => hasData ? movementsApi.trips(filters) : Promise.resolve([] as MovementTrip[]), [hasData, period.from, period.to, refreshKey])
  const tripDetail = useApi(() => trip ? movementsApi.trip(trip.start_date, trip.end_date) : Promise.resolve(null), [trip?.id, refreshKey])
  const shownTrip = tripDetail.data && trip && tripDetail.data.id === trip.id ? tripDetail.data : null
  // Memoised: new objects every render would re-sync the map and re-run fitBounds.
  const tripMap = useMemo(() => shownTrip ? tripView(shownTrip) : null, [shownTrip])
  const fit = useMemo(() => shownTrip?.bbox ? { bbox: shownTrip.bbox, seq: Date.parse(shownTrip.start_date) } : null, [shownTrip])
  const countries = useApi(() => background === 'none' || fallback ? movementsApi.countries() : Promise.resolve(null), [background === 'none' || fallback])

  function setPicked(p: Picked | null) {
    setPickedState(p)
    setCard(p ? describe(p, mapData.data) : null)
  }
  function pickGroup(key: string, lon: number, lat: number) {
    setPicked({ kind: 'group', key })
    setFly({ lon, lat, zoom: Math.max(view.zoom, flyZoomFor(key)), seq: Date.now() })
  }
  function toggleBackground(none: boolean) {
    const v: Background = none ? 'none' : 'osm'
    setBackground(v)
    try { localStorage.setItem('movements-background', v) } catch { /* private mode */ }
  }
  function openTrip(t: MovementTrip) {
    setPicked(null)
    setTrip(t)
  }
  function closeTrip() {
    setTrip(null)
    setFly({ lon: 10, lat: 35, zoom: 1.4, seq: Date.now() })
  }
  const reload = () => setRefreshKey(k => k + 1)

  if (status.loading && !s) return <LoadingSpinner />
  if (status.error) return <Alert type="error">Impossibile caricare gli spostamenti: {status.error}</Alert>

  const h = highlights.data
  return (
    <div className="movements-page spost">
      <header className="spost-header">
        <div>
          <h1>Spostamenti</h1>
          {h?.home.city && <p>Casa: {h.home.city}. Clicca un paese sul globo o un viaggio qui sotto.</p>}
        </div>
        {hasData && (
          <div className="tab-tray spost-periods" role="group" aria-label="Periodo">
            {periods.map(p => (
              <button key={p.id} type="button" data-track="movements.period" className={`tab-btn${p.id === periodId ? ' active' : ''}`} aria-pressed={p.id === periodId}
                onClick={() => { setPeriodId(p.id); setPicked(null); setTrip(null) }}>{p.label}</button>
            ))}
          </div>
        )}
      </header>

      {!hasData && (
        <div className="card movements-empty">
          <Alert type="info">Non ci sono ancora spostamenti. Importa l’export della Timeline di Google per vedere il globo.</Alert>
          <ImportTab onImported={reload} />
        </div>
      )}

      {hasData && <>
        {highlights.error && <Alert type="error">{highlights.error}</Alert>}
        <section className="spost-stats" aria-label="In sintesi">
          {h ? <>
            <Stat label="Paesi" value={String(h.countries)} note={h.new_countries.length ? `${h.new_countries.length} nuovi` : undefined} />
            <Stat label="Città" value={String(h.cities)} />
            <Stat label="Chilometri" value={formatKm(h.km)} note={h.earth_laps >= 0.1 ? `${h.earth_laps.toLocaleString('it-IT')} giri della Terra` : undefined} />
            <Stat label="Giorni fuori casa" value={String(h.days_away)} note={h.days_abroad ? `${h.days_abroad} all’estero` : undefined} />
          </> : <LoadingSpinner />}
        </section>

        <div className={`spost-main${trip ? ' with-trip' : ''}`}>
        <section className="spost-globe card" aria-label="Globo">
          {mapData.error && <Alert type="error">Errore nel caricare la mappa: {mapData.error}</Alert>}
          <div className="movements-canvas-wrap" style={{ backgroundImage: `${STARS}, radial-gradient(ellipse at 50% 55%, #0b1630 0%, #050a18 55%, #010207 100%)` }}>
            {fallback ? (
              <FlatMap data={mapData.data} countries={countries.data} sizeMetric="seconds" selectedKey={picked?.kind === 'group' ? picked.key : null}
                onSelectGroup={(key) => setPicked({ kind: 'group', key })} onSelectArc={key => setPicked({ kind: 'arc', key })} />
            ) : (
              <Suspense fallback={<LoadingSpinner />}>
                <GlobeMap data={tripMap ? tripMap.data : mapData.data} routes={tripMap?.routes ?? null} countries={countries.data}
                  layers={tripMap ? TRIP_LAYERS : LAYERS} sizeMetric="seconds" fit={fit}
                  category={null} projection="globe" background={background} isDark={isDark} tool="pan"
                  fly={fly} highlight={null} area={null} selectedKey={picked?.kind === 'group' ? picked.key : null}
                  onView={setView} onSelectGroup={(key, lon, lat) => { if (!tripMap) pickGroup(key, lon, lat) }} onSelectArc={key => setPicked({ kind: 'arc', key })} onArea={() => {}}
                  onFailure={() => setFallback(true)} />
              </Suspense>
            )}
            {card && <PickedCard card={card} onClose={() => setPicked(null)} />}
          </div>
        </section>
        {trip && <TripPanel trip={shownTrip} loading={tripDetail.loading} error={tripDetail.error} txFirst={s?.transactions_first ?? null} onClose={closeTrip} />}
        </div>

        <section className="spost-section" aria-label="I tuoi viaggi">
          <h2>I tuoi viaggi {trips.data && trips.data.length > 0 && <span className="spost-muted">{trips.data.length}</span>}</h2>
          {trips.error ? <Alert type="error">{trips.error}</Alert> : trips.data
            ? <TripList trips={trips.data} txFirst={s?.transactions_first ?? null} selected={trip?.id ?? null} onSelect={openTrip} />
            : <LoadingSpinner />}
        </section>

        {h && <Highlights h={h} />}

        <details className="card spost-advanced" onToggle={e => setToolsOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary>Case, carburante, viaggi esclusi e import</summary>
          <div className="tab-tray" role="tablist">
            {([['homes', 'Case'], ['fuel', 'Carburante'], ['flags', 'Viaggi esclusi'], ['import', 'Importa']] as const).map(([k, label]) => (
              <button key={k} role="tab" type="button" aria-selected={tool === k} className={`tab-btn${tool === k ? ' active' : ''}`} onClick={() => setTool(k)}>{label}</button>
            ))}
          </div>
          {toolsOpen && tool === 'homes' && <HomesTab onChanged={reload} />}
          {toolsOpen && tool === 'fuel' && <FuelTab refreshKey={refreshKey} />}
          {toolsOpen && tool === 'flags' && <TripFlagsTab onChanged={reload} />}
          {toolsOpen && tool === 'import' && <ImportTab onImported={reload} />}
          <label className="movements-check spost-bg-toggle" title="Fondo neutro con i soli confini dal file locale: nessuna richiesta a server esterni">
            <input type="checkbox" checked={background === 'none'} onChange={e => toggleBackground(e.target.checked)} /> Mappa senza sfondo (nessuna richiesta esterna)
          </label>
        </details>
      </>}
    </div>
  )
}
