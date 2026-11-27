import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ArrowRight, Sparkles, Send, Trash2 } from 'lucide-react'
import { api, type AssistantCleanup, type AssistantReview, type ChatMessage } from '../api/client'
import { fmt, fmtAmount } from '../utils/money'
import { formatMonthLabel } from '../utils/date'
import { renderMessageMarkdown } from '../utils/messageMarkdown'

async function fetchPageContext(pathname: string): Promise<string> {
  const parts: string[] = [`Page: ${pathname}`]
  try {
    const [accounts, txns, budgets] = await Promise.all([
      api.accounts.list(false),
      api.transactions.list({}),
      api.budgets.list().catch(() => null),
    ])
    if (accounts.length) {
      parts.push('Accounts:\n' + accounts.map(a =>
        `  - ${a.name} (${a.currency}, ${a.account_type}, ${a.active ? 'active' : 'inactive'})`
      ).join('\n'))
    }
    const recent = txns.slice(0, 30)
    if (recent.length) {
      parts.push('Recent transactions (latest 30):\n' + recent.map(t =>
        `  - ${t.date} | ${t.account} | ${t.description} | ${t.amount} ${t.category ? `[${t.category}]` : ''}`
      ).join('\n'))
    }
    if (budgets) {
      parts.push(`Budgets: ${budgets.totals.spent} spent, ${budgets.totals.remaining} remaining, currency ${budgets.currency}`)
    }
  } catch { /* keep the helper usable even if context fetching fails */ }
  return parts.join('\n\n')
}

function promptGroups() {
  return [
    {
      label: 'Riepilogo',
      prompts: [
        'Fammi un breve riepilogo della mia situazione finanziaria',
        'Che cosa è cambiato di recente?',
        'Che cosa merita attenzione questa settimana?',
      ],
    },
    {
      label: 'Spese',
      prompts: [
        'Riepiloga le spese per categoria di questo mese',
        'Trova gli abbonamenti ricorrenti',
        'Mostra i movimenti da classificare',
      ],
    },
    {
      label: 'Pianificazione',
      prompts: [
        'Controlla i rischi nei miei budget',
        'Spiega il mio percorso verso l’indipendenza finanziaria',
        'Ho liquidità sufficiente?',
      ],
    },
  ]
}

export default function FinancialHelper() {
  const location = useLocation()
  const navigate = useNavigate()
  const routeState = location.state as { prompt?: string; sourcePath?: string } | null
  const initialPrompt = routeState?.prompt ?? ''
  const initialSourcePath = routeState?.sourcePath ?? location.pathname
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [apiHistory, setApiHistory] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [model, setModel] = useState('')
  const [tab, setTab] = useState<'chat' | 'review' | 'cleanup'>('review')
  const [review, setReview] = useState<AssistantReview | null>(null)
  const [cleanup, setCleanup] = useState<AssistantCleanup | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [cleanupError, setCleanupError] = useState<string | null>(null)
  const [analysisLoading, setAnalysisLoading] = useState(true)
  const sentInitial = useRef(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const groups = useMemo(() => promptGroups(), [])

  useEffect(() => {
    api.settings.all().then(s => setModel(s.llm_model || '')).catch(() => {})
    Promise.all([
      api.assistant.review()
        .then(setReview)
        .catch((e: unknown) => setReviewError(e instanceof Error ? e.message : String(e))),
      api.assistant.cleanup()
        .then(setCleanup)
        .catch((e: unknown) => setCleanupError(e instanceof Error ? e.message : String(e))),
    ]).finally(() => setAnalysisLoading(false))
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading])

  const sendQuestion = useCallback(async (question: string, contextPath = location.pathname) => {
    const q = question.trim()
    if (!q || loading || !model) return
    setTab('chat')
    setInput('')
    const userMsg: ChatMessage = { role: 'user', content: q }
    const newDisplay = [...messages, userMsg]
    const newHistory = [...apiHistory, userMsg]
    setMessages(newDisplay)
    setApiHistory(newHistory)
    setLoading(true)
    try {
      const page_context = await fetchPageContext(contextPath)
      const res = await api.chat({ messages: newHistory, model, page_context })
      setMessages([...newDisplay, { role: 'assistant', content: res.reply }])
      setApiHistory(res.messages)
    } catch (e: unknown) {
      const err = e instanceof Error ? e.message : String(e)
      setMessages([...newDisplay, { role: 'assistant', content: `Error: ${err}` }])
    } finally {
      setLoading(false)
    }
  }, [apiHistory, loading, location.pathname, messages, model])

  useEffect(() => {
    if (!initialPrompt || sentInitial.current) return
    setTab('chat')
    if (!model) {
      setInput(initialPrompt)
      return
    }
    sentInitial.current = true
    void sendQuestion(initialPrompt, initialSourcePath)
    navigate(location.pathname, { replace: true })
  }, [model, initialPrompt, initialSourcePath, navigate, location.pathname, sendQuestion])

  function clear() {
    setMessages([])
    setApiHistory([])
  }

  const empty = messages.length === 0 && !loading

  // Same money format as the rest of the app (was 'EUR 2,650' here only).
  const money = (value: number) => fmt(value, review?.currency ?? cleanup?.currency ?? 'EUR')

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Assistente</h1>
          <p>Fai chiarezza sulle spese, controlla i dati ed esplora i tuoi piani.</p>
        </div>
        {tab === 'chat' && <button className="btn btn-secondary" data-track="assistant.clear" onClick={clear} disabled={!messages.length && !apiHistory.length}>
          <Trash2 size={15} aria-hidden="true" /> Svuota chat
        </button>}
      </div>

      <div className="helper-tabs" role="group" aria-label="Sezioni dell’assistente">
        {[
          ['review', 'Riepilogo'],
          ['cleanup', 'Riordina movimenti'],
          ['chat', 'Chat'],
        ].map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={tab === value ? 'active' : ''}
            aria-pressed={tab === value}
            data-track="assistant.tab"
            onClick={() => setTab(value as typeof tab)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className={`helper-shell${tab === 'chat' ? '' : ' full'}`}>
        {tab === 'chat' && (
          <aside className="helper-rail">
            <div className="helper-rail-head">
              <Sparkles size={18} />
              <div>
                <div className="helper-rail-title">Da dove iniziamo</div>
                <div className="helper-rail-sub">Scegli una domanda da approfondire.</div>
              </div>
            </div>

            {!model && (
              <div className="helper-notice">
                Nessun modello configurato. <Link to="/settings/preferences">Sceglilo nelle Preferenze →</Link>
              </div>
            )}

            {groups.map(group => (
              <div key={group.label} className="helper-prompt-group">
                <div className="helper-prompt-label">{group.label}</div>
                {group.prompts.map(prompt => (
                  <button
                    key={prompt}
                    className="helper-prompt"
                    onClick={() => sendQuestion(prompt)}
                    disabled={loading || !model}
                  >
                    <span>{prompt}</span>
                    <ArrowRight size={13} />
                  </button>
                ))}
              </div>
            ))}
          </aside>
        )}

        {tab === 'review' && (
          <section className="helper-chat">
            <div className="helper-messages">
              {analysisLoading && <div className="helper-empty"><span className="spinner" /></div>}
              {!analysisLoading && reviewError && (
                <div className="helper-empty">
                  <Sparkles size={22} />
                  <div className="helper-empty-title">Riepilogo non disponibile.</div>
                  <div className="helper-empty-copy">{reviewError}</div>
                </div>
              )}
              {!analysisLoading && !review && !reviewError && (
                <div className="helper-empty">
                  <Sparkles size={22} />
                  <div className="helper-empty-title">Il tuo riepilogo apparirà qui.</div>
                  <div className="helper-empty-copy">Aggiungi movimenti e saldi per ottenere un riepilogo mensile.</div>
                </div>
              )}
              {!analysisLoading && review && (
                <div className="helper-analysis">
                  <div className="helper-analysis-header">
                    <div>
                      <div className="helper-kicker">Riepilogo mensile</div>
                      <h2>{/^\d{4}-\d{2}$/.test(review.period) ? formatMonthLabel(review.period, { withYear: true }) : review.period}</h2>
                    </div>
                    <span>{review.guardrail}</span>
                  </div>

                  <div className="helper-metric-grid">
                    <div><span>Entrate</span><strong>{money(review.summary.income)}</strong></div>
                    <div><span>Spese</span><strong>{money(review.summary.spending)}</strong></div>
                    <div><span>Saldo dei movimenti</span><strong>{money(review.summary.net_cash_flow)}</strong></div>
                    <div><span>Tasso di risparmio</span><strong>{review.summary.savings_rate === null ? '—' : `${review.summary.savings_rate}%`}</strong></div>
                  </div>

                  <div className="helper-section-grid">
                    {review.sections.map(section => (
                      <div key={section.title} className={`helper-analysis-card ${section.severity}`}>
                        <div className="helper-analysis-title">{section.title}</div>
                        <p>{section.body}</p>
                        {section.actions.slice(0, 2).map(action => (
                          <button key={action.label} className="btn-link" onClick={() => sendQuestion(action.label)}>
                            {action.label} →
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>

                  <div className="helper-two-col">
                    <div className="helper-table-card">
                      <div className="helper-analysis-title">Categorie principali</div>
                      {review.top_categories.map(row => (
                        <div key={row.category} className="helper-row">
                          <span>{row.category}</span>
                          <strong>{money(row.spent)}</strong>
                        </div>
                      ))}
                    </div>
                    <div className="helper-table-card">
                      <div className="helper-analysis-title">Cosa è cambiato rispetto al mese scorso</div>
                      {review.category_changes.slice(0, 5).map(row => (
                        <div key={row.category} className="helper-row">
                          <span>{row.category}</span>
                          <strong>{row.change >= 0 ? '+' : ''}{money(row.change)}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </section>
        )}

        {tab === 'cleanup' && (
          <section className="helper-chat">
            <div className="helper-messages">
              {analysisLoading && <div className="helper-empty"><span className="spinner" /></div>}
              {!analysisLoading && cleanupError && (
                <div className="helper-empty">
                  <Sparkles size={22} />
                  <div className="helper-empty-title">Riordino non disponibile.</div>
                  <div className="helper-empty-copy">{cleanupError}</div>
                </div>
              )}
              {!analysisLoading && !cleanup && !cleanupError && (
                <div className="helper-empty">
                  <Sparkles size={22} />
                  <div className="helper-empty-title">Nessun dato da riordinare.</div>
                  <div className="helper-empty-copy">Impossibile caricare i movimenti da controllare.</div>
                </div>
              )}
              {!analysisLoading && cleanup && (
                <div className="helper-analysis">
                  <div className="helper-analysis-header">
                    <div>
                      <div className="helper-kicker">Movimenti da controllare</div>
                      <h2>{cleanup.total} movimenti</h2>
                      {cleanup.sampled !== undefined && cleanup.sampled < cleanup.total && (
                        <p>Mostriamo {cleanup.sampled} movimenti recenti.</p>
                      )}
                    </div>
                    <button className="btn btn-secondary btn-sm" onClick={() => sendQuestion('Help me clean up uncategorized transactions.')}>
                      Chiedi a Fuoco
                    </button>
                  </div>

                  {cleanup.groups.length === 0 ? (
                    <div className="helper-empty">
                      <Sparkles size={22} />
                      <div className="helper-empty-title">Tutto in ordine.</div>
                    </div>
                  ) : (
                    <div className="helper-cleanup-list">
                      {cleanup.groups.map(group => (
                        <div key={group.merchant} className="helper-cleanup-card">
                          <div>
                            <div className="helper-analysis-title">{group.merchant}</div>
                            <p>{group.count} transaction{group.count === 1 ? '' : 's'} · {money(group.total_spend)}</p>
                            {group.suggested_category && <span className="badge">Suggerita: {group.suggested_category}</span>}
                          </div>
                          <div className="helper-evidence-list">
                            {group.evidence.slice(0, 3).map(tx => (
                              <div key={tx.id} className="helper-row">
                                <span>{tx.date} · {tx.description}</span>
                                <strong>{fmtAmount(tx.amount)}</strong>
                              </div>
                            ))}
                          </div>
                          {group.actions.map(action => (
                            <button key={action.label} className="btn-link" onClick={() => sendQuestion(`${action.label}. Show me the evidence before I apply it.`)}>
                              {action.label} →
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {tab === 'chat' && (
          <section className="helper-chat">
          <div className="helper-messages">
            {empty && (
              <div className="helper-empty">
                <Sparkles size={22} />
                <div className="helper-empty-title">Da dove iniziamo?</div>
                <div className="helper-empty-copy">
                  Possiamo ragionare insieme su conti, saldi, budget e movimenti.
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={i} className={`helper-message ${m.role}`}>
                {renderMessageMarkdown(m.content)}
              </div>
            ))}
            {loading && (
              <div className="helper-message assistant">
                <span className="spinner" style={{ width: 15, height: 15 }} />
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          <form className="helper-composer" data-track-form="assistant-chat" onSubmit={e => { e.preventDefault(); void sendQuestion(input) }}>
            <label htmlFor="assistant-input" className="sr-only">Domanda per l’assistente</label>
            <input
              id="assistant-input"
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder={model ? 'Chiedi qualcosa sui tuoi soldi…' : 'Configura prima un modello nelle Preferenze'}
              disabled={loading || !model}
            />
            <button className="btn btn-primary" type="submit" data-track="assistant.send" disabled={loading || !model || !input.trim()}>
              <Send size={15} aria-hidden="true" /> Invia
            </button>
          </form>
        </section>
        )}
      </div>
    </div>
  )
}
