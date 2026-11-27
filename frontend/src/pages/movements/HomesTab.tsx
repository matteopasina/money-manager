import { useState } from 'react'
import { movementsApi, type CityHit, type MovementHome } from '../../api/client'
import Alert from '../../components/Alert'
import LoadingSpinner from '../../components/LoadingSpinner'
import { useApi } from '../../hooks/useApi'
import { formatDate } from './format'

interface Form { label: string; city: CityHit | null; radius_km: string; start_date: string; end_date: string }
const EMPTY: Form = { label: '', city: null, radius_km: '30', start_date: '', end_date: '' }

/** Where home was over time: days farther than the radius from it count as travel. */
export default function HomesTab({ onChanged }: { onChanged: () => void }) {
  const homes = useApi(() => movementsApi.homes(), [])
  const [form, setForm] = useState<Form>(EMPTY)
  const [editing, setEditing] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<CityHit[]>([])
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  async function search(q: string) {
    setQuery(q)
    setHits(q.trim().length >= 2 ? await movementsApi.searchCities(q).catch(() => []) : [])
  }
  function edit(h: MovementHome) {
    setEditing(h.id)
    setForm({ label: h.label, city: { name: h.label, region: '', country: '', lat: h.lat, lon: h.lon }, radius_km: String(h.radius_km),
      start_date: h.start_date ?? '', end_date: h.end_date ?? '' })
    setQuery('')
    setHits([])
  }
  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!form.city) { setMsg({ type: 'error', text: 'Scegli la città di riferimento.' }); return }
    const body = { label: form.label || form.city.name, lat: form.city.lat, lon: form.city.lon, radius_km: Number(form.radius_km) || 30,
      start_date: form.start_date || null, end_date: form.end_date || null }
    try {
      if (editing) await movementsApi.updateHome(editing, body)
      else await movementsApi.createHome(body)
      setForm(EMPTY)
      setEditing(null)
      setMsg({ type: 'success', text: 'Salvato. Viaggi e giorni fuori casa sono ricalcolati.' })
      homes.reload()
      onChanged()
    } catch (err) {
      setMsg({ type: 'error', text: err instanceof Error ? err.message : String(err) })
    }
  }
  async function remove(h: MovementHome) {
    if (!window.confirm(`Eliminare “${h.label}”?`)) return
    await movementsApi.deleteHome(h.id)
    homes.reload()
    onChanged()
  }

  if (homes.loading && !homes.data) return <LoadingSpinner />
  if (homes.error) return <Alert type="error">{homes.error}</Alert>
  const list = homes.data ?? []
  return (
    <div className="homes-tab">
      <p className="movements-note">
        Dove abitavi e quando. I giorni passati oltre il raggio dalla casa di quel momento diventano viaggi.
        {list.length === 0 && ' Finché non ne aggiungi, la casa è la città dove hai passato più tempo.'}
      </p>
      {msg && <Alert type={msg.type} onClose={() => setMsg(null)}>{msg.text}</Alert>}
      {list.length > 0 && (
        <ul className="flags-list">
          {list.map(h => (
            <li key={h.id}>
              <span><strong>{h.label}</strong> · {h.start_date ? formatDate(h.start_date) : 'da sempre'} – {h.end_date ? formatDate(h.end_date) : 'oggi'} · {h.radius_km} km</span>
              <span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => edit(h)}>Modifica</button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => remove(h)}>Elimina</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form className="flags-form" onSubmit={save} aria-label={editing ? 'Modifica casa' : 'Nuova casa'}>
        <label className="flags-note">Città di riferimento
          <input value={form.city && !query ? `${form.city.name}${form.city.country ? ` (${form.city.country})` : ''}` : query}
            placeholder="Cerca: Sondrio, Nizza, Praga…" onChange={e => { setForm({ ...form, city: null }); search(e.target.value) }} />
        </label>
        {hits.length > 0 && (
          <ul className="homes-hits flags-note">
            {hits.map(c => (
              <li key={`${c.name}${c.lat}`}>
                <button type="button" className="link-button" onClick={() => { setForm({ ...form, city: c, label: form.label || c.name }); setQuery(''); setHits([]) }}>
                  {c.name}{c.region ? `, ${c.region}` : ''} · {c.country}
                </button>
              </li>
            ))}
          </ul>
        )}
        <label>Nome<input value={form.label} maxLength={60} placeholder="Casa" onChange={e => setForm({ ...form, label: e.target.value })} /></label>
        <label>Raggio (km)<input type="number" min={1} max={300} value={form.radius_km} onChange={e => setForm({ ...form, radius_km: e.target.value })} /></label>
        <label>Dal<input type="date" value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} /></label>
        <label>Al<input type="date" value={form.end_date} onChange={e => setForm({ ...form, end_date: e.target.value })} /></label>
        <div className="flags-actions">
          <button type="submit" className="btn btn-primary btn-sm">{editing ? 'Salva modifiche' : 'Aggiungi casa'}</button>
          {editing && <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setEditing(null); setForm(EMPTY) }}>Annulla</button>}
        </div>
      </form>
    </div>
  )
}
