import { useState } from 'react'
import { movementsApi, type FuelMonth } from '../../api/client'
import Alert from '../../components/Alert'
import LoadingSpinner from '../../components/LoadingSpinner'
import MoneyChart from '../../components/MoneyChart'
import { useApi } from '../../hooks/useApi'
import { CAR_TOOLTIP, formatEur, formatKm, formatMonth } from './format'

interface Props {
  onMonth?: (month: string) => void
  selectedMonth?: string | null
  refreshKey: number
}

function n(v: number | null, digits = 1) {
  return v === null ? '—' : new Intl.NumberFormat('it-IT', { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v)
}

export function ReconciliationTable({ months, selectedMonth, onMonth, onPriceSaved }: {
  months: FuelMonth[]; selectedMonth?: string | null; onMonth?: (m: string) => void; onPriceSaved: () => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [price, setPrice] = useState('')
  const [error, setError] = useState<string | null>(null)
  async function savePrice(month: string) {
    const value = Number(price.replace(',', '.'))
    if (!(value > 0)) { setError('Il prezzo deve essere maggiore di 0 €/l'); return }
    try {
      await movementsApi.setFuelPrice(month, value)
      setEditing(null)
      setError(null)
      onPriceSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <>
      {error && <Alert type="error" onClose={() => setError(null)}>{error}</Alert>}
      <div className="movements-table-wrap">
        <table className="movements-table fuel-table">
          <thead><tr>
            <th>Mese</th><th title={CAR_TOOLTIP}>Km auto ⓘ</th><th>Rif.</th><th>Spesa netta</th><th>€/l</th><th>Litri stimati</th><th>l/100 km</th><th>€/100 km</th><th>Stato</th>
          </tr></thead>
          <tbody>
            {[...months].reverse().map(m => (
              <tr key={m.month} className={`${m.check ? 'fuel-row-check' : ''}${selectedMonth === m.month ? ' selected' : ''}`}
                {...(onMonth ? {
                  onClick: () => onMonth(m.month), tabIndex: 0, 'aria-label': `Mostra i tratti in auto di ${formatMonth(m.month)}`,
                  onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter') onMonth(m.month) },
                } : {})}>
                <td>{formatMonth(m.month)}</td>
                <td>{n(m.km, 0)}{m.km_excluded > 0 && <span className="movements-muted" title="Km esclusi dagli intervalli segnati"> (−{n(m.km_excluded, 0)})</span>}</td>
                <td>{m.fills}</td>
                <td>{formatEur(m.net_spend, 2)}</td>
                <td onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                  {editing === m.month ? (
                    <span className="fuel-price-edit">
                      <input aria-label={`Prezzo ${m.month}`} value={price} onChange={e => setPrice(e.target.value)} inputMode="decimal" size={5}
                        onKeyDown={e => { if (e.key === 'Enter') savePrice(m.month); if (e.key === 'Escape') setEditing(null) }} autoFocus />
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => savePrice(m.month)}>OK</button>
                    </span>
                  ) : (
                    <button type="button" className="link-button" title="Modifica il prezzo medio del mese"
                      onClick={() => { setEditing(m.month); setPrice(m.eur_per_litre ? String(m.eur_per_litre) : '') }}>
                      {m.eur_per_litre ? n(m.eur_per_litre, 3) : 'imposta'}
                    </button>
                  )}
                </td>
                <td>{n(m.litres)}</td>
                <td>{n(m.l_per_100km, 2)}</td>
                <td>{m.eur_per_100km === null ? '—' : formatEur(m.eur_per_100km, 2)}</td>
                <td>
                  {m.check && <span className="badge fuel-badge-check" title={m.checks.join('; ')}>controlla</span>}
                  {!m.reliable && <span className="badge fuel-badge-abroad" title="Molti km all’estero: il prezzo nazionale italiano è poco rappresentativo">stima meno affidabile</span>}
                  {!m.check && m.reliable && <span className="movements-muted">ok</span>}
                  {m.check && <div className="fuel-checks">{m.checks.join(' · ')}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

export default function FuelTab({ onMonth, selectedMonth = null, refreshKey }: Props) {
  const [excludeFlags, setExcludeFlags] = useState(true)
  const [year, setYear] = useState<string>('')
  const { data, loading, error, reload } = useApi(() => movementsApi.fuel(excludeFlags), [excludeFlags, refreshKey])
  const years = data?.years ?? []
  const activeYear = year || years[0]?.year || ''
  const summary = years.find(y => y.year === activeYear)
  const months = (data?.months ?? []).filter(m => m.month.startsWith(activeYear))

  if (loading && !data) return <LoadingSpinner />
  if (error) return <Alert type="error">{error}</Alert>
  if (!data || !data.months.length) return <Alert type="info">Nessun dato: importa la Timeline e assicurati di avere spese “Transport” per carburante.</Alert>

  const chartDates = months.map(m => `${m.month}-15`)
  return (
    <div className="fuel-tab">
      <div className="fuel-controls">
        <label>Anno{' '}
          <select value={activeYear} onChange={e => setYear(e.target.value)}>
            {years.map(y => <option key={y.year} value={y.year}>{y.year}</option>)}
          </select>
        </label>
        <label className="movements-check">
          <input type="checkbox" checked={excludeFlags} onChange={e => setExcludeFlags(e.target.checked)} /> Escludi i viaggi segnati (noleggi, taxi)
        </label>
      </div>
      {summary && (
        <dl className="movements-stats fuel-summary">
          <div><dt title={CAR_TOOLTIP}>Km in auto ⓘ</dt><dd>{formatKm(summary.km)}</dd></div>
          <div><dt>Spesa carburante</dt><dd>{formatEur(summary.net_spend)}</dd></div>
          <div><dt>Litri stimati</dt><dd>{n(summary.litres, 0)}</dd></div>
          <div><dt>l/100 km</dt><dd>{n(summary.l_per_100km, 2)}</dd></div>
          <div><dt>€ per 100 km</dt><dd>{summary.eur_per_100km === null ? '—' : formatEur(summary.eur_per_100km, 2)}</dd></div>
          <div><dt>Mesi da controllare</dt><dd>{summary.months_to_check}</dd></div>
        </dl>
      )}
      {months.length > 0 && (
        <MoneyChart style={{ height: 240 }} layout={{
          barmode: 'group', margin: { t: 16, b: 50, l: 52, r: 52 },
          xaxis: { type: 'date', tickformat: '%b' },
          yaxis: { title: { text: 'km' }, tickformat: ',.0f' },
          yaxis2: { title: { text: '€' }, overlaying: 'y', side: 'right', showgrid: false, tickformat: ',.0f' },
        }} data={[
          { type: 'bar', name: 'Km in auto', x: chartDates, y: months.map(m => m.km), marker: { color: 'rgba(194,86,42,0.55)' }, hovertemplate: '%{y:,.0f} km<extra></extra>' },
          { type: 'scatter', mode: 'lines+markers', name: 'Spesa carburante (€)', x: chartDates, y: months.map(m => m.net_spend), yaxis: 'y2', line: { color: '#3F7A55' }, hovertemplate: '%{y:,.0f} €<extra></extra>' },
        ] as Plotly.Data[]} />
      )}
      <p className="movements-note">
        Litri stimati = spesa ÷ prezzo medio nazionale della benzina del mese (fonte: rivaluta.it, modificabile). “Controlla” se il consumo è fuori
        da 4–9 l/100 km o se un mese ha km ma nessun rifornimento.
      </p>
      <ReconciliationTable months={months} selectedMonth={selectedMonth} onMonth={onMonth} onPriceSaved={reload} />
    </div>
  )
}
