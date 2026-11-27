import { useEffect, useMemo, useState } from 'react'
import { api, type Category, type CategoryIn, type KeywordRule, type KeywordRuleIn } from '../api/client'
import LoadingSpinner from '../components/LoadingSpinner'
import Alert from '../components/Alert'
import { useApi } from '../hooks/useApi'
import CategoryChip from '../components/CategoryChip'

// Matches the warm "Meridian" palette used throughout the app's charts
// (MoneyChart.tsx's ACCOUNT_PALETTE) and the backend's DEFAULT_CATEGORIES.
const COLORS = ['#B8842B','#3F7A55','#6E5A3E','#A88B5C','#C97B4A','#8C9A6B','#9A6B4A','#7A8C6B','#B0915C','#5C7A6E','#D4A24C','#4A6741','#8B6F47','#B0745C']
const FIELDS = ['any', 'description', 'reference']
const FIELD_LABELS: Record<string, string> = { any: 'Qualsiasi campo', description: 'Descrizione', reference: 'Riferimento' }

const EMPTY_CAT: CategoryIn = { name: '', color: '#B0745C', is_income: false, is_transfer: false }
const EMPTY_RULE: KeywordRuleIn = { keyword: '', category_name: '', match_field: 'any', priority: 0 }

export default function Categories({ embedded = false }: { embedded?: boolean }) {
  const Heading = embedded ? 'h2' : 'h1'
  const [msg, setMsg]               = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const [catForm, setCatForm]       = useState<CategoryIn>(EMPTY_CAT)
  const [editCat, setEditCat]       = useState<Category | null>(null)
  const [saving, setSaving]         = useState(false)

  const [ruleForm, setRuleForm]     = useState<KeywordRuleIn>(EMPTY_RULE)
  const [editRule, setEditRule]     = useState<KeywordRule | null>(null)
  const [reapplying, setReapplying] = useState(false)
  const [seeding, setSeeding]       = useState(false)

  const { data: loaded, loading, error, reload } = useApi(
    () => Promise.all([api.categories.list(), api.categories.rules.list()]),
    [],
  )
  const categories = useMemo(() => loaded?.[0] ?? [], [loaded])
  const rules = loaded ? loaded[1] : []

  // Default the new-rule form to the first category once, when categories load.
  useEffect(() => {
    if (categories.length) setRuleForm(f => f.category_name ? f : { ...f, category_name: categories[0].name })
  }, [categories])

  function flash(type: 'success' | 'error', text: string) { setMsg({ type, text }) }

  // ── Categories ──────────────────────────────────────────────────────────────

  async function saveCategory() {
    if (!catForm.name.trim()) return
    setSaving(true)
    try {
      if (editCat) {
        await api.categories.update(editCat.id, catForm)
        flash('success', 'Categoria aggiornata.')
      } else {
        await api.categories.create(catForm)
        flash('success', 'Categoria creata.')
      }
      setCatForm(EMPTY_CAT)
      setEditCat(null)
      reload()
    } catch (e: unknown) { flash('error', e instanceof Error ? e.message : String(e)) }
    finally { setSaving(false) }
  }

  async function deleteCategory(id: number) {
    if (!confirm('Eliminare questa categoria? I movimenti che la usano resteranno senza categoria.')) return
    try {
      await api.categories.delete(id)
      flash('success', 'Categoria eliminata.')
      reload()
    } catch (e: unknown) { flash('error', e instanceof Error ? e.message : String(e)) }
  }

  function startEditCat(c: Category) {
    setEditCat(c)
    setCatForm({ name: c.name, color: c.color, is_income: c.is_income, is_transfer: c.is_transfer })
  }

  // ── Regole di classificazione ────────────────────────────────────────────────────────────

  async function saveRule() {
    if (!ruleForm.keyword.trim() || !ruleForm.category_name) return
    setSaving(true)
    try {
      if (editRule) {
        await api.categories.rules.update(editRule.id, ruleForm)
        flash('success', 'Regola aggiornata.')
      } else {
        await api.categories.rules.create(ruleForm)
        flash('success', 'Regola creata.')
      }
      setRuleForm({ ...EMPTY_RULE, category_name: ruleForm.category_name })
      setEditRule(null)
      reload()
    } catch (e: unknown) { flash('error', e instanceof Error ? e.message : String(e)) }
    finally { setSaving(false) }
  }

  async function deleteRule(id: number) {
    if (!confirm('Eliminare questa regola? I movimenti già classificati non cambiano.')) return
    try {
      await api.categories.rules.delete(id)
      flash('success', 'Regola eliminata.')
      reload()
    } catch (e: unknown) { flash('error', e instanceof Error ? e.message : String(e)) }
  }

  function startEditRule(r: KeywordRule) {
    setEditRule(r)
    setRuleForm({ keyword: r.keyword, category_name: r.category_name, match_field: r.match_field, priority: r.priority })
  }

  async function reapply() {
    setReapplying(true)
    try {
      const res = await api.categories.rules.reapply()
      flash('success', `Regole applicate: ${res.updated} movimenti aggiornati. Le categorie senza corrispondenza restano invariate.`)
    } catch (e: unknown) { flash('error', e instanceof Error ? e.message : String(e)) }
    finally { setReapplying(false) }
  }

  async function seedDefaults() {
    setSeeding(true)
    try {
      const res = await api.categories.rules.seedDefaults()
      flash('success', `Regole suggerite aggiunte: ${res.inserted} nuove (${res.skipped} esistevano già).`)
      reload()
    } catch (e: unknown) { flash('error', e instanceof Error ? e.message : String(e)) }
    finally { setSeeding(false) }
  }

  async function resetColors() {
    if (!confirm('Ripristinare i colori predefiniti delle categorie incluse (Groceries, Food, Income…)? Le categorie create da te restano invariate.')) return
    try {
      const res = await api.categories.resetColors()
      flash('success', res.updated === 1 ? '1 categoria riportata ai colori predefiniti.' : `${res.updated} categorie riportate ai colori predefiniti.`)
      reload()
    } catch (e: unknown) { flash('error', e instanceof Error ? e.message : String(e)) }
  }

  if (loading) return <LoadingSpinner />

  const submitCategory = (e: React.FormEvent) => { e.preventDefault(); void saveCategory() }
  const submitRule = (e: React.FormEvent) => { e.preventDefault(); void saveRule() }

  return (
    <div>
      {!embedded && <div className="page-header"><Heading>Categorie e regole</Heading><p>Organizza le categorie e automatizza la classificazione dei movimenti</p></div>}

      {error && <Alert type="error">Impossibile caricare le categorie: {error}</Alert>}
      {msg && <Alert type={msg.type} onClose={() => setMsg(null)}>{msg.text}</Alert>}

      {/* ── Category list + form ── */}
      <div className="category-workspace">
        <section aria-labelledby="categories-title">
          <div className="category-rule-toolbar" style={{ marginTop: 0 }}>
            <h2 id="categories-title" className="section-title" style={{ margin: 0 }}>Categorie</h2>
            <button className="btn btn-secondary btn-sm" onClick={resetColors}>Ripristina colori</button>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th scope="col">Nome</th><th scope="col">Tipo</th><th scope="col"><span className="sr-only">Azioni</span></th></tr>
              </thead>
              <tbody>
                {categories.map(c => (
                  <tr key={c.id}>
                    <td><CategoryChip name={c.name} color={c.color} /></td>
                    <td className="tx-account">{c.is_income ? 'Entrata' : c.is_transfer ? 'Trasferimento' : 'Spesa'}</td>
                    <td>
                      <div className="budget-row-actions">
                        <button className="btn btn-secondary btn-sm" onClick={() => startEditCat(c)} aria-label={`Modifica ${c.name}`}>Modifica</button>
                        <button className="btn btn-quiet-danger btn-sm" data-track="categories.delete" onClick={() => deleteCategory(c.id)} aria-label={`Elimina ${c.name}`}>Elimina</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <form className="card" style={{ alignSelf: 'start' }} onSubmit={submitCategory} data-track-form="new-category" aria-labelledby="category-form-title">
          <h3 id="category-form-title" className="section-title" style={{ marginBottom: '0.75rem' }}>
            {editCat ? 'Modifica categoria' : 'Nuova categoria'}
          </h3>
          <div className="form-group">
            <label htmlFor="category-name">Nome</label>
            <input id="category-name" required value={catForm.name} onChange={e => setCatForm(f => ({ ...f, name: e.target.value }))} />
          </div>
          <fieldset className="form-group" style={{ border: 0, padding: 0 }}>
            <legend style={{ fontSize: '0.8rem', color: 'var(--ink-faint)', fontWeight: 500, marginBottom: '0.3rem' }}>Colore</legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {COLORS.map((col, i) => (
                <button
                  key={col}
                  type="button"
                  aria-label={`Colore ${i + 1} di ${COLORS.length}`}
                  aria-pressed={catForm.color === col}
                  onClick={() => setCatForm(f => ({ ...f, color: col }))}
                  style={{
                    width: 32, height: 32, borderRadius: '50%', background: col, border: 'none', cursor: 'pointer',
                    outline: catForm.color === col ? '3px solid var(--ink)' : undefined,
                    outlineOffset: 2,
                  }}
                />
              ))}
            </div>
          </fieldset>
          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
            <label className="check-row">
              <input type="checkbox" checked={catForm.is_income} onChange={e => setCatForm(f => ({ ...f, is_income: e.target.checked }))} />
              È un’entrata
            </label>
            <label className="check-row">
              <input type="checkbox" checked={catForm.is_transfer} onChange={e => setCatForm(f => ({ ...f, is_transfer: e.target.checked }))} />
              È un trasferimento
            </label>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button className="btn btn-primary btn-sm" type="submit" disabled={saving || !catForm.name.trim()} data-track="categories.create">
              {editCat ? 'Aggiorna' : 'Crea categoria'}
            </button>
            {editCat && <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setEditCat(null); setCatForm(EMPTY_CAT) }}>Annulla</button>}
          </div>
        </form>
      </div>

      {/* ── Regole di classificazione ── */}
      <div className="category-rule-toolbar">
        <h2 className="section-title" style={{ margin: 0 }}>Regole di classificazione</h2>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button className="btn btn-secondary btn-sm" onClick={seedDefaults} disabled={seeding}>
            {seeding ? 'Aggiunta…' : 'Aggiungi regole suggerite'}
          </button>
          <button className="btn btn-secondary btn-sm" onClick={reapply} disabled={reapplying}>
            {reapplying ? 'Applicazione…' : 'Applica ai movimenti'}
          </button>
        </div>
      </div>
      <p className="field-hint" style={{ marginBottom: '1rem', maxWidth: 760 }}>
        Se la descrizione o il riferimento contiene la parola chiave, il movimento va in quella categoria (maiuscole e minuscole non contano).
        Vince la regola con priorità più alta. Gli altri movimenti mantengono la categoria attuale.
      </p>

      <div className="category-workspace">
        <div className="table-wrap scroll-x">
          <table>
            <thead>
              <tr><th scope="col">Parola chiave</th><th scope="col">Categoria</th><th scope="col">Campo</th><th scope="col">Priorità</th><th scope="col"><span className="sr-only">Azioni</span></th></tr>
            </thead>
            <tbody>
              {rules.map(r => (
                <tr key={r.id}>
                  <td><code>{r.keyword}</code></td>
                  <td><CategoryChip name={r.category_name} color={categories.find(c => c.name === r.category_name)?.color} /></td>
                  <td className="tx-account">{FIELD_LABELS[r.match_field] ?? r.match_field}</td>
                  <td className="tx-account">{r.priority}</td>
                  <td>
                    <div className="budget-row-actions">
                      <button className="btn btn-secondary btn-sm" onClick={() => startEditRule(r)} aria-label={`Modifica regola ${r.keyword}`}>Modifica</button>
                      <button className="btn btn-quiet-danger btn-sm" onClick={() => deleteRule(r.id)} aria-label={`Elimina regola ${r.keyword}`}>Elimina</button>
                    </div>
                  </td>
                </tr>
              ))}
              {!rules.length && (
                <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--ink-faint)', padding: '1.5rem' }}>Nessuna regola. Aggiungi quelle suggerite per iniziare.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <form className="card" style={{ alignSelf: 'start' }} onSubmit={submitRule} data-track-form="new-rule" aria-labelledby="rule-form-title">
          <h3 id="rule-form-title" className="section-title" style={{ marginBottom: '0.75rem' }}>
            {editRule ? 'Modifica regola' : 'Nuova regola'}
          </h3>
          <div className="form-group">
            <label htmlFor="rule-keyword">Parola chiave</label>
            <input id="rule-keyword" required value={ruleForm.keyword} onChange={e => setRuleForm(f => ({ ...f, keyword: e.target.value }))} placeholder="es. amazon" />
          </div>
          <div className="form-group">
            <label htmlFor="rule-category">Categoria</label>
            <select id="rule-category" value={ruleForm.category_name} onChange={e => setRuleForm(f => ({ ...f, category_name: e.target.value }))}>
              {categories.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="rule-field">Dove cercare</label>
            <select id="rule-field" value={ruleForm.match_field} onChange={e => setRuleForm(f => ({ ...f, match_field: e.target.value }))}>
              {FIELDS.map(f => <option key={f} value={f}>{FIELD_LABELS[f]}</option>)}
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="rule-priority">Priorità</label>
            <input id="rule-priority" type="number" min={0} inputMode="numeric" aria-describedby="rule-priority-hint"
              value={ruleForm.priority} onChange={e => setRuleForm(f => ({ ...f, priority: Number(e.target.value) }))} />
            <p id="rule-priority-hint" className="field-hint">Più alta vince quando due regole corrispondono.</p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <button className="btn btn-primary btn-sm" type="submit" disabled={saving || !ruleForm.keyword.trim()} data-track="rules.create">
              {editRule ? 'Aggiorna' : 'Crea regola'}
            </button>
            {editRule && <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setEditRule(null); setRuleForm(EMPTY_RULE) }}>Annulla</button>}
          </div>
        </form>
      </div>
    </div>
  )
}
