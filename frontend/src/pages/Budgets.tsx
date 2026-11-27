import { useState, useMemo } from 'react'
import { api, TOTAL_BUDGET } from '../api/client'
import type { BudgetsStatus, BudgetRow, BudgetHistory, BudgetSuggestions, Category } from '../api/client'
import MoneyChart from '../components/MoneyChart'
import { fmt } from '../utils/money'
import LoadingSpinner from '../components/LoadingSpinner'
import Alert from '../components/Alert'
import { budgetBarColor, budgetBarWidth, budgetLabel, budgetStatusLabel } from '../utils/budgetDisplay'
import { useChartTokens } from '../themes/chartTokens'
import { formatMonthLabel } from '../utils/date'
import { useApi } from '../hooks/useApi'

const EMPTY_FORM = { category_name: '', monthly_amount: '', rollover: false }

export default function Budgets() {
  const chartTokens = useChartTokens()
  const [histMonths, setHistMonths] = useState(6)
  const [histBudget, setHistBudget] = useState<number | 'all'>('all')
  const [editing, setEditing]       = useState<BudgetRow | null>(null)
  const [form, setForm]             = useState(EMPTY_FORM)
  const [saving, setSaving]         = useState(false)
  const [msg, setMsg]               = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  // suggest()/history() degrade gracefully (they're supplementary) — only a
  // budgets.list()/categories.list() failure surfaces as a page-level error.
  const { data: loaded, loading, error, reload } = useApi(
    () => Promise.all([
      api.budgets.list(),
      api.categories.list(),
      api.budgets.suggest().catch(() => null),
      api.budgets.history(histMonths).catch(() => null),
    ]),
    [histMonths],
  )
  const status: BudgetsStatus | null = loaded ? loaded[0] : null
  const categories: Category[] = useMemo(() => loaded?.[1] ?? [], [loaded])
  const suggestions: BudgetSuggestions | null = loaded ? loaded[2] : null
  const history: BudgetHistory | null = loaded ? loaded[3] : null

  const budgetedNames = useMemo(() => new Set(status?.budgets.map(b => b.category_name) ?? []), [status])
  const selectableCategories = useMemo(
    () => categories.filter(c =>
      !c.is_income && !c.is_transfer &&
      (!budgetedNames.has(c.name) || c.name === editing?.category_name)
    ),
    [categories, budgetedNames, editing]
  )

  const suggestionFor = (name: string) =>
    suggestions?.suggestions.find(s => s.category_name === name) ?? null

  function startEdit(b: BudgetRow) {
    setEditing(b)
    setForm({ category_name: b.category_name, monthly_amount: String(b.monthly_amount), rollover: b.rollover })
  }

  function cancelEdit() {
    setEditing(null)
    setForm(EMPTY_FORM)
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const amount = parseFloat(form.monthly_amount)
    if (!form.category_name || isNaN(amount) || amount <= 0) {
      return setMsg({ type: 'error', text: 'Scegli una categoria e un importo mensile positivo.' })
    }
    setSaving(true)
    try {
      const body = { category_name: form.category_name, monthly_amount: amount, rollover: form.rollover, active: editing?.active ?? true }
      if (editing) await api.budgets.update(editing.id, body)
      else await api.budgets.create(body)
      setMsg({ type: 'success', text: editing ? 'Budget updated.' : 'Budget created.' })
      cancelEdit()
      reload()
    } catch (e: unknown) {
      setMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setSaving(false)
    }
  }

  async function remove(b: BudgetRow) {
    if (!confirm(`Eliminare il budget ${budgetLabel(b.category_name)}?`)) return
    try {
      await api.budgets.delete(b.id)
      if (editing?.id === b.id) cancelEdit()
      reload()
    } catch (e: unknown) {
      setMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    }
  }

  async function setActive(b: BudgetRow, active: boolean) {
    try {
      await api.budgets.update(b.id, {
        category_name: b.category_name, monthly_amount: b.monthly_amount, rollover: b.rollover, active,
      })
      reload()
    } catch (e: unknown) {
      setMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    }
  }

  // History chart traces: single budget or element-wise sum of all
  const histTraces = useMemo(() => {
    if (!history || history.series.length === 0) return []
    const sel = histBudget === 'all' ? history.series : history.series.filter(s => s.id === histBudget)
    if (sel.length === 0) return []
    const n = history.months.length
    const sum = (key: 'effective' | 'spent') =>
      Array.from({ length: n }, (_, i) =>
        sel.reduce((acc, s) => acc + (s[key][i] ?? 0), 0) || null)
    const effective = sum('effective')
    const spent = sum('spent')
    return [
      {
        x: history.months, y: effective, type: 'bar' as const, name: 'Budget',
        marker: { color: chartTokens.borderSoft, line: { color: chartTokens.inkFaint, width: 1 } },
      },
      {
        x: history.months, y: spent, type: 'bar' as const, name: 'Speso',
        // Over-budget months also get a hatch pattern, so the difference isn't colour-only.
        marker: {
          color: history.months.map((_, i) => ((spent[i] ?? 0) > (effective[i] ?? Infinity) ? chartTokens.loss : chartTokens.gain)),
          pattern: { shape: history.months.map((_, i) => ((spent[i] ?? 0) > (effective[i] ?? Infinity) ? '/' : '')) as Plotly.PatternShape[] },
        },
      },
    ]
  }, [history, histBudget, chartTokens])

  if (loading) return <LoadingSpinner />

  if (error || !status) return (
    <div>
      <div className="page-header"><h1>Budget</h1></div>
      <Alert type="error">Impossibile caricare i budget{error ? `: ${error}` : ''}.</Alert>
    </div>
  )

  const totalRow = status.total_budget   // active "All spending" cap, or null
  const active   = status.budgets.filter(b => b.active && b.category_name !== TOTAL_BUDGET)
  const inactive = status.budgets.filter(b => !b.active)
  const monthLabel = formatMonthLabel(status.month, { withYear: true })

  // totals.* deliberately exclude the "All spending" cap (it overlaps every
  // category budget). When it's the only budget, the tiles must show it
  // instead of a hardcoded zero.
  const summary = active.length === 0 && totalRow
    ? { budgeted: totalRow.monthly_amount, effective: totalRow.effective, spent: totalRow.spent, remaining: totalRow.remaining }
    : status.totals
  const summaryLabel = active.length === 0 && totalRow ? 'Tutte le spese' : active.length > 0 && totalRow ? 'Budget per categoria' : 'Budget'

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Budget</h1>
          <p>Limiti mensili per categoria · importi in valuta di riferimento ({status.currency})</p>
        </div>
      </div>

      {msg && <Alert type={msg.type} onClose={() => setMsg(null)}>{msg.text}</Alert>}

      {/* Summary: one card, three figures (was three stacked cards on phones) */}
      <section className="card budget-summary" aria-label={`Riepilogo ${monthLabel}`}>
        <div>
          <div className="metric-label">{summaryLabel} · {monthLabel}</div>
          <strong className="money">{fmt(summary.effective, status.currency)}</strong>
          {Math.abs(summary.effective - summary.budgeted) >= 0.5 && (
            <small>{fmt(summary.budgeted, status.currency)} base {summary.effective > summary.budgeted ? '+' : '−'} {fmt(Math.abs(summary.effective - summary.budgeted), status.currency)} riportato</small>
          )}
        </div>
        <div>
          <div className="metric-label">Speso</div>
          <strong className="money">{fmt(summary.spent, status.currency)}</strong>
        </div>
        <div>
          <div className="metric-label">Residuo</div>
          <strong className="money" style={{ color: summary.remaining >= 0 ? 'var(--gain)' : 'var(--loss)' }}>{fmt(summary.remaining, status.currency)}</strong>
          {summary.remaining < 0 && <small className="status-label" style={{ color: 'var(--loss)' }}>Oltre il limite</small>}
        </div>
      </section>

      <div className="budget-workspace">
        {/* Budget rows */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {status.budgets.length === 0 && (
            <Alert type="info">Scegli una categoria e un limite mensile per creare il primo budget.</Alert>
          )}
          {totalRow && (
            <div style={{ marginBottom: 4 }}>
              <BudgetCard b={totalRow} currency={status.currency} pinned
                onEdit={() => startEdit(totalRow)} onDelete={() => remove(totalRow)}
                onDeactivate={() => setActive(totalRow, false)} />
            </div>
          )}
          {active.map(b => (
            <BudgetCard key={b.id} b={b} currency={status.currency}
              onEdit={() => startEdit(b)} onDelete={() => remove(b)}
              onDeactivate={() => setActive(b, false)} />
          ))}
          {inactive.length > 0 && (
            <>
              <div className="metric-label" style={{ marginTop: 8 }}>Inattivi</div>
              {inactive.map(b => (
                <div key={b.id} style={{ opacity: 0.55 }}>
                  <BudgetCard b={b} currency={status.currency}
                    onEdit={() => startEdit(b)} onDelete={() => remove(b)}
                    onReactivate={() => setActive(b, true)} />
                </div>
              ))}
            </>
          )}
        </div>

        {/* Create / edit form */}
        <div className="card" style={{ alignSelf: 'start' }}>
          <div className="section-title" style={{ fontSize: 16, marginBottom: '1rem' }}>
            {editing ? `Modifica budget ${budgetLabel(editing.category_name)}` : 'Nuovo budget'}
          </div>
          <form onSubmit={save} data-track-form="budget">
            <div className="form-group">
              <label htmlFor="budget-category">Categoria</label>
              <select
                id="budget-category"
                value={form.category_name}
                onChange={e => setForm(f => ({ ...f, category_name: e.target.value }))}
                disabled={!!editing}
                required
              >
                <option value="">Seleziona categoria…</option>
                {(!budgetedNames.has(TOTAL_BUDGET) || editing?.category_name === TOTAL_BUDGET) && (
                  <option value={TOTAL_BUDGET}>Tutte le spese (limite complessivo)</option>
                )}
                {selectableCategories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="budget-amount">Importo mensile ({status.currency})</label>
              <input
                id="budget-amount" inputMode="numeric"
                type="number" step="1" min="1" placeholder="es. 300"
                value={form.monthly_amount}
                onChange={e => setForm(f => ({ ...f, monthly_amount: e.target.value }))}
                required
              />
              {form.category_name && suggestionFor(form.category_name) && (
                <button
                  type="button" className="btn-link"
                  style={{ fontSize: '0.75rem', marginTop: 4 }}
                  onClick={() => setForm(f => ({ ...f, monthly_amount: String(Math.ceil(suggestionFor(f.category_name)!.avg_monthly_spend)) }))}
                >
                  Media ultimi 6 mesi: {fmt(suggestionFor(form.category_name)!.avg_monthly_spend, status.currency)} · {suggestionFor(form.category_name)!.months_with_data} mesi di dati — usa questo importo
                </button>
              )}
            </div>
            <div className="form-group">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={form.rollover}
                  onChange={e => setForm(f => ({ ...f, rollover: e.target.checked }))}
                  aria-describedby="budget-rollover-hint"
                />
                Riporta il residuo
              </label>
              <p id="budget-rollover-hint" className="field-hint">
                Il residuo positivo o negativo viene riportato al mese successivo{editing ? `, accumulato da ${editing.start_month}` : ', a partire da questo mese'}.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" type="submit" disabled={saving} data-track="budgets.create">
                {saving ? 'Salvataggio…' : editing ? 'Aggiorna' : 'Crea budget'}
              </button>
              {editing && <button type="button" className="btn btn-secondary" onClick={cancelEdit}>Annulla</button>}
            </div>
          </form>
        </div>
      </div>

      {/* History */}
      {history && history.series.length > 0 && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 10 }}>
            <div className="section-title" style={{ marginBottom: 0 }}>Budget e spese</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <select aria-label="Budget da mostrare" value={histBudget} onChange={e => setHistBudget(e.target.value === 'all' ? 'all' : Number(e.target.value))} style={{ width: 'auto' }}>
                <option value="all">Tutti i budget</option>
                {history.series.map(s => <option key={s.id} value={s.id}>{budgetLabel(s.category_name)}</option>)}
              </select>
              <select aria-label="Periodo" value={histMonths} onChange={e => setHistMonths(Number(e.target.value))} style={{ width: 'auto' }}>
                <option value={6}>6 mesi</option>
                <option value={12}>12 mesi</option>
                <option value={24}>24 mesi</option>
              </select>
            </div>
          </div>
          <MoneyChart
            data={histTraces}
            layout={{ barmode: 'group', yaxis: { tickformat: ',.0f' }, showlegend: true }}
            style={{ height: 260 }}
          />
        </div>
      )}
    </div>
  )
}

function BudgetCard({ b, currency, onEdit, onDelete, onReactivate, onDeactivate, pinned }: {
  b: BudgetRow
  currency: string
  onEdit: () => void
  onDelete: () => void
  onReactivate?: () => void
  onDeactivate?: () => void
  pinned?: boolean
}) {
  const isTotal = b.category_name === TOTAL_BUDGET
  return (
    <article className="card" aria-label={budgetLabel(b.category_name)} style={{ padding: '16px 18px', ...(pinned ? { borderColor: 'var(--accent)' } : {}) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        {!isTotal && <span style={{ width: 10, height: 10, borderRadius: 3, background: b.category_color ?? 'var(--ink-ghost)', flexShrink: 0 }} />}
        <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{budgetLabel(b.category_name)}</span>
        {b.rollover && (
          <span className="category-chip">Riporto</span>
        )}
        {Math.abs(b.carry) >= 0.5 && (
          <span className="category-chip" style={{ background: b.carry >= 0 ? 'var(--tint-gain)' : 'var(--tint-loss)' }}>
            {b.carry >= 0 ? '+' : '−'}{fmt(Math.abs(b.carry), currency)} riportato
          </span>
        )}
        {b.orphaned && (
          <span className="category-chip" style={{ background: 'var(--tint-loss)' }}>Categoria mancante</span>
        )}
        <span style={{ marginLeft: 'auto', fontSize: '13px', color: 'var(--ink-soft)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
          {fmt(b.spent, currency)} / {fmt(b.effective, currency)}
          <span className="status-label" style={{ marginLeft: 8, color: b.pct === null || b.pct > 100 ? 'var(--loss)' : 'var(--ink)' }}>
            {budgetStatusLabel(b.pct)}
          </span>
        </span>
      </div>
      <div className="progress-track" role="progressbar" aria-label={`Speso su ${budgetLabel(b.category_name)}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(Math.round(b.pct ?? 100), 100)} aria-valuetext={budgetStatusLabel(b.pct)}>
        <div className="progress-fill" style={{ width: budgetBarWidth(b.pct), background: budgetBarColor(b.pct) }} />
      </div>
      <div className="budget-row-actions" style={{ marginTop: 10 }}>
        {onReactivate && <button className="btn btn-quiet btn-sm" data-track="budgets.toggle" onClick={onReactivate}>Riattiva</button>}
        {onDeactivate && <button className="btn btn-quiet btn-sm" data-track="budgets.toggle" onClick={onDeactivate}>Disattiva</button>}
        <button className="btn btn-secondary btn-sm" data-track="budgets.edit" onClick={onEdit} aria-label={`Modifica ${budgetLabel(b.category_name)}`}>Modifica</button>
        <button className="btn btn-quiet-danger btn-sm" data-track="budgets.delete" onClick={onDelete} aria-label={`Elimina ${budgetLabel(b.category_name)}`}>Elimina</button>
      </div>
    </article>
  )
}
