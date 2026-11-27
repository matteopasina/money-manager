import { Plane } from 'lucide-react'
import { useState } from 'react'
import type { MovementTrip, MovementTripDetail } from '../../api/client'
import Alert from '../../components/Alert'
import LoadingSpinner from '../../components/LoadingSpinner'
import { CAR, CAR_TOOLTIP, formatDate, formatEur, formatKm, modeColor, modeLabel } from './format'

function range(a: string, b: string) {
  return a === b ? formatDate(a) : `${formatDate(a)} – ${formatDate(b)}`
}

/** Spending before the first bank transaction is unknown, not zero. */
function spendLabel(t: MovementTrip, txFirst: string | null) {
  if (txFirst && t.end_date < txFirst) return '—'
  return formatEur(t.spend)
}

export function TripList({ trips, txFirst, selected, onSelect }: {
  trips: MovementTrip[]; txFirst: string | null; selected: string | null; onSelect: (t: MovementTrip) => void
}) {
  const [all, setAll] = useState(false)
  if (!trips.length) return <p className="spost-muted">Nessun viaggio in questo periodo.</p>
  const shown = all ? trips : trips.slice(0, 8)
  return (
    <>
      <ul className="spost-trips">
        {shown.map(t => (
          <li key={t.id}>
            <button type="button" className={`spost-trip${selected === t.id ? ' active' : ''}`} onClick={() => onSelect(t)}>
              <span className="spost-trip-name">{t.abroad && <><Plane size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} /><span className="sr-only">All’estero: </span></>}{t.name}</span>
              <span className="spost-trip-when">{range(t.start_date, t.end_date)} · {t.days} {t.days === 1 ? 'giorno' : 'giorni'}</span>
              <span className="spost-trip-nums"><strong>{spendLabel(t, txFirst)}</strong><span>{formatKm(t.km)}</span></span>
              {t.spend_travel > 0 && <span className="spost-trip-when">di cui {formatEur(t.spend_travel)} voli e alloggi</span>}
            </button>
          </li>
        ))}
      </ul>
      {trips.length > 8 && <button type="button" className="link-button" onClick={() => setAll(a => !a)}>{all ? 'Mostra meno' : `Mostra tutti (${trips.length})`}</button>}
    </>
  )
}

export function TripPanel({ trip, loading, error, txFirst, onClose }: {
  trip: MovementTripDetail | null; loading: boolean; error: string | null; txFirst: string | null; onClose: () => void
}) {
  if (error) return <div className="spost-trip-panel card"><Alert type="error">{error}</Alert></div>
  if (loading || !trip) return <div className="spost-trip-panel card"><LoadingSpinner /></div>
  const noTx = !!txFirst && trip.end_date < txFirst
  const modes = Object.entries(trip.km_by_mode)
  const maxKm = Math.max(1, ...modes.map(([, v]) => v))
  const spendByDay = new Map(trip.transactions_by_day.map(d => [d.date, d.total]))
  const days = [...new Set(trip.movements.map(m => m.date))]
  return (
    <div className="spost-trip-panel card">
      <div className="spost-trip-head">
        <div>
          <span className="spost-card-kicker">{trip.countries.join(' · ') || 'Viaggio'}</span>
          <h2>{trip.name}</h2>
          <p className="spost-muted">{range(trip.start_date, trip.end_date)} · {trip.days} giorni</p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>← Tutti i viaggi</button>
      </div>

      <div className="spost-trip-totals">
        <div><span>Spesa del viaggio</span><strong>{noTx ? '—' : formatEur(trip.spend)}</strong></div>
        <div><span>Percorsi</span><strong>{formatKm(trip.km)}</strong></div>
      </div>
      {noTx ? <p className="spost-muted">Nessun dato bancario per queste date.</p> : <>
        <ul className="spost-trip-cats spost-trip-split">
          <li><span>Sul posto (cibo, spesa, trasporti, svago)</span><strong>{formatEur(trip.spend_on_spot)}</strong></li>
          <li><span>Voli, alloggi e noleggi</span><strong>{formatEur(trip.spend_travel)}</strong></li>
        </ul>
        {trip.travel_costs.length > 0 && (
          <ul className="spost-travel-costs">
            {trip.travel_costs.map(c => (
              <li key={c.date + c.description + c.amount}>
                <span className="spost-travel-kind">{c.kind}</span>
                <span className="spost-travel-desc" title={c.description}>{c.description}<small>{formatDate(c.date)} · {c.reason}</small></span>
                <span>{formatEur(c.amount)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="spost-muted">
          Spese datate al giorno dell’acquisto. Voli, alloggi e noleggi sono le spese “Travel” abbinate a questo viaggio
          (pagate durante, che citano la destinazione, o comprate poco prima della partenza); gli acquisti generici sono esclusi.
        </p>
      </>}

      {!noTx && Object.keys(trip.spend_by_category).length > 0 && <h3>Sul posto, per categoria</h3>}
      {!noTx && Object.keys(trip.spend_by_category).length > 0 && (
        <ul className="spost-trip-cats">
          {Object.entries(trip.spend_by_category).map(([c, v]) => <li key={c}><span>{c}</span><span>{formatEur(v)}</span></li>)}
        </ul>
      )}

      {modes.length > 0 && (
        <ul className="spost-modes">
          {modes.map(([m, v]) => (
            <li key={m} title={m === CAR ? CAR_TOOLTIP : undefined}>
              <span>{modeLabel(m)}</span>
              <span className="spost-mode-bar"><span style={{ width: `${(v / maxKm) * 100}%`, background: modeColor(m) }} /></span>
              <span>{formatKm(v)}</span>
            </li>
          ))}
        </ul>
      )}

      <h3>Giorno per giorno</h3>
      <ol className="spost-trip-days">
        {days.map(day => (
          <li key={day}>
            <div className="spost-trip-day-head">
              <span>{formatDate(day)}</span>
              {!noTx && spendByDay.has(day) && <span>{formatEur(spendByDay.get(day) ?? 0)}</span>}
            </div>
            <ul>
              {trip.movements.filter(m => m.date === day).map(m => (
                <li key={m.start_time + m.mode}>
                  <span className="spost-dot" style={{ background: modeColor(m.mode) }} />
                  <span>{m.from && m.to && m.from !== m.to ? `${m.from} → ${m.to}` : m.to || m.from || 'In zona'}</span>
                  <span className="spost-muted">{modeLabel(m.mode)} · {formatKm(m.km)}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    </div>
  )
}
