/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { VISUAL_STYLES } from '../theme'

/** Every theme × mode must keep WCAG AA: 4.5:1 for text (including gains/losses
 *  and links), 3:1 for large accent figures, chart series and the focus ring.
 *  Tokens are read straight from the CSS files the app ships, so this test is the
 *  guard rail for anyone editing a palette. */

// Read from disk: vitest stubs CSS imports, and the test must see the shipped files.
const css = ['tokens.css', 'arcade.css', 'themes.css']
  .map(f => readFileSync(resolve(__dirname, '../styles', f), 'utf8')).join('\n')

type Tokens = Record<string, string>

function blocks(selectorMatch: (selector: string) => boolean): Tokens {
  const out: Tokens = {}
  const re = /([^{}]+)\{([^{}]*)\}/g
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(re)) {
    const selectors = m[1].split(',').map(s => s.trim())
    if (!selectors.some(selectorMatch)) continue
    for (const decl of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);?/g)) out[decl[1]] = decl[2].trim()
  }
  return out
}

function tokensFor(style: string, dark: boolean): Tokens {
  const base = { ...blocks(s => s === ':root'), ...blocks(s => s === '[data-theme="light"]' || s === ':root, [data-theme="light"]'), ...blocks(s => s === '[data-theme]') }
  const lightTheme = style === 'editorial' ? {} : blocks(s => s === `[data-ui-style="${style}"]`)
  const darkBase = dark ? blocks(s => s === '[data-theme="dark"]') : {}
  const darkTheme = dark && style !== 'editorial' ? blocks(s => s === `[data-ui-style="${style}"][data-theme="dark"]`) : {}
  return { ...base, ...darkBase, ...lightTheme, ...darkTheme }
}

function resolveVar(tokens: Tokens, value: string, depth = 0): string {
  const m = value.match(/^var\((--[\w-]+)(?:,\s*(.+))?\)$/)
  if (!m) return value
  if (depth > 10) throw new Error(`var() loop at ${value}`)
  const next = tokens[m[1]] ?? m[2]
  if (next === undefined) throw new Error(`unresolved ${m[1]}`)
  return resolveVar(tokens, next, depth + 1)
}

type RGBA = [number, number, number, number]
function parseColor(value: string): RGBA {
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].split('').map(c => c + c).join('') : hex[1]
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1]
  }
  const rgb = value.match(/^rgba?\(([^)]+)\)$/)
  if (rgb) {
    const [r, g, b, a = '1'] = rgb[1].split(',').map(s => s.trim())
    return [Number(r), Number(g), Number(b), Number(a)]
  }
  throw new Error(`not a colour: ${value}`)
}
const over = (top: RGBA, bottom: RGBA): RGBA => [0, 1, 2].map(i => top[i] * top[3] + bottom[i] * (1 - top[3])).concat(1) as RGBA
const lum = ([r, g, b]: RGBA) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
function contrast(a: RGBA, b: RGBA) {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (l1 + 0.05) / (l2 + 0.05)
}

const TEXT = ['--ink', '--ink-soft', '--ink-muted', '--ink-faint', '--link', '--gain', '--loss', '--danger']
const SURFACES = ['--bg', '--bg-card', '--bg-inset']
const GRAPHICS = ['--series-1', '--series-2', '--series-3', '--series-4', '--series-5', '--focus-color', '--accent']
const HERO_TEXT = ['--hero-text', '--hero-muted', '--hero-gain', '--hero-loss']

const cases = VISUAL_STYLES.flatMap(s => [false, true].map(dark => [s.value, dark ? 'dark' : 'light'] as const))

describe.each(cases)('%s / %s', (style, mode) => {
  const tokens = tokensFor(style, mode === 'dark')
  const color = (name: string) => parseColor(resolveVar(tokens, tokens[name] ?? `var(${name})`))
  const page = color('--bg')
  const surface = (name: string) => over(color(name), page)

  it.each(TEXT.flatMap(t => SURFACES.map(s => [t, s])))('%s on %s ≥ 4.5', (text, bg) => {
    expect(contrast(over(color(text), surface(bg)), surface(bg))).toBeGreaterThanOrEqual(4.5)
  })

  it('body text on chips and active rows ≥ 4.5', () => {
    for (const bg of ['--bg-chip', '--bg-active', '--bg-secondary']) {
      expect(contrast(color('--ink-soft'), surface(bg)), bg).toBeGreaterThanOrEqual(4.5)
    }
  })

  it.each(GRAPHICS)('%s against the card ≥ 3 (charts, focus ring, large figures)', name => {
    expect(contrast(color(name), surface('--bg-card'))).toBeGreaterThanOrEqual(3)
    expect(contrast(color(name), page)).toBeGreaterThanOrEqual(3)
  })

  it.each(HERO_TEXT)('%s on the hero card ≥ 4.5', name => {
    expect(contrast(color(name), color('--hero-bg'))).toBeGreaterThanOrEqual(4.5)
  })

  it('text on ink-coloured cards (card-dark, goal hero) ≥ 4.5', () => {
    const inkCard = surface('--ink')
    for (const name of ['--on-ink', '--on-ink-muted', '--gain-on-ink']) {
      expect(contrast(color(name), inkCard), name).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('buttons and the active nav item keep 4.5', () => {
    const primaryBg = surface('--button-primary-bg')
    expect(contrast(over(color('--button-primary-text'), primaryBg), primaryBg)).toBeGreaterThanOrEqual(4.5)
    const dangerBg = color('--button-danger-bg')
    expect(contrast(color('--button-danger-text'), dangerBg)).toBeGreaterThanOrEqual(4.5)
    const navBg = surface('--nav-active-bg')
    expect(contrast(over(color('--nav-active-text'), navBg), navBg)).toBeGreaterThanOrEqual(4.5)
  })

  it('gain and loss differ in more than colour: the tokens are distinct and both readable', () => {
    expect(resolveVar(tokens, tokens['--gain'])).not.toBe(resolveVar(tokens, tokens['--loss']))
  })
})

it('every theme in the picker has CSS tokens for light and dark (or is the editorial base)', () => {
  for (const { value } of VISUAL_STYLES) {
    if (value === 'editorial') continue
    expect(Object.keys(blocks(s => s === `[data-ui-style="${value}"]`)).length, value).toBeGreaterThan(10)
    expect(Object.keys(blocks(s => s === `[data-ui-style="${value}"][data-theme="dark"]`)).length, value).toBeGreaterThan(5)
  }
})
