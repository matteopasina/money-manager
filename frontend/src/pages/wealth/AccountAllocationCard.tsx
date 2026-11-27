import { Link } from 'react-router-dom'
import MoneyChart from '../../components/MoneyChart'
import type { BalanceRow } from '../../api/client'
import { buildAccountAllocation } from '../dashboard/data'
import { fmt } from '../../utils/money'
import { formatDateLabel } from '../../utils/date'

export default function AccountAllocationCard({ balances, currency, asOf }: { balances: BalanceRow[]; currency: string; asOf: string }) {
  const accounts = buildAccountAllocation(balances, asOf)
  const positive = accounts.filter(account => account.amount > 0)
  const hasNegative = accounts.some(account => account.amount < 0)
  return <section className="card" aria-labelledby="account-allocation-heading">
    <div className="dashboard-section-header"><div>
      <h2 id="account-allocation-heading">Il peso di ogni conto</h2>
      <p>Ultimo saldo di ciascun conto · {currency}</p>
    </div><Link className="btn-link" to="/wealth/accounts">Gestisci →</Link></div>
    {accounts.length ? <>
      {hasNegative && <p className="dashboard-chart-note">Le percentuali e l’anello si riferiscono ai saldi positivi. I saldi negativi sono elencati separatamente e riducono il patrimonio netto.</p>}
      <div className="account-allocation-grid">
        {positive.length > 0 ? <div role="img" aria-label="Composizione percentuale del patrimonio per conto; importi e percentuali nell’elenco">
          <MoneyChart data={[{
            type: 'pie', hole: 0.65, sort: false,
            labels: positive.map(account => account.name), values: positive.map(account => account.amount),
            marker: { colors: positive.map(account => account.color) },
            textinfo: 'percent', textposition: 'inside',
            hovertemplate: '%{label}<br>%{value:,.2f} ' + currency + '<br>%{percent}<extra></extra>',
          }]} layout={{ showlegend: false, margin: { t: 12, b: 12, l: 12, r: 12 } }} style={{ height: 300 }} />
        </div> : <p className="dashboard-empty">Nessun saldo positivo da rappresentare.</p>}
        <ul className="allocation-list">
          {accounts.map(account => <li key={account.id}>
            <span className="allocation-dot" style={{ background: account.color }} aria-hidden="true" />
            <div><strong>{account.name}</strong><small>Saldo del {formatDateLabel(account.date, { withYear: true })}</small></div>
            <div className="allocation-amount"><strong>{fmt(account.amount, currency)}</strong><small>{account.amount < 0 ? 'Saldo negativo' : `${account.percent.toLocaleString('it-IT', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`}</small></div>
          </li>)}
        </ul>
      </div>
    </> : <p className="dashboard-empty">Aggiungi un saldo per vedere il peso dei tuoi conti.</p>}
  </section>
}
