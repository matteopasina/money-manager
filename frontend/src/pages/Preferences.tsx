import { useEffect, useState } from 'react'
import { api, SECRET_MASK } from '../api/client'
import LoadingSpinner from '../components/LoadingSpinner'
import Alert from '../components/Alert'
import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { Link } from 'react-router-dom'
import { VISUAL_STYLES, type ThemeMode, type VisualStyle } from '../theme'
import { useTheme } from '../useTheme'
import { setUsageEnabled } from '../usage/tracker'

const MODEL_PRESETS = [
  {
    group: 'Anthropic Claude',
    models: [
      { label: 'Claude Fable 5',        value: 'claude-fable-5' },
      { label: 'Claude Opus 4.8',       value: 'claude-opus-4-8' },
      { label: 'Claude Sonnet 5',       value: 'claude-sonnet-5' },
      { label: 'Claude Haiku 4.5',      value: 'claude-haiku-4-5-20251001' },
    ],
  },
  {
    group: 'Google Gemini',
    models: [
      { label: 'Gemini 3.5 Flash',            value: 'gemini/gemini-3.5-flash' },
      { label: 'Gemini 3.1 Pro Preview',      value: 'gemini/gemini-3.1-pro-preview' },
      { label: 'Gemini 3.1 Flash-Lite',       value: 'gemini/gemini-3.1-flash-lite' },
      { label: 'Gemini 3 Flash Preview',      value: 'gemini/gemini-3-flash-preview' },
      { label: 'Gemini 2.5 Pro',              value: 'gemini/gemini-2.5-pro' },
      { label: 'Gemini 2.5 Flash',            value: 'gemini/gemini-2.5-flash' },
    ],
  },
  {
    group: 'OpenAI',
    models: [
      { label: 'GPT-6 Luna',    value: 'gpt-6-luna' },
      { label: 'GPT-5.6 Luna',  value: 'gpt-5.6-luna' },
      { label: 'GPT-5.5',       value: 'gpt-5.5' },
      { label: 'GPT-5.4',       value: 'gpt-5.4' },
      { label: 'GPT-5.4 Mini',  value: 'gpt-5.4-mini' },
      { label: 'GPT-5.4 Nano',  value: 'gpt-5.4-nano' },
    ],
  },
  {
    group: 'Open Source (via Groq)',
    models: [
      { label: 'GPT-OSS 120B',      value: 'groq/openai/gpt-oss-120b' },
      { label: 'GPT-OSS 20B',       value: 'groq/openai/gpt-oss-20b' },
      { label: 'Llama 3.3 70B',     value: 'groq/llama-3.3-70b-versatile' },
      { label: 'Llama 3.1 8B',      value: 'groq/llama-3.1-8b-instant' },
      { label: 'Qwen3 32B',         value: 'groq/qwen/qwen3-32b' },
    ],
  },
  {
    group: 'Open Source (via Ollama — local)',
    models: [
      { label: 'GPT-OSS 20B',       value: 'ollama/gpt-oss:20b' },
      { label: 'Qwen3 32B',         value: 'ollama/qwen3:32b' },
      { label: 'Llama 3.3 70B',     value: 'ollama/llama3.3:70b' },
      { label: 'DeepSeek R1 32B',   value: 'ollama/deepseek-r1:32b' },
    ],
  },
]

const MODE_OPTIONS: { value: ThemeMode; label: string; desc: string; Icon: typeof Sun }[] = [
  { value: 'light', label: 'Chiaro', desc: 'Sempre chiaro', Icon: Sun },
  { value: 'dark', label: 'Scuro', desc: 'Sempre scuro', Icon: Moon },
  { value: 'system', label: 'Sistema', desc: 'Segui il dispositivo', Icon: Monitor },
]

/** A miniature of the app drawn with the theme's own tokens: the wrapper's
 *  data-ui-style/data-theme attributes rebind every CSS variable inside it. */
function ThemePreview({ style, dark }: { style: VisualStyle; dark: boolean }) {
  return <div className="theme-preview" data-ui-style={style} data-theme={dark ? 'dark' : 'light'} aria-hidden="true">
    <div className="theme-preview-nav"><i /><i /><i /><i /></div>
    <div className="theme-preview-body">
      <div className="theme-preview-hero">€ 59.280<small>+ € 236</small></div>
      <div className="theme-preview-card"><span className="gain">+ 2.650</span><span className="loss">− 1.970</span></div>
      <div className="theme-preview-card theme-preview-bars">{[1, 2, 3, 4, 5].map(n => <i key={n} style={{ height: `${6 + n * 2.4}px`, background: `var(--series-${n})` }} />)}</div>
    </div>
  </div>
}

export default function Preferences({ embedded = false }: { embedded?: boolean }) {
  const Heading = embedded ? 'h2' : 'h1'
  const [loading, setLoading] = useState(true)
  const [model, setModel]     = useState('')
  const [apiKey, setApiKey]   = useState('')          // write-only: blank unless replacing
  const [apiKeySaved, setApiKeySaved] = useState(false) // a key is stored server-side
  const [usageOn, setUsageOn] = useState(true)
  const [saving, setSaving]   = useState(false)
  const [msg, setMsg]         = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const { mode, setMode, visualStyle, setVisualStyle, isDark } = useTheme()

  useEffect(() => {
    api.settings.all().then(s => {
      setModel(s.llm_model || '')
      // Secrets come back masked; the input stays blank and typing replaces the stored key.
      setApiKeySaved(s.llm_api_key === SECRET_MASK)
      setUsageOn(s.usage_tracking_enabled !== 'false')
    }).catch((e: unknown) => {
      setMsg({ type: 'error', text: `Impossibile caricare le impostazioni: ${e instanceof Error ? e.message : String(e)}` })
    }).finally(() => setLoading(false))
  }, [])

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setMsg(null)
    try {
      const writes = [api.settings.set('llm_model', model.trim())]
      // Write-only secret: only send when the user typed a new one
      if (apiKey.trim()) writes.push(api.settings.set('llm_api_key', apiKey.trim()))
      await Promise.all(writes)
      if (apiKey.trim()) { setApiKeySaved(true); setApiKey('') }
      setMsg({ type: 'success', text: 'Impostazioni salvate.' })
    } catch (e: unknown) {
      setMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setSaving(false)
    }
  }

  async function toggleUsage() {
    const next = !usageOn
    setUsageOn(next)
    setUsageEnabled(next)
    try {
      await api.settings.set('usage_tracking_enabled', next ? 'true' : 'false')
    } catch (e: unknown) {
      setUsageOn(!next); setUsageEnabled(!next)
      setMsg({ type: 'error', text: `Impossibile salvare: ${e instanceof Error ? e.message : String(e)}` })
    }
  }

  if (loading) return <LoadingSpinner />

  return (
    <div>
      {!embedded && <div className="page-header"><div><Heading>Preferenze</Heading><p>Aspetto, privacy e assistente</p></div></div>}

      {msg && <Alert type={msg.type} onClose={() => setMsg(null)}>{msg.text}</Alert>}

      <section className="card settings-card" aria-labelledby="appearance-title">
        <h2 id="appearance-title">Aspetto</h2>
        <p>I temi cambiano solo colori, caratteri e forme: dati e funzioni restano gli stessi. Tutti rispettano il contrasto WCAG AA.</p>
        <fieldset>
          <legend>Tema</legend>
          <div className="theme-grid" role="radiogroup" aria-label="Tema">
            {VISUAL_STYLES.map(style => <button key={style.value} type="button" role="radio" data-track="preferences.theme"
              aria-checked={visualStyle === style.value} className="theme-option" onClick={() => setVisualStyle(style.value)}>
              <ThemePreview style={style.value} dark={isDark} />
              <span className="theme-option-name">{style.label}{visualStyle === style.value && <Check className="theme-check" size={18} aria-hidden="true" />}</span>
              <span className="theme-option-desc">{style.description}</span>
            </button>)}
          </div>
        </fieldset>
        <fieldset>
          <legend>Luminosità</legend>
          <div className="mode-options" role="radiogroup" aria-label="Luminosità">
            {MODE_OPTIONS.map(({ value, label, desc, Icon }) => <button key={value} type="button" role="radio" data-track="preferences.mode"
              aria-checked={mode === value} className="mode-option" onClick={() => setMode(value)}>
              <Icon size={20} aria-hidden="true" /><span>{label}</span><small>{desc}</small>
            </button>)}
          </div>
        </fieldset>
      </section>

      <section className="card settings-card" aria-labelledby="privacy-title">
        <h2 id="privacy-title">Dati di utilizzo</h2>
        <div className="toggle-row">
          <div>
            <strong id="usage-toggle-label">Registra come uso Fuoco</strong>
            <p>Pagine visitate, tempo, azioni principali, moduli lasciati a metà ed errori. Restano in questo computer: nessun importo, descrizione, nome di conto o testo che scrivi. Cancellati dopo 180 giorni.</p>
          </div>
          <div className="switch-wrap"><button type="button" role="switch" className="switch" aria-labelledby="usage-toggle-label"
            aria-checked={usageOn} data-track="usage.toggle" onClick={toggleUsage} /></div>
        </div>
        <Link className="link-action" to="/settings/usage">Vedi o cancella i dati di utilizzo →</Link>
      </section>

      <form className="card settings-card" aria-labelledby="assistant-title" onSubmit={save} data-track-form="assistant-settings">
        <h2 id="assistant-title">Assistente</h2>
        <p>Il modello che risponde nella chat. La chiave resta sul server.</p>
        <div className="model-presets">
          {MODEL_PRESETS.map(group => (
            <div key={group.group} role="group" aria-labelledby={`preset-${group.group}`}>
              <h3 id={`preset-${group.group}`} style={{ width: '100%' }}>{group.group}</h3>
              {group.models.map(m => (
                <button key={m.value} type="button" className="btn btn-secondary btn-sm" aria-pressed={model === m.value} onClick={() => setModel(m.value)}>
                  {m.label}
                </button>
              ))}
            </div>
          ))}
        </div>

        <div className="form-group">
          <label htmlFor="llm-model">Nome del modello</label>
          <input id="llm-model" value={model} onChange={e => setModel(e.target.value)} placeholder="es. gemini/gemini-2.5-flash" aria-describedby="llm-model-hint" />
          <p id="llm-model-hint" className="field-hint">Scegli un modello suggerito o scrivi il nome completo.</p>
        </div>

        <div className="form-group">
          <label htmlFor="llm-key">Chiave API</label>
          <input id="llm-key" type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} aria-describedby="llm-key-hint"
            placeholder={apiKeySaved ? '•••••••• salvata — scrivine una nuova per sostituirla' : 'sk-… o la chiave del tuo provider'} autoComplete="new-password" />
          <p id="llm-key-hint" className="field-hint">Cifrata e conservata sul server; non torna mai al browser. Con Ollama lascia il campo vuoto.</p>
        </div>

        <button className="btn btn-primary" type="submit" disabled={saving} data-track="preferences.save-assistant">
          {saving ? 'Salvataggio…' : 'Salva'}
        </button>
      </form>
    </div>
  )
}
