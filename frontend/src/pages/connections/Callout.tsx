export default function Callout({ children, type = 'warn' }: { children: React.ReactNode; type?: 'warn' | 'info' }) {
  return (
    <div role="note" style={{
      background: type === 'warn' ? 'var(--tint-accent)' : 'var(--bg-inset)',
      border: `1px solid ${type === 'warn' ? 'var(--accent)' : 'var(--border)'}`,
      borderRadius: 'var(--radius-input)', padding: '0.6rem 0.8rem',
      fontSize: '13px', marginTop: '0.75rem', lineHeight: 1.5, color: 'var(--ink-soft)',
    }}>
      {children}
    </div>
  )
}
