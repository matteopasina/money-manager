import { lazy, Suspense, useState, useMemo } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api, type TransactionRow, type Category } from '../api/client'
import LoadingSpinner from '../components/LoadingSpinner'
import Alert from '../components/Alert'
import MoneyChart from '../components/MoneyChart'
import { fmtAmount, fmt } from '../utils/money'
import { useChartTokens, type ChartTokens } from '../themes/chartTokens'
import CategoryChip from '../components/CategoryChip'
import { Check, SlidersHorizontal, Upload, X } from 'lucide-react'
import { useApi } from '../hooks/useApi'

import { baseAmount, summarizeCashFlow } from '../utils/cashFlow'
import { formatDateLabel, todayLocal } from '../utils/date'
const NetCashFlowHistory = lazy(() => import('./dashboard/NetCashFlowChartCard'))

function buildCashFlowTraces(summary: ReturnType<typeof summarizeCashFlow>, t: ChartTokens) {
  const months = [...summary.months.keys()].sort()
  return [
    { x: months, y: months.map(m => summary.months.get(m)!.income), type: 'bar' as const, name: 'Entrate', marker: { color: t.gain } },
    { x: months, y: months.map(m => summary.months.get(m)!.spend), type: 'bar' as const, name: 'Spese', marker: { color: t.loss } },
    { x: months, y: months.map(m => summary.months.get(m)!.transfersOut), type: 'bar' as const, name: 'Trasferimenti in uscita', marker: { color: t.amber } },
  ]
}

function buildCategoryTrace(rows: TransactionRow[], categories: Category[], transferCats: Set<string>, t: ChartTokens) {
  const colorMap = Object.fromEntries(categories.map(c => [c.name, c.color]))
  const byCategory: Record<string, number> = {}
  for (const r of rows) {
    const amount = baseAmount(r)
    if (amount >= 0) continue
    if (transferCats.has(r.category ?? '')) continue
    const cat = r.category ?? 'Da classificare'
    byCategory[cat] = (byCategory[cat] ?? 0) + Math.abs(amount)
  }
  // Group anything under 3% of the total into "Other" so small slices don't
  // clip their labels off the edge of the card.
  const total = Object.values(byCategory).reduce((s, v) => s + v, 0)
  const grouped: Record<string, number> = {}
  for (const [cat, value] of Object.entries(byCategory)) {
    const key = total > 0 && value / total < 0.03 ? 'Altro' : cat
    grouped[key] = (grouped[key] ?? 0) + value
  }
  const labels = Object.keys(grouped)
  return [{
    labels,
    values: labels.map(l => grouped[l]),
    type: 'pie' as const,
    hole: 0.6,
    marker: { colors: labels.map((l, i) => colorMap[l] ?? t.series[i % t.series.length]), line: { color: t.card, width: 2 } },
    // Labels only on slices big enough to read (≥ 6%); the rest are in the hover and the legend.
    texttemplate: labels.map(l => total > 0 && grouped[l] / total >= 0.06 ? '%{label}<br>%{percent}' : ''),
    textposition: 'inside' as const,
    insidetextorientation: 'horizontal' as const,
    textfont: { size: 12, family: t.fontBody },
    hovertemplate: '%{label}: %{value:,.0f}<extra></extra>',
  }]
}

export default function Transactions({ embedded = false }: { embedded?: boolean }) {
  const Heading = embedded ? 'h2' : 'h1'
  const [historyOpen, setHistoryOpen] = useState(false)
  const [searchParams, setSearchParams] = useSearchParams()
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const filters = { account_id: searchParams.get('account_id') ?? '', start: searchParams.get('start') ?? '', end: searchParams.get('end') ?? '', search: searchParams.get('search') ?? '', category: searchParams.get('uncategorized') === '1' ? '__uncategorized__' : searchParams.get('category') ?? '' }
  function setFilters(update: (previous: typeof filters) => typeof filters) {
    const next = update(filters)
    setSearchParams(previous => {
      const params = new URLSearchParams(previous)
      for (const [key, value] of Object.entries(next)) {
        if (key === 'category' && value === '__uncategorized__') params.delete(key)
        else if (value) params.set(key, value)
        else params.delete(key)
      }
      if (next.category === '__uncategorized__') params.set('uncategorized', '1')
      else params.delete('uncategorized')
      return params
    })
  }
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editCat, setEditCat]     = useState('')
  const navigate = useNavigate()
  const chartTokens = useChartTokens()
  const [filtersOpen, setFiltersOpen] = useState(false)

  const { data: loaded, loading, error, reload } = useApi(
    () => {
      const params: { account_id?: number; start?: string; end?: string } = {}
      if (filters.account_id) params.account_id = Number(filters.account_id)
      if (filters.start) params.start = filters.start
      if (filters.end) params.end = filters.end
      return Promise.all([api.transactions.list(params), api.categories.list()])
    },
    [filters.account_id, filters.start, filters.end],
  )
  const rows = useMemo(() => loaded?.[0] ?? [], [loaded])
  const categories = useMemo(() => loaded?.[1] ?? [], [loaded])

  const metadata = useApi(() => Promise.all([api.accounts.list(), api.settings.all()]), [])
  const accounts = useMemo(() => metadata.data?.[0] ?? [], [metadata.data])
  const baseCurrency = metadata.data?.[1].base_currency ?? 'EUR'

  async function saveCategory(id: number) {
    setSaving(true)
    setSaveError(null)
    try {
      await api.transactions.updateCategory(id, editCat || null)
      setEditingId(null)
      reload()
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Riprova.')
    } finally {
      setSaving(false)
    }
  }

  function categoryColor(name: string | null) {
    const cat = categories.find(c => c.name === name)
    return cat?.color
  }

  const visible = useMemo(() => {
    let result = rows
    if (filters.category === '__uncategorized__') result = result.filter(r => !r.category)
    else if (filters.category) result = result.filter(r => r.category === filters.category)
    const search = filters.search.toLowerCase()
    if (!search) return result
    return result.filter(r =>
      r.description.toLowerCase().includes(search) ||
      (r.reference ?? '').toLowerCase().includes(search) ||
      (r.category ?? '').toLowerCase().includes(search)
    )
  }, [rows, filters.search, filters.category])

  const activeFilters = [filters.account_id, filters.category, filters.start || filters.end].filter(Boolean).length
  const transferCats   = useMemo(() => new Set(categories.filter(c => c.is_transfer).map(c => c.name)), [categories])
  const today = todayLocal()
  const cashFlow = useMemo(() => summarizeCashFlow(visible, categories, today), [visible, categories, today])
  const cashFlowTraces = useMemo(() => buildCashFlowTraces(cashFlow, chartTokens), [cashFlow, chartTokens])
  const categoryTraces = useMemo(() => buildCategoryTrace(visible.filter(r => r.date <= today), categories, transferCats, chartTokens), [visible, categories, transferCats, chartTokens, today])
  const accountCurrency = useMemo(() => Object.fromEntries(accounts.map(a => [a.id, a.currency])), [accounts])

  return (
    <div>
      <div className="page-header">
        {!embedded && <div><Heading>Movimenti</Heading><p>Cerca, filtra e organizza i tuoi movimenti</p></div>}
        <button className="btn btn-primary" data-track="transactions.import" onClick={() => navigate(`/import?type=transactions${filters.account_id ? '&account_id=' + filters.account_id : ''}`)}><Upload size={16} aria-hidden="true" /> Importa movimenti</button>
      </div>

      {error && <Alert type="error">Impossibile caricare i movimenti: {error}</Alert>}
      {metadata.error && <Alert type="error">Impossibile caricare le valute dei conti: {metadata.error}</Alert>}
      {saveError && <Alert type="error">Impossibile salvare la categoria: {saveError}</Alert>}

      <button type="button" className="btn btn-secondary btn-sm filters-toggle" aria-expanded={filtersOpen} aria-controls="transaction-filters"
        data-track="transactions.filters-toggle" onClick={() => setFiltersOpen(o => !o)} style={{ marginBottom: 10 }}>
        <SlidersHorizontal size={16} aria-hidden="true" /> Filtri{activeFilters ? ` (${activeFilters})` : ''}
      </button>
      <div id="transaction-filters" className={`filter-bar${filtersOpen ? '' : ' collapsed'}`} style={{ marginBottom: '18px' }}>
        <div className="filter-pill">
          <select aria-label="Filtra per conto" value={filters.account_id} onChange={e => setFilters(f => ({ ...f, account_id: e.target.value }))}>
            <option value="">Tutti i conti</option>
            {accounts.map(a => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
          </select>
        </div>
        <div className="filter-pill">
          <select aria-label="Filtra per categoria" value={filters.category} onChange={e => setFilters(f => ({ ...f, category: e.target.value }))}>
            <option value="">Tutte le categorie</option>
            <option value="__uncategorized__">Da classificare</option>
            {filters.category && filters.category !== '__uncategorized__' && !categories.some(c => c.name === filters.category) && <option value={filters.category}>{filters.category} (categoria non presente)</option>}
            {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
          </select>
        </div>
        <div className="filter-pill">
          <input aria-label="Data iniziale" type="date" value={filters.start} onChange={e => setFilters(f => ({ ...f, start: e.target.value }))} />
          <span aria-hidden="true" style={{ color: 'var(--ink-ghost)' }}>–</span>
          <input aria-label="Data finale" type="date" value={filters.end} onChange={e => setFilters(f => ({ ...f, end: e.target.value }))} />
        </div>
        <div className="filter-search">
          <span className="filter-search-icon" aria-hidden="true">⌕</span>
          <input
            aria-label="Cerca movimenti"
            placeholder="Cerca descrizione, riferimento o categoria…"
            value={filters.search}
            onChange={e => setFilters(f => ({ ...f, search: e.target.value }))}
          />
        </div>
      </div>

      <div className="metrics-grid" style={{ marginBottom: '18px' }}>
        <div className="card">
          <div className="metric-label">Movimenti</div>
          <div className="metric-value" style={{ marginTop: '8px' }}>{visible.length.toLocaleString('it-IT')}</div>
        </div>
        <div className="card">
          <div className="metric-label">Entrate</div>
          <div className="metric-value" style={{ marginTop: '8px', color: 'var(--gain)' }}>
            +{fmt(cashFlow.income, baseCurrency, { decimals: 2 })}
          </div>
        </div>
        <div className="card">
          <div className="metric-label">Spese</div>
          <div className="metric-value" style={{ marginTop: '8px', color: 'var(--loss)' }}>
            {fmt(-cashFlow.spending, baseCurrency, { decimals: 2 })}
          </div>
        </div>
        <div className="card">
          <div className="metric-label">Trasferimenti in uscita</div>
          <div className="metric-value" style={{ marginTop: '8px', color: 'var(--accent)' }}>
            {fmt(cashFlow.transfersOut, baseCurrency, { decimals: 2 })}
          </div>
          <small className="metric-note">Di cui verso investimenti: {fmt(cashFlow.investmentFunding, baseCurrency)}. Compravendite interne escluse.</small>
        </div>
      </div>

      <p className="dashboard-data-note">Entrate e spese escludono trasferimenti tra conti e compravendite. Trasferire denaro a un conto di investimento non è un acquisto né una perdita. {cashFlow.futureCount > 0 && (cashFlow.futureCount === 1 ? '1 movimento con data futura è escluso dai totali.' : `${cashFlow.futureCount} movimenti con data futura sono esclusi dai totali.`)}</p>
      {visible.length > 0 && (
        <div className="dashboard-grid">
          <div className="card">
            <div className="section-title">Flussi mensili</div>
            <MoneyChart
              data={cashFlowTraces}
              layout={{ barmode: 'group', yaxis: { tickformat: ',.0f' }, showlegend: true }}
              style={{ height: 260 }}
            />
          </div>
          <div className="card">
            <div className="section-title">Spese per categoria</div>
            <MoneyChart
              data={categoryTraces}
              layout={{ showlegend: false, margin: { t: 10, b: 10, l: 10, r: 10 } }}
              style={{ height: 260 }}
            />
          </div>
        </div>
      )}

      {loading && !loaded ? (
        <LoadingSpinner />
      ) : (
        <div className="table-wrap stack-on-mobile">
          <table>
            <caption className="sr-only">Movimenti filtrati</caption>
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Descrizione</th>
                <th scope="col">Riferimento</th>
                <th scope="col" style={{ textAlign: 'right' }}>Importo</th>
                <th scope="col">Conto</th>
                <th scope="col">Categoria</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(r => (
                <tr key={r.id}>
                  <td className="tx-date"><time dateTime={r.date}>{formatDateLabel(r.date, { withYear: r.date.slice(0, 4) !== today.slice(0, 4) })}</time></td>
                  <td className="tx-desc" title={r.description}>{r.description}</td>
                  <td className="tx-ref">{r.reference}</td>
                  <td className={`tx-amount${r.amount >= 0 ? ' in' : ''}`}>
                    {r.amount >= 0 ? '+' : '−'}{fmtAmount(Math.abs(r.amount))}
                    {accountCurrency[r.account_id] && <span className="tx-currency">{accountCurrency[r.account_id]}</span>}
                  </td>
                  <td className="tx-account">{r.account}</td>
                  <td className="tx-cat">
                    {editingId === r.id ? (
                      <div className="tx-edit">
                        <select aria-label="Categoria del movimento" disabled={saving} value={editCat} onChange={e => setEditCat(e.target.value)}>
                          <option value="">— nessuna —</option>
                          {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
                        </select>
                        <button aria-label="Salva categoria" disabled={saving} className="btn btn-primary btn-sm" data-track="transactions.recategorise" onClick={() => saveCategory(r.id)}>{saving ? '…' : <Check size={16} aria-hidden="true" />}</button>
                        <button aria-label="Annulla modifica categoria" disabled={saving} className="btn btn-secondary btn-sm" onClick={() => { setEditingId(null); setSaveError(null) }}><X size={16} aria-hidden="true" /></button>
                      </div>
                    ) : (
                      <CategoryChip
                        name={r.category}
                        color={categoryColor(r.category)}
                        disabled={saving}
                        aria-label={`Modifica categoria per ${r.description}`}
                        title="Modifica categoria"
                        onClick={() => { setEditingId(r.id); setEditCat(r.category ?? ''); setSaveError(null) }}
                      />
                    )}
                  </td>
                </tr>
              ))}
              {!visible.length && (
                <tr><td colSpan={6} className="empty-row" style={{ textAlign: 'center', color: 'var(--ink-faint)', padding: '2rem' }}>Nessun movimento con questi filtri.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <details className="transaction-history" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>Esplora il saldo mensile nel tempo</summary>
        {historyOpen && <Suspense fallback={<LoadingSpinner />}><NetCashFlowHistory transactions={rows} categories={categories} currency={baseCurrency} month={(filters.end || today).slice(0, 7)} asOf={today} /></Suspense>}
      </details>
    </div>
  )
}
