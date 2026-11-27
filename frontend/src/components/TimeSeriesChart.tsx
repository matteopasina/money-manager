import { useState } from 'react'
import MoneyChart from './MoneyChart'
import { CHART_PERIODS, chartDateRange } from '../utils/chartRange'

interface Props {
  data: Plotly.Data[]
  dates: string[]
  anchor: string
  forecast?: boolean
  height: number
}

export default function TimeSeriesChart({ data, dates, anchor, forecast = false, height }: Props) {
  const [months, setMonths] = useState<number | null>(null)
  const range = chartDateRange(dates, anchor, months, forecast)
  return <>
    <div className="chart-periods" role="group" aria-label="Periodo del grafico">
      {CHART_PERIODS.map(period => <button key={period.label} type="button"
        className="btn btn-secondary btn-sm" aria-pressed={months === period.months}
        onClick={() => setMonths(period.months)}>{period.label}</button>)}
    </div>
    {forecast && <p className="dashboard-chart-note">{months === null
      ? 'Storico completo e previsione per l’orizzonte selezionato.'
      : `Ultimi ${months} mesi di storico e fino a ${months} mesi di previsione, dall’ultimo saldo registrato.`}</p>}
    <MoneyChart data={data} layout={{
      xaxis: { type: 'date', range, autorange: !range, rangeslider: { visible: false } },
      yaxis: { tickformat: ',.0f' },
    }} style={{ height }} />
  </>
}
