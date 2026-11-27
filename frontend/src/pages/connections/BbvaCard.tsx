import { useState } from 'react'
import { api, type Account } from '../../api/client'
import ProviderCard from './ProviderCard'
import BankConsentStatus from './BankConsentStatus'
import { bankStatusLabel, useBankStatus } from './useBankStatus'
import { BBVALogo } from './logos'
import { BBVA_GUIDE_STEPS } from './guides'

interface Props {
  accounts: Account[]
  initial: { aspspName: string; aspspCountry: string; accountId: number | '' }
  connected: boolean
  ebAccounts: { uid: string; name: string; currency: string }[]
  ebAppId: string
  setEbAppId: (v: string) => void
  ebPrivateKey: string
  setEbPrivateKey: (v: string) => void
  ebKeySaved: boolean
  saveEbCredentials: () => Promise<boolean>
  onMsg: (msg: { type: 'success' | 'error'; text: string }) => void
}

export default function BbvaCard({
  accounts, initial, connected, ebAccounts, ebAppId, setEbAppId, ebPrivateKey, setEbPrivateKey, ebKeySaved,
  saveEbCredentials, onMsg,
}: Props) {
  const { link, refresh } = useBankStatus('bbva', connected)
  const [accountId, setAccountId]         = useState<number | ''>(initial.accountId)
  const [aspspName, setAspspName]         = useState(initial.aspspName)
  const [aspspCountry, setAspspCountry]   = useState(initial.aspspCountry)
  const [lookupCountry, setLookupCountry] = useState('IT')
  const [aspspOptions, setAspspOptions]   = useState<{ name: string; country: string }[]>([])
  const [saving, setSaving]         = useState(false)
  const [lookingUp, setLookingUp]   = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [syncing, setSyncing]       = useState<'transactions' | 'balances' | null>(null)
  const [guideOpen, setGuideOpen]   = useState(() => !connected)

  async function lookup() {
    setLookingUp(true)
    try {
      // Persist credentials first — the lookup calls Enable Banking, which needs them server-side.
      if (!(await saveEbCredentials())) return
      const list = await api.bbva.aspsps(lookupCountry)
      setAspspOptions(list)
      if (list.length === 0) {
        onMsg({ type: 'error', text: `No BBVA entry found for country ${lookupCountry}. Try a different country code.` })
      }
    } catch (e: unknown) {
      onMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setLookingUp(false)
    }
  }

  async function persistSettings() {
    if (!accountId || !aspspName.trim() || !aspspCountry.trim()) {
      onMsg({ type: 'error', text: 'Scegli prima la banca e il conto di destinazione.' })
      return false
    }
    if (!(await saveEbCredentials())) return false
    await Promise.all([
      api.settings.set('bbva_eb_aspsp_name', aspspName.trim()),
      api.settings.set('bbva_eb_aspsp_country', aspspCountry.trim()),
      api.settings.set('bbva_account_id', String(accountId)),
    ])
    return true
  }

  async function saveSettings() {
    setSaving(true)
    try {
      if (!(await persistSettings())) return
      onMsg({ type: 'success', text: 'Impostazioni BBVA salvate.' })
    } catch (e: unknown) {
      onMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setSaving(false)
    }
  }

  async function connect() {
    setConnecting(true)
    try {
      if (!(await persistSettings())) return
      const res = await api.bbva.connect(`${window.location.origin}/connections`)
      window.location.assign(res.url)
    } catch (e: unknown) {
      onMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setConnecting(false)
    }
  }

  async function sync(type: 'transactions' | 'balances') {
    if (!accountId) return onMsg({ type: 'error', text: 'Scegli prima un conto.' })
    setSyncing(type)
    try {
      const res = type === 'transactions'
        ? await api.bbva.syncTransactions(accountId as number)
        : await api.bbva.syncBalances(accountId as number)
      onMsg({ type: 'success', text: `BBVA sync done: ${res.inserted} imported, ${res.skipped} skipped.` })
    } catch (e: unknown) {
      onMsg({ type: 'error', text: e instanceof Error ? e.message : String(e) })
    } finally {
      setSyncing(null)
    }
  }

  return (
    <ProviderCard
      logo={<BBVALogo />}
      name="BBVA"
      description="Importa movimenti e saldo tramite l’API open banking di Enable Banking."
      connected={link.status === 'active'}
      statusLabel={bankStatusLabel(link.status)}
      guideOpen={guideOpen}
      onToggleGuide={() => setGuideOpen(o => !o)}
      guideSteps={BBVA_GUIDE_STEPS}
    >
      <BankConsentStatus link={link} onRefresh={refresh} />
      <div className="form-group">
        <label>Enable Banking Application ID
        <input value={ebAppId} onChange={e => setEbAppId(e.target.value)} placeholder="Your Enable Banking Application ID" /></label>
        <p style={{ fontSize: '0.75rem', color: 'var(--ink-faint)', marginTop: '0.25rem' }}>
          Shared with Revolut — one Enable Banking application connects to both banks.
        </p>
      </div>
      <div className="form-group">
        <label htmlFor="bbva-eb-key">Chiave privata Enable Banking</label>
        <textarea
          id="bbva-eb-key"
          value={ebPrivateKey}
          onChange={e => setEbPrivateKey(e.target.value)}
          placeholder={ebKeySaved
            ? '•••••••• salvata (cifrata) — incolla una nuova chiave per sostituirla'
            : '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'}
          rows={ebKeySaved ? 2 : 4}
          style={{ fontFamily: 'monospace', fontSize: '11.5px' }}
          autoComplete="off"
        />
        <p style={{ fontSize: '0.75rem', color: 'var(--ink-faint)', marginTop: '0.25rem' }}>
          Cifrata e conservata solo sul server: non viene mai inviata al browser.
        </p>
      </div>

      <div className="form-group">
        <label id="bbva-institution-label">Banca</label>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <input
            value={lookupCountry}
            onChange={e => setLookupCountry(e.target.value.toUpperCase())}
            placeholder="Codice paese, es. IT" aria-labelledby="bbva-institution-label"
            style={{ maxWidth: 160 }}
          />
          <button className="btn btn-secondary" onClick={lookup} disabled={lookingUp} style={{ whiteSpace: 'nowrap' }}>
            {lookingUp ? 'Ricerca…' : 'Cerca BBVA'}
          </button>
        </div>
        {aspspOptions.length > 0 && (
          <div style={{ marginTop: '0.5rem', fontSize: '0.8rem', border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
            {aspspOptions.map(opt => (
              <button
                type="button"
                key={`${opt.name}-${opt.country}`}
                style={{ padding: '0.4rem 0.6rem', background: 'var(--bg-card)', color: 'var(--ink)', width: '100%', textAlign: 'left', cursor: 'pointer', borderBottom: '1px solid var(--border)' }}
                onClick={() => { setAspspName(opt.name); setAspspCountry(opt.country); setAspspOptions([]) }}
              >
                <strong>{opt.name}</strong> <span style={{ color: 'var(--ink-faint)' }}>{opt.country}</span>
              </button>
            ))}
          </div>
        )}
        {aspspName && (
          <p style={{ fontSize: '0.78rem', color: 'var(--ink-faint)', marginTop: '0.4rem' }}>
            Selected: <strong>{aspspName}</strong> ({aspspCountry})
          </p>
        )}
      </div>

      <div className="form-group">
        <label>Importa nel conto
        <select value={accountId} onChange={e => setAccountId(Number(e.target.value))}>
          {accounts.map(a => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}
        </select></label>
      </div>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: connected ? '1rem' : 0 }}>
        <button className="btn btn-secondary" onClick={saveSettings} data-track="connections.save" disabled={saving}>
          {saving ? 'Salvataggio…' : 'Salva'}
        </button>
        {!connected && (
          <button className="btn btn-primary" onClick={connect} disabled={connecting}>
            {connecting ? 'Connessione…' : 'Collega BBVA'}
          </button>
        )}
      </div>

      {connected && (
        <div style={{ marginTop: '1rem' }}>
          {ebAccounts.length > 0 && (
            <p style={{ fontSize: '0.8rem', color: 'var(--ink-faint)', marginBottom: '0.75rem' }}>
              Accounts: {ebAccounts.map(a => `${a.name} (${a.currency})`).join(', ')}
            </p>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button className="btn btn-primary" onClick={() => sync('transactions')} disabled={syncing !== null || link.status === 'expired'}>
              {syncing === 'transactions' ? 'Sincronizzazione…' : 'Sincronizza movimenti'}
            </button>
            <button className="btn btn-primary" onClick={() => sync('balances')} disabled={syncing !== null || link.status === 'expired'}>
              {syncing === 'balances' ? 'Sincronizzazione…' : 'Sincronizza saldo'}
            </button>
            <button className="btn btn-secondary" onClick={connect} disabled={connecting}>
              {connecting ? 'Connessione…' : 'Ricollega'}
            </button>
          </div>
        </div>
      )}
    </ProviderCard>
  )
}
