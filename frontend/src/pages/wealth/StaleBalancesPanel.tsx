import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, Clock } from 'lucide-react'
import { api, type Account, type BalanceIn, type BalanceRow, type FxRate } from '../../api/client'
import { useApi } from '../../hooks/useApi'
import { fmt } from '../../utils/money'
import { formatDateLabel, todayLocal } from '../../utils/date'
import { findStaleAccounts, parseAmountInput, STALE_BALANCE_DAYS } from '../../utils/staleBalances'

/** Italian-format amount for placeholders and the Invariato shortcut, matching what the parser expects. */
const itAmount = (n: number) => new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format(n)

function impactText(change: number, currency: string) {
  if (Math.abs(change) < 0.005) return 'Patrimonio invariato rispetto ai valori precedenti.'
  return `Patrimonio ${change > 0 ? '+' : '−'}${fmt(Math.abs(change), currency)} rispetto ai valori precedenti.`
}

/** Checklist of every active account whose balance is older than two weeks: fill the new
 *  amounts (or mark them unchanged) and save them all at once. */
export default function StaleBalancesPanel({ focusOnMount, onSaved, version = 0 }: { focusOnMount: boolean; onSaved: () => void; version?: number }) {
  const { data, reload } = useApi(() => Promise.all([
    api.balances.list(), api.accounts.list(true), api.accounts.fxRates(), api.settings.all(),
  ]), [version])
  // Not ready (or failed): render nothing; the balances list below reports its own errors.
  return data ? <Checklist balances={data[0]} accounts={data[1]} fxRates={data[2]} baseCurrency={data[3].base_currency ?? 'EUR'}
    focusOnMount={focusOnMount} onSaved={() => { reload(); onSaved() }} /> : null
}

function Checklist({ balances, accounts, fxRates, baseCurrency, focusOnMount, onSaved }: {
  balances: BalanceRow[]; accounts: Account[]; fxRates: FxRate[]; baseCurrency: string
  focusOnMount: boolean; onSaved: () => void
}) {
  const today = todayLocal()
  const stale = findStaleAccounts(balances, accounts, today)
  const [date, setDate] = useState(today)
  const [values, setValues] = useState<Record<number, string>>({})
  const [errors, setErrors] = useState<Record<number, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [savedCount, setSavedCount] = useState(0)
  const [impact, setImpact] = useState<number | null>(null)
  const panelRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!focusOnMount || !panelRef.current) return
    panelRef.current.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    panelRef.current.querySelector<HTMLInputElement>('input[data-amount]')?.focus({ preventScroll: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the page opens from the reminder
  }, [])

  const latest = new Map<number, BalanceRow>()
  for (const b of balances) if (b.date <= today && b.date >= (latest.get(b.account_id)?.date ?? '')) latest.set(b.account_id, b)
  const currencyOf = (id: number) => accounts.find(a => a.id === id)?.currency ?? baseCurrency
  const rateFor = (currency: string) => currency === baseCurrency ? 1 : fxRates.find(r => r.currency === currency)?.rate_to_base ?? null

  if (!stale.length) {
    if (!savedCount) return null
    return <section ref={panelRef} className="card stale-panel stale-panel-done" role="status">
      <Check size={20} aria-hidden="true" />
      <div><strong>Tutti i saldi sono aggiornati.</strong><p>{savedCount === 1 ? '1 saldo registrato' : `${savedCount} saldi registrati`} oggi. Il patrimonio usa già i nuovi valori.</p>
        {impact !== null && <p className="stale-impact">{impactText(impact, baseCurrency)}</p>}</div>
      <Link className="btn btn-secondary btn-sm" to="/dashboard">Torna al quadro →</Link>
    </section>
  }

  function setValue(id: number, value: string) {
    setValues(v => ({ ...v, [id]: value }))
    if (errors[id]) setErrors(e => Object.fromEntries(Object.entries(e).filter(([key]) => Number(key) !== id)))
    setFormError(null)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const rows: BalanceIn[] = [], nextErrors: Record<number, string> = {}
    let change = 0
    for (const a of stale) {
      const raw = values[a.id]?.trim()
      if (!raw) continue
      const amount = parseAmountInput(raw)
      const currency = currencyOf(a.id), rate = rateFor(currency)
      if (amount === null) nextErrors[a.id] = 'Importo non valido: usa solo cifre, ad esempio 1.491,50.'
      else if (rate === null) nextErrors[a.id] = `Manca il cambio ${currency}: impostalo in Valute e cambi.`
      else rows.push({ account_id: a.id, date, amount_native: amount, amount_base: Math.round(amount * rate * 100) / 100 })
      if (amount !== null && rate !== null) change += (amount - latest.get(a.id)!.amount_native) * rate
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length) { setFormError('Correggi gli importi segnati qui sotto.'); return }
    if (!rows.length) { setFormError('Inserisci almeno un importo, oppure usa «Invariato» se il saldo non è cambiato.'); return }
    setSaving(true); setFormError(null)
    try {
      await api.balances.createBatch(rows)
      setSavedCount(c => c + rows.length)
      setImpact(i => (i ?? 0) + change)
      setValues(v => Object.fromEntries(Object.entries(v).filter(([id]) => !rows.some(r => r.account_id === Number(id)))))
      onSaved()
    } catch (err) {
      setFormError(`Salvataggio non riuscito: ${err instanceof Error ? err.message : String(err)}. Gli importi inseriti sono ancora qui, riprova.`)
    } finally { setSaving(false) }
  }

  const filled = stale.filter(a => values[a.id]?.trim()).length
  const isUnchanged = (id: number) => values[id] !== undefined && parseAmountInput(values[id]) === latest.get(id)?.amount_native
  function toggleUnchanged(id: number) {
    setValue(id, isUnchanged(id) ? '' : itAmount(latest.get(id)!.amount_native))
  }
  function allUnchanged() {
    setValues(v => ({ ...v, ...Object.fromEntries(stale.filter(a => !v[a.id]?.trim()).map(a => [a.id, itAmount(latest.get(a.id)!.amount_native)])) }))
    setErrors({}); setFormError(null)
  }
  return <section ref={panelRef} className="card stale-panel" aria-labelledby="stale-title">
    <div className="stale-panel-head">
      <span className="attention-icon"><Clock size={18} aria-hidden="true" /></span>
      <div>
        <h2 id="stale-title">{stale.length === 1 ? '1 saldo da aggiornare' : `${stale.length} saldi da aggiornare`}</h2>
        <p>Questi conti non hanno un saldo da più di {STALE_BALANCE_DAYS} giorni. Inserisci i valori di oggi e salvali insieme; lascia vuoto un conto per aggiornarlo più tardi.</p>
      </div>
      {savedCount > 0 && <p className="stale-saved" role="status"><Check size={14} aria-hidden="true" /> {savedCount === 1 ? '1 saldo registrato' : `${savedCount} saldi registrati`}{impact !== null && ` · ${impactText(impact, baseCurrency)}`}</p>}
    </div>
    <div className="stale-progress">
      <span className="stale-progress-bar" aria-hidden="true"><span style={{ width: `${(filled / stale.length) * 100}%` }} /></span>
      <span aria-live="polite">{filled} di {stale.length} compilati</span>
      {filled < stale.length && <button type="button" className="btn btn-quiet btn-sm" data-track="stale.all-unchanged" onClick={allUnchanged}>Segna gli altri invariati</button>}
    </div>
    <form onSubmit={submit} noValidate data-track-form="stale-balances">
      {formError && <p className="stale-form-error" role="alert">{formError}</p>}
      <ul className="stale-list">
        {stale.map(a => {
          const last = latest.get(a.id)!, currency = currencyOf(a.id)
          const parsed = parseAmountInput(values[a.id] ?? ''), rate = rateFor(currency)
          const hintId = `stale-hint-${a.id}`, errorId = `stale-error-${a.id}`
          return <li key={a.id} className="stale-row">
            <label htmlFor={`stale-${a.id}`} className="stale-account">
              <strong>{a.name}</strong>
              <small id={hintId}>Ultimo: {fmt(last.amount_native, currency, { decimals: 2 })} · {formatDateLabel(a.lastDate)}, {a.days} giorni fa</small>
            </label>
            <div className="stale-input">
              <input
                id={`stale-${a.id}`} data-amount type="text" inputMode="decimal" autoComplete="off"
                placeholder={itAmount(last.amount_native)} value={values[a.id] ?? ''}
                onChange={e => setValue(a.id, e.target.value)}
                aria-invalid={errors[a.id] ? true : undefined} aria-describedby={errors[a.id] ? `${hintId} ${errorId}` : hintId}
              />
              <span className="stale-currency">{currency}</span>
            </div>
            <button type="button" className="btn btn-secondary btn-sm stale-unchanged" aria-pressed={isUnchanged(a.id)} data-track="stale.unchanged" onClick={() => toggleUnchanged(a.id)}>
              {isUnchanged(a.id) && <Check size={14} aria-hidden="true" />}Invariato
            </button>
            {errors[a.id]
              ? <p id={errorId} className="stale-row-note stale-row-error">{errors[a.id]}{errors[a.id].startsWith('Manca') && <> <Link to="/settings/currencies">Apri →</Link></>}</p>
              : parsed !== null && <p className="stale-row-note">= {fmt(parsed, currency, { decimals: 2 })}{currency !== baseCurrency && rate !== null ? ` ≈ ${fmt(parsed * rate, baseCurrency, { decimals: 2 })}` : ''}{` (${parsed - last.amount_native >= 0 ? '+' : ''}${fmt(parsed - last.amount_native, currency, { decimals: 2 })} rispetto all’ultimo)`}</p>}
          </li>
        })}
      </ul>
      <div className="stale-actions">
        <label className="stale-date">Data dei saldi<input type="date" value={date} max={today} onChange={e => setDate(e.target.value || today)} /></label>
        <button className="btn btn-primary" type="submit" disabled={saving} data-track="stale.save">
          {saving ? 'Salvataggio…' : filled > 1 ? `Salva ${filled} saldi` : 'Salva saldo'}
        </button>
      </div>
    </form>
  </section>
}
