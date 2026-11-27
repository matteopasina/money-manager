import { useState } from 'react'
import { movementsApi, type TripFlag, type TripFlagPreview, type TripFlagSuggestion } from '../../api/client'
import Alert from '../../components/Alert'
import LoadingSpinner from '../../components/LoadingSpinner'
import { useApi } from '../../hooks/useApi'
import { formatDate, formatEur, formatKm, formatMonth } from './format'

const EMPTY = { start_date: '', end_date: '', note: '' }

export default function TripFlagsTab({ onChanged }: { onChanged: () => void }) {
  const { data, loading, error, reload } = useApi(
    () => Promise.all([movementsApi.tripFlags(), movementsApi.tripFlagSuggestions().catch(() => [] as TripFlagSuggestion[])]), [])
  const [form, setForm] = useState(EMPTY)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [preview, setPreview] = useState<TripFlagPreview | null>(null)
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const flags: TripFlag[] = data?.[0] ?? []
  const suggestions: TripFlagSuggestion[] = data?.[1] ?? []

  function edit(f: TripFlag) {
    setEditingId(f.id)
    setForm({ start_date: f.start_date, end_date: f.end_date, note: f.note })
    setPreview(null)
  }
  function applySuggestion(s: TripFlagSuggestion) {
    setEditingId(null)
    setForm({ start_date: s.start_date, end_date: s.end_date, note: s.note })
    setPreview(null)
  }
  async function runPreview() {
    try {
      setPreview(await movementsApi.previewTripFlag(form))
    } catch (e) {
      setMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    }
  }
  async function save(e: React.FormEvent) {
    e.preventDefault()
    try {
      if (editingId) await movementsApi.updateTripFlag(editingId, form)
      else await movementsApi.createTripFlag(form)
      setMsg({ type: 'success', text: editingId ? 'Intervallo aggiornato.' : 'Intervallo aggiunto.' })
      setForm(EMPTY)
      setEditingId(null)
      setPreview(null)
      reload()
      onChanged()
    } catch (err) {
      setMsg({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }
  async function remove(f: TripFlag) {
    if (!window.confirm(`Eliminare l’intervallo ${formatDate(f.start_date)} – ${formatDate(f.end_date)}?`)) return
    await movementsApi.deleteTripFlag(f.id)
    reload()
    onChanged()
  }

  if (loading && !data) return <LoadingSpinner />
  if (error) return <Alert type="error">{error}</Alert>

  return (
    <div className="flags-tab">
      <p className="movements-note">
        Segna i periodi in cui i km “in auto” non sono della tua auto (noleggio, Uber, passaggi): verranno esclusi, insieme ai rifornimenti di quei giorni,
        dalla riconciliazione del carburante.
      </p>
      {msg && <Alert type={msg.type} onClose={() => setMsg(null)}>{msg.text}</Alert>}
      <form className="flags-form" onSubmit={save} aria-label={editingId ? 'Modifica intervallo' : 'Nuovo intervallo'}>
        <label>Dal<input type="date" required value={form.start_date} onChange={e => { setForm({ ...form, start_date: e.target.value }); setPreview(null) }} /></label>
        <label>Al<input type="date" required value={form.end_date} onChange={e => { setForm({ ...form, end_date: e.target.value }); setPreview(null) }} /></label>
        <label className="flags-note">Nota<input value={form.note} maxLength={200} placeholder="Auto a noleggio…" onChange={e => setForm({ ...form, note: e.target.value })} /></label>
        <div className="flags-actions">
          <button type="button" className="btn btn-secondary btn-sm" disabled={!form.start_date || !form.end_date} onClick={runPreview}>Anteprima</button>
          <button type="submit" className="btn btn-primary btn-sm">{editingId ? 'Salva modifiche' : 'Aggiungi'}</button>
          {(editingId || form.start_date) && <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setForm(EMPTY); setEditingId(null); setPreview(null) }}>Annulla</button>}
        </div>
      </form>
      {preview && (
        <div className="flags-preview" role="status">
          <strong>Anteprima:</strong> km in auto {formatKm(preview.km_before)} → {formatKm(preview.km_after)}
          {' '}(−{formatKm(preview.km_before - preview.km_after)}), spesa carburante {formatEur(preview.spend_before)} → {formatEur(preview.spend_after)}.
          {preview.months.length > 0 && <ul>{preview.months.map(m => (
            <li key={m.month}>{formatMonth(m.month)}: {formatKm(m.km_before)} → {formatKm(m.km_after)}
              {m.l_per_100km_before !== m.l_per_100km_after && `, ${m.l_per_100km_before ?? '—'} → ${m.l_per_100km_after ?? '—'} l/100 km`}</li>
          ))}</ul>}
        </div>
      )}

      <h3>Intervalli segnati</h3>
      {flags.length === 0 ? <p className="movements-muted">Nessuno per ora.</p> : (
        <ul className="flags-list">{flags.map(f => (
          <li key={f.id}>
            <span>{formatDate(f.start_date)} – {formatDate(f.end_date)}{f.note && <em> · {f.note}</em>}</span>
            <span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => edit(f)}>Modifica</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => remove(f)}>Elimina</button>
            </span>
          </li>
        ))}</ul>
      )}

      {suggestions.length > 0 && <>
        <h3>Suggerimenti</h3>
        <p className="movements-muted">Periodi all’estero con km in auto: probabilmente noleggi o taxi. Nulla viene salvato finché non confermi.</p>
        <ul className="flags-list">{suggestions.map(s => (
          <li key={s.start_date + s.country}>
            <span>{formatDate(s.start_date)} – {formatDate(s.end_date)} · {s.country_name} · {formatKm(s.km_car)}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => applySuggestion(s)}>Usa</button>
          </li>
        ))}</ul>
      </>}
    </div>
  )
}
