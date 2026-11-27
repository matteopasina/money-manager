import createPlotlyComponent from 'react-plotly.js/factory'
import PlotlyBasic from 'plotly.js/dist/plotly-basic.min.js'
import { useEffect, useRef, useState } from 'react'
import { useTheme } from '../useTheme'
import { useChartTokens, type ChartTokens } from '../themes/chartTokens'
// Only the scatter, bar and pie trace families used by this application.
// The CommonJS factory is wrapped once more by Vite in development.
const createPlot = (createPlotlyComponent as unknown as { default?: typeof createPlotlyComponent }).default ?? createPlotlyComponent
const Plot = createPlot(PlotlyBasic)

function layoutFor(t: ChartTokens, isDark: boolean) {
  const tick = { color: t.inkFaint, size: 12, family: t.fontData }
  const axis = { gridcolor: t.borderSoft, linecolor: t.border, zerolinecolor: t.border, tickfont: tick }
  return {
    template: (isDark ? 'plotly_dark' : 'plotly_white') as 'plotly_dark' | 'plotly_white',
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: 'rgba(0,0,0,0)',
    colorway: t.series,
    font: { family: t.fontBody, color: t.inkFaint, size: 12 },
    margin: { t: 36, b: 50, l: 52, r: 0 },
    xaxis: axis,
    yaxis: axis,
    hoverlabel: { bgcolor: t.card, bordercolor: t.border, font: { color: t.ink, family: t.fontBody, size: 13 } },
    legend: {
      bgcolor: 'rgba(0,0,0,0)', bordercolor: t.border, borderwidth: 0,
      orientation: 'h' as const, yanchor: 'top' as const, y: -0.2,
      xanchor: 'left' as const, x: 0,
      font: { color: t.inkSoft, size: 12, family: t.fontBody },
    },
  }
}

interface Props {
  data: Plotly.Data[]
  layout?: Partial<Plotly.Layout>
  style?: React.CSSProperties
  config?: Partial<Plotly.Config>
}

export default function MoneyChart({ data, layout = {}, style, config }: Props) {
  const { isDark } = useTheme()
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState<number>()
  useEffect(() => {
    const element = container.current
    if (!element) return
    // Charts can change size without a window resize, e.g. opening account history.
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.floor(entry.contentRect.width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const tokens = useChartTokens()
  const base = layoutFor(tokens, isDark)
  const merged = {
    ...base,
    ...layout,
    width: layout.width ?? width,
    xaxis: { ...base.xaxis, ...(layout.xaxis as object || {}) },
    // automargin widens the left margin when tick labels (e.g. "1,500,000")
    // don't fit the fixed 52px, instead of clipping them.
    yaxis: { ...base.yaxis, automargin: true, ...(layout.yaxis as object || {}) },
    legend: { ...base.legend, ...(layout.legend as object || {}) },
  }

  return (
    <div ref={container} style={{ width: '100%', minWidth: 0, overflow: 'hidden' }}>
    <Plot
      data={data}
      layout={merged as Partial<Plotly.Layout>}
      style={{ width: '100%', minWidth: 0, ...style }}
      config={{ displayModeBar: false, responsive: true, ...config }}
      useResizeHandler
    />
    </div>
  )
}
