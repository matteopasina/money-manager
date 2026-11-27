import type { BankLinkStatus } from '../../api/client'

export default function BankConsentStatus({ link, onRefresh }: { link: BankLinkStatus; onRefresh: () => void }) {
  if (link.status === 'not_connected') return null
  const expiry = link.valid_until ? new Date(link.valid_until) : null
  return (
    <div className="bank-consent-status" role="status">
      <div>
        {link.status === 'active' && (expiry && Number.isFinite(expiry.getTime())
          ? `Autorizzazione della banca valida fino al ${expiry.toLocaleDateString('it-IT')}.`
          : 'L’autorizzazione della banca è attiva.')}
        {link.status === 'checking' && 'Verifica dell’autorizzazione…'}
        {link.status === 'expired' && 'L’autorizzazione è scaduta. Ricollega per rinnovare l’accesso.'}
        {link.status === 'unknown' && 'Impossibile verificare l’autorizzazione. Non significa che sia scaduta.'}
        {link.message && <div className="bank-consent-detail">{link.message}</div>}
      </div>
      <button className="btn btn-secondary btn-sm" onClick={onRefresh} disabled={link.status === 'checking'}>Verifica collegamento</button>
    </div>
  )
}
