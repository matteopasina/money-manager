import { useState } from 'react'
import { movementsApi, type MovementImportResult } from '../../api/client'
import Alert from '../../components/Alert'
import LoadingSpinner from '../../components/LoadingSpinner'

export default function ImportTab({ onImported }: { onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<MovementImportResult | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function upload(e: React.FormEvent) {
    e.preventDefault()
    if (!file) return
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      setResult(await movementsApi.importTimeline(file))
      onImported()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="import-tab">
      <p className="movements-note">
        Esporta la Timeline dal telefono (Impostazioni → Posizione → Cronologia delle posizioni → Esporta) e carica il file JSON.
        Vengono salvati solo tragitti e visite; i punti grezzi (<code>timelinePath</code>, <code>rawSignals</code>) sono scartati.
        I dati restano in questo computer: niente geocodifica esterna. Reimportare lo stesso file non crea doppioni.
      </p>
      <form onSubmit={upload} className="import-form">
        <input type="file" accept=".json,application/json" aria-label="File della Timeline"
          onChange={e => { setFile(e.target.files?.[0] ?? null); setResult(null) }} />
        <button type="submit" className="btn btn-primary btn-sm" data-track="movements.import" disabled={!file || busy}>{busy ? 'Importazione…' : 'Importa'}</button>
      </form>
      {busy && <LoadingSpinner />}
      {error && <Alert type="error" onClose={() => setError(null)}>{error}</Alert>}
      {result && (
        <Alert type="success">
          <strong>Importazione completata.</strong>
          <dl className="movements-stats import-stats">
            <div><dt>Letti</dt><dd>{result.read}</dd></div>
            <div><dt>Importati</dt><dd>{result.imported}</dd></div>
            <div><dt>Già presenti</dt><dd>{result.duplicates}</dd></div>
            <div><dt>Scartati</dt><dd>{result.discarded}</dd></div>
          </dl>
          <span className="movements-muted">
            {result.imported_segments} tragitti, {result.imported_visits} visite.
            {Object.entries(result.discarded_reasons).map(([k, v]) => ` ${k}: ${v}.`).join('')}
          </span>
        </Alert>
      )}
    </div>
  )
}
