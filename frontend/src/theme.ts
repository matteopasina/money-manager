import { createContext } from 'react'

export type VisualStyle = 'editorial' | 'arcade' | 'synthwave' | 'candy' | 'pop' | 'forest'

export interface VisualStyleInfo {
  value: VisualStyle
  label: string
  description: string
  /** Google Fonts families loaded only while the theme is active (system fallbacks otherwise). */
  fonts?: string
}

// Order = order in the picker. Token values live in styles/tokens.css,
// styles/arcade.css and styles/themes.css; themeContrast.test.ts checks them.
export const VISUAL_STYLES: VisualStyleInfo[] = [
  { value: 'editorial', label: 'Editoriale', description: 'Caldo e minimale' },
  { value: 'arcade', label: 'Arcade', description: 'Pixel e atmosfera anni ’80' },
  { value: 'synthwave', label: 'Synthwave', description: 'Neon e vetro su indaco', fonts: 'Outfit:wght@500;600;700' },
  { value: 'candy', label: 'Caramella', description: 'Pastelli morbidi e rotondi', fonts: 'Varela+Round&family=Nunito+Sans:opsz,wght@6..12,400;6..12,600;6..12,700' },
  { value: 'pop', label: 'Pop', description: 'Colori pieni, bordi decisi', fonts: 'Outfit:wght@600;700;800&family=Work+Sans:wght@400;500;600;700' },
  { value: 'forest', label: 'Bosco', description: 'Verdi naturali e luce calda', fonts: 'Lora:wght@500;600&family=Raleway:wght@400;500;600;700' },
]

export function isVisualStyle(value: unknown): value is VisualStyle {
  return VISUAL_STYLES.some(s => s.value === value)
}

export type ThemeMode = 'light' | 'dark' | 'system'

export interface ThemeContextValue {
  mode: ThemeMode
  setMode: (m: ThemeMode) => void
  isDark: boolean
  visualStyle: VisualStyle
  setVisualStyle: (style: VisualStyle) => void
}

export const ThemeContext = createContext<ThemeContextValue>({
  mode: 'light',
  setMode: () => {},
  isDark: false,
  visualStyle: 'editorial',
  setVisualStyle: () => {},
})
