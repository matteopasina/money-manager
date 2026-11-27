import { useState, useEffect, type ReactNode } from 'react'
import { ThemeContext, VISUAL_STYLES, isVisualStyle, type ThemeMode, type VisualStyle } from './theme'

function readStorage(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}
function writeStorage(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* private mode: theme just isn't remembered */ }
}

function applyAttributes(style: VisualStyle, dark: boolean) {
  const root = document.documentElement
  root.dataset.theme = dark ? 'dark' : 'light'
  root.dataset.uiStyle = style
}

/** Theme fonts are fetched only when a theme that needs them is chosen. */
function ensureFonts(style: VisualStyle) {
  const families = VISUAL_STYLES.find(s => s.value === style)?.fonts
  if (!families || document.getElementById(`theme-fonts-${style}`)) return
  const link = document.createElement('link')
  link.id = `theme-fonts-${style}`
  link.rel = 'stylesheet'
  link.href = `https://fonts.googleapis.com/css2?family=${families}&display=swap`
  document.head.appendChild(link)
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const saved = readStorage('theme')
    return saved === 'dark' || saved === 'system' ? saved : 'light'
  })
  const [visualStyle, setVisualStyleState] = useState<VisualStyle>(() => {
    const requested = new URLSearchParams(window.location.search).get('style')
    // ?style= previews a theme for this visit without changing the saved preference.
    if (isVisualStyle(requested)) return requested
    const saved = readStorage('visual-style')
    return isVisualStyle(saved) ? saved : 'editorial'
  })
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia('(prefers-color-scheme: dark)').matches
  )

  const isDark = mode === 'dark' || (mode === 'system' && systemDark)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  // Attributes are also set synchronously in the setters below, so components
  // that read CSS tokens during the next render (charts) see the new values.
  applyAttributes(visualStyle, isDark)
  useEffect(() => { ensureFonts(visualStyle) }, [visualStyle])

  function setVisualStyle(style: VisualStyle) {
    applyAttributes(style, isDark)
    setVisualStyleState(style)
    writeStorage('visual-style', style)
  }

  function setMode(m: ThemeMode) {
    applyAttributes(visualStyle, m === 'dark' || (m === 'system' && systemDark))
    setModeState(m)
    writeStorage('theme', m)
  }

  return <ThemeContext.Provider value={{ mode, setMode, isDark, visualStyle, setVisualStyle }}>{children}</ThemeContext.Provider>
}
