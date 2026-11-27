export interface GuideStep {
  title: string
  body: React.ReactNode
}

interface Props {
  logo: React.ReactNode
  name: string
  description: string
  connected: boolean
  statusLabel?: string
  guideSteps?: GuideStep[]
  guideOpen?: boolean
  onToggleGuide?: () => void
  children: React.ReactNode
}

export default function ProviderCard({
  logo, name, description, connected, statusLabel, guideSteps, guideOpen, onToggleGuide, children,
}: Props) {
  return (
    <section className="card" aria-label={name}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
        <div style={{ flexShrink: 0 }}>{logo}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3 style={{ fontWeight: 700, fontSize: 16, color: 'var(--ink)' }}>{name}</h3>
          <div style={{ fontSize: '13px', color: 'var(--ink-faint)', overflowWrap: 'anywhere' }}>
            {description}
          </div>
        </div>
        <span
          className="badge"
          style={{
            color: 'var(--ink-soft)',
            background: connected ? 'var(--tint-gain)' : 'var(--bg-chip)',
            border: `1px solid ${connected ? 'var(--gain)' : 'var(--border)'}`,
            flexShrink: 0,
          }}
        >
          {statusLabel ?? (connected ? 'Collegato' : 'Non collegato')}
        </span>
      </div>

      {guideSteps && (
        <>
          <button type="button" className="btn-link" style={{ marginBottom: 12, fontSize: 13 }} aria-expanded={!!guideOpen} onClick={onToggleGuide}>
            {guideOpen ? 'Nascondi la guida' : 'Mostra la guida alla configurazione'}
          </button>
          {guideOpen && (
            <div style={{ background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 12, padding: '14px 16px', marginBottom: 16 }}>
              {guideSteps.map((s, i) => (
                <div key={i} style={{ display: 'flex', gap: 11, marginBottom: i < guideSteps.length - 1 ? 12 : 0 }}>
                  <div aria-hidden="true" style={{
                    width: 24, height: 24, borderRadius: '50%',
                    background: 'var(--button-primary-bg)', color: 'var(--button-primary-text)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    fontWeight: 700, fontSize: 12, flexShrink: 0,
                  }}>
                    {i + 1}
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: '13.5px', color: 'var(--ink)', marginBottom: 2 }}><span className="sr-only">Passo {i + 1}: </span>{s.title}</div>
                    <div style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--ink-soft)' }}>{s.body}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {children}
    </section>
  )
}
