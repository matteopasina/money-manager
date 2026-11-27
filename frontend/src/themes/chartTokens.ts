import { useMemo } from 'react'
import { useTheme } from '../useTheme'

/** Colours and fonts for Plotly/MapLibre, read from the active theme's CSS tokens
 *  so charts follow every theme without per-theme code. Fallbacks are the
 *  editorial light values (used in tests, where no stylesheet is loaded). */
export interface ChartTokens {
  ink: string; inkSoft: string; inkFaint: string; border: string; borderSoft: string
  card: string; bg: string; accent: string; gain: string; loss: string; amber: string
  series: string[]; fontBody: string; fontData: string
}

const FALLBACK: ChartTokens = {
  ink: '#172C26', inkSoft: '#544B3D', inkFaint: '#716653', border: '#E2D8C5', borderSoft: '#E7DECC',
  card: '#FBF8F1', bg: '#F4F1E8', accent: '#D45B24', gain: '#3F7A55', loss: '#B03F29', amber: '#B8842B',
  series: ['#C45C2A', '#3F7A55', '#6E5A3E', '#8E7448', '#B5683A'],
  fontBody: "'Hanken Grotesk', -apple-system, sans-serif", fontData: "'Hanken Grotesk', -apple-system, sans-serif",
}

export function readChartTokens(): ChartTokens {
  const css = typeof window === 'undefined' ? null : getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string) => {
    const value = css?.getPropertyValue(name).trim()
    return value ? value : fallback
  }
  // Translucent card colours (glass themes) would tint chart backgrounds oddly: use the page colour.
  const card = v('--bg-card', FALLBACK.card)
  return {
    ink: v('--ink', FALLBACK.ink), inkSoft: v('--ink-soft', FALLBACK.inkSoft), inkFaint: v('--ink-faint', FALLBACK.inkFaint),
    border: v('--border', FALLBACK.border), borderSoft: v('--border-soft', FALLBACK.borderSoft),
    card: card.startsWith('rgba') ? v('--bg', FALLBACK.bg) : card, bg: v('--bg', FALLBACK.bg),
    accent: v('--accent', FALLBACK.accent), gain: v('--gain', FALLBACK.gain), loss: v('--loss', FALLBACK.loss),
    amber: v('--accent-amber', FALLBACK.amber),
    series: [1, 2, 3, 4, 5].map((n, i) => v(`--series-${n}`, FALLBACK.series[i])),
    fontBody: v('--font-body', FALLBACK.fontBody), fontData: v('--font-data', FALLBACK.fontData),
  }
}

export function useChartTokens(): ChartTokens {
  const { visualStyle, isDark } = useTheme()
  // Re-read whenever the theme changes; the attributes are already applied by ThemeProvider.
  return useMemo(() => ({ ...readChartTokens(), key: `${visualStyle}/${isDark}` }), [visualStyle, isDark])
}
