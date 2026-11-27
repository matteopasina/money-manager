import { useMemo } from 'react'
import { useChartTokens } from '../../themes/chartTokens'
import MoneyChart from '../../components/MoneyChart'
import { monthlyNetCashFlow, expectedMonthCashFlow } from '../../utils/cashFlow'
import { fmt } from '../../utils/money'
import { formatMonthLabel } from '../../utils/date'
import type { Category, TransactionRow } from '../../api/client'

interface Props {
  transactions: TransactionRow[]
  categories: Category[]
  currency: string
  month: string
  asOf: string
}

export default function NetCashFlowChartCard({ transactions, categories, currency, month, asOf }: Props) {
  const chartTokens = useChartTokens()
  const points = useMemo(() => monthlyNetCashFlow(transactions, categories, asOf, month), [transactions, categories, asOf, month])
  const forecast = useMemo(() => month === asOf.slice(0, 7) ? expectedMonthCashFlow(transactions, categories, asOf) : null, [transactions, categories, asOf, month])
  return <section className="card" aria-labelledby="net-cash-flow-heading">
    <div className="dashboard-section-header">
      <div>
        <h2 id="net-cash-flow-heading">Saldo mensile dei movimenti</h2>
        <p>Entrate meno spese · {currency} · fino a 12 mesi, fino a {formatMonthLabel(month, { withYear: true })}</p>
      </div>
    </div>
    {forecast && <p>Finora: <strong>{fmt(forecast.actual, currency)}</strong> · Previsto a fine mese: <strong>{fmt(forecast.expected, currency)}</strong></p>}
    {points.length ? <MoneyChart data={[{
      type: 'bar', name: 'Registrato',
      x: points.map(p => `${p.month}-01`), y: points.map(p => p.net),
      marker: { color: points.map(p => p.net >= 0 ? chartTokens.gain : chartTokens.loss) },
      customdata: points.map(p => [p.income, p.spending]),
      hovertemplate: `%{x|%b %Y}<br>Saldo: %{y:,.2f} ${currency}<br>Entrate: %{customdata[0]:,.2f} ${currency}<br>Spese: %{customdata[1]:,.2f} ${currency}<extra></extra>`,
    }, ...(forecast ? [{
      type: 'bar' as const, name: 'Previsto a fine mese',
      x: [`${month}-01`], y: [forecast.expected],
      marker: { color: chartTokens.amber, pattern: { shape: '/' as const } },
      hovertemplate: `%{x|%b %Y}<br>Previsto: %{y:,.2f} ${currency}<extra>Stima</extra>`,
    }] : [])]} layout={{
      margin: { t: 12, b: forecast ? 80 : 42, l: 65, r: 12 },
      xaxis: { type: 'date', tickformat: '%b\n%Y', dtick: 'M1' },
      yaxis: { tickformat: ',.0f', zeroline: true, zerolinewidth: 2, rangemode: 'tozero' },
      bargap: 0.35,
      barmode: 'group', showlegend: !!forecast,
      legend: { y: -0.22 },
    }} style={{ height: forecast ? 350 : 300 }} /> : <p className="dashboard-empty">No transactions recorded for this period.</p>}
    {forecast && <details><summary>How the month-end estimate is calculated</summary><p className="dashboard-chart-note">
      Recorded net cash flow {fmt(forecast.actual, currency)} + outstanding salary {fmt(forecast.expectedSalary, currency)} − remaining spending {fmt(forecast.remainingSpending, currency)}.
      {' '}{forecast.salaryReceived ? 'Salary already received; no second salary added.' : `Salary expected on the 27th; median of ${forecast.salarySamples} recent completed months.`}
      {' '}Remaining spending is recurring charges not yet paid this month ({fmt(forecast.recurringDue, currency)}) plus average daily non-recurring spending over {forecast.spendingSamples} recent months for the days left in the month.
      {' '}Likely month-end range: {fmt(forecast.expectedLow, currency)} to {fmt(forecast.expectedHigh, currency)}. Other future income is excluded. This is an estimate, not a recorded balance.
    </p></details>}
    {month === asOf.slice(0, 7) && !forecast && <p className="dashboard-chart-note">Month-end estimate needs at least two recent months of recorded activity and identifiable salary payments.</p>}
    <p className="dashboard-chart-note">Green: surplus · Red: deficit. Transfers and investment trades excluded. Months without recorded activity show zero; the current month is incomplete.</p>
  </section>
}
