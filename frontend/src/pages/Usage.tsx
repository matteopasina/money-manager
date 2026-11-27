import { useState } from 'react'
import { Download, Trash2 } from 'lucide-react'
import { api, type UsageSummary } from '../api/client'
import { useApi } from '../hooks/useApi'
import LoadingSpinner from '../components/LoadingSpinner'
import Alert from '../components/Alert'

const PERIODS = [30, 90, 180]

function BarList({ rows, empty }: { rows: { label: string; value: number; note?: string }[]; empty: string }) {
  if (!rows.length) return <p className="field-hint">{empty}</p>
  const max = Math.max(...rows.map(r => r.value), 1)
  return <ul className="usage-list">
    {rows.map(r => <li key={r.label}>
      <span>{r.label}</span><strong>{r.value}{r.note && <small className="field-hint"> {r.note}</small>}</strong>
      <span className="bar" aria-hidden="true"><span style={{ width: `${(r.value / max) * 100}%` }} /></span>
    </li>)}
  </ul>
}

const minutes = (s: number) => s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`

/** Impostazioni → Utilizzo: an aggregated, local-only view of how the app is used. */
export default function Usage() {
  const [days, setDays] = useState(90)
  const [cleared, setCleared] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { data, loading, error: loadError, reload } = useApi<UsageSummary>(() => api.usage.summary(days), [days])

  async function clearAll() {
    if (!window.confirm('Cancellare tutti i dati di utilizzo? Non si possono recuperare.')) return
    setError(null)
    try {
      const { deleted } = await api.usage.clear()
      setCleared(deleted)
      reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  if (loading && !data) return <LoadingSpinner />
  const s = data
  const visited = s?.pages.filter(p => p.views > 0) ?? []
  const used = s?.actions.filter(a => a.count > 0) ?? []
  const leastUsed = [...used].sort((a, b) => a.count - b.count).slice(0, 5)

  return <div>
    {loadError && <Alert type="error">Impossibile caricare il riepilogo: {loadError}</Alert>}
    {error && <Alert type="error">Impossibile cancellare: {error}</Alert>}
    {cleared !== null && <Alert type="success" onClose={() => setCleared(null)}>{cleared === 1 ? '1 evento cancellato.' : `${cleared} eventi cancellati.`}</Alert>}

    <section className="card settings-card" aria-labelledby="usage-title" style={{ maxWidth: 'none' }}>
      <h2 id="usage-title">Come usi Fuoco</h2>
      <p>Solo conteggi, salvati in questo computer. Nessun importo, descrizione, nome di conto, testo o posizione. Gli eventi più vecchi di 180 giorni vengono cancellati da soli.
        {s && !s.enabled && <> <strong>La raccolta è disattivata</strong> (Preferenze).</>}</p>
      <div className="usage-actions">
        <div className="chart-periods" role="group" aria-label="Periodo">
          {PERIODS.map(p => <button key={p} type="button" className="btn btn-secondary btn-sm" aria-pressed={days === p} onClick={() => setDays(p)}>{p} giorni</button>)}
        </div>
        <a className="btn btn-secondary btn-sm" href={api.usage.markdownUrl(days)} download={`fuoco-utilizzo-${days}g.md`} data-track="usage.export">
          <Download size={16} aria-hidden="true" /> Scarica riepilogo (.md)
        </a>
        <button type="button" className="btn btn-quiet-danger btn-sm" onClick={clearAll} data-track="usage.clear">
          <Trash2 size={16} aria-hidden="true" /> Cancella dati di utilizzo
        </button>
      </div>
      {s && <p className="field-hint">{s.events} eventi · {s.sessions} sessioni{s.first_event ? ` · dal ${new Date(s.first_event).toLocaleDateString('it-IT')}` : ''}</p>}
    </section>

    {s && <div className="usage-grid">
      <section className="card" aria-labelledby="usage-pages">
        <h3 id="usage-pages" className="section-title">Pagine più usate</h3>
        <BarList rows={visited.slice(0, 8).map(p => ({ label: p.label, value: p.views, note: p.avg_seconds !== null ? `· ${minutes(p.avg_seconds)} in media` : undefined }))} empty="Ancora nessuna visita registrata." />
      </section>
      <section className="card" aria-labelledby="usage-never">
        <h3 id="usage-never" className="section-title">Mai visitate</h3>
        {s.never_visited.length ? <div className="usage-never">{s.never_visited.map(p => <span key={p}>{p}</span>)}</div> : <p className="field-hint">Hai visitato tutte le pagine.</p>}
      </section>
      <section className="card" aria-labelledby="usage-actions">
        <h3 id="usage-actions" className="section-title">Azioni più usate</h3>
        <BarList rows={used.slice(0, 8).map(a => ({ label: a.label, value: a.count }))} empty="Ancora nessuna azione registrata." />
      </section>
      <section className="card" aria-labelledby="usage-least">
        <h3 id="usage-least" className="section-title">Meno usate</h3>
        <BarList rows={leastUsed.map(a => ({ label: a.label, value: a.count }))} empty="—" />
        {s.never_used_actions.length > 0 && <details style={{ marginTop: 12 }}>
          <summary>{s.never_used_actions.length} azioni mai usate</summary>
          <div className="usage-never" style={{ marginTop: 8 }}>{s.never_used_actions.map(a => <span key={a}>{a}</span>)}</div>
        </details>}
      </section>
      <section className="card" aria-labelledby="usage-paths">
        <h3 id="usage-paths" className="section-title">Percorsi frequenti</h3>
        {s.paths.length ? <ol className="usage-list">{s.paths.map(p => <li key={p.steps.join('>')}><span className="usage-path">{p.steps.map((step, i) => <span key={i}>{i > 0 && ' → '}<b>{step}</b></span>)}</span><strong>{p.count}</strong></li>)}</ol>
          : <p className="field-hint">Servono almeno tre pagine di fila nella stessa sessione.</p>}
      </section>
      <section className="card" aria-labelledby="usage-forms">
        <h3 id="usage-forms" className="section-title">Moduli</h3>
        {s.forms.length ? <ul className="usage-list">{s.forms.map(f => <li key={f.form}><span>{f.label}</span><strong>{f.submitted}/{f.started} inviati{f.abandoned ? ` · ${f.abandoned} lasciati` : ''}</strong></li>)}</ul>
          : <p className="field-hint">Nessun modulo iniziato.</p>}
      </section>
      <section className="card" aria-labelledby="usage-errors">
        <h3 id="usage-errors" className="section-title">Errori · {s.error_total}</h3>
        {s.errors.length ? <ul className="usage-list">{s.errors.map(e => <li key={`${e.source}-${e.kind}-${e.status}`}><span>{e.source} · {e.kind}{e.status ? ` ${e.status}` : ''}</span><strong>{e.count}</strong></li>)}</ul>
          : <p className="field-hint">Nessun errore registrato.</p>}
      </section>
      <section className="card" aria-labelledby="usage-env">
        <h3 id="usage-env" className="section-title">Schermi e temi</h3>
        <BarList rows={s.viewports.map(v => ({ label: v.bucket, value: v.count }))} empty="—" />
        <div style={{ height: 12 }} />
        <BarList rows={s.themes.map(t => ({ label: t.theme, value: t.count }))} empty="—" />
      </section>
    </div>}
  </div>
}
