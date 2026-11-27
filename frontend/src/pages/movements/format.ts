import type { MovementLevel } from '../../api/client'

export const CAR = 'IN_PASSENGER_VEHICLE'
export const CAR_TOOLTIP = 'Include anche taxi, Uber e passaggi: i km in auto sono una sovrastima di quelli fatti con la tua auto.'
export const SPEND_NOTE = 'Stima per giorno: ogni spesa è assegnata al luogo dove hai passato più tempo quel giorno, non al negozio.'

const MODE_LABELS: Record<string, string> = {
  IN_PASSENGER_VEHICLE: 'Auto',
  WALKING: 'A piedi',
  RUNNING: 'Corsa',
  CYCLING: 'Bici',
  MOTORCYCLING: 'Moto',
  IN_BUS: 'Bus',
  IN_TRAIN: 'Treno',
  IN_SUBWAY: 'Metro',
  IN_TRAM: 'Tram',
  FLYING: 'Aereo',
  IN_FERRY: 'Traghetto',
  SAILING: 'Barca a vela',
  SKIING: 'Sci',
  UNKNOWN_ACTIVITY_TYPE: 'Sconosciuto',
}

const MODE_COLORS: Record<string, string> = {
  IN_PASSENGER_VEHICLE: '#C2562A',
  FLYING: '#5B6FA8',
  IN_TRAIN: '#3F7A55',
  IN_BUS: '#B8842B',
  IN_SUBWAY: '#8C5A9A',
  IN_TRAM: '#A07A3C',
  WALKING: '#7A8C6B',
  CYCLING: '#4E8C8C',
  IN_FERRY: '#3D7FA6',
}

export function modeLabel(mode: string) {
  return MODE_LABELS[mode] ?? mode.toLowerCase().replace(/_/g, ' ')
}

export function modeColor(mode: string) {
  return MODE_COLORS[mode] ?? '#8A7864'
}

export const LEVEL_LABELS: Record<MovementLevel, string> = {
  country: 'Paese', region: 'Regione', city: 'Città', place: 'Luogo',
}

const SEMANTIC_LABELS: Record<string, string> = {
  HOME: 'Casa', INFERRED_HOME: 'Casa (dedotta)', WORK: 'Lavoro', INFERRED_WORK: 'Lavoro (dedotto)',
  SEARCHED_ADDRESS: 'Indirizzo cercato', ALIASED_LOCATION: 'Luogo salvato', UNKNOWN: 'Luogo',
}

export function semanticLabel(type: string) {
  return SEMANTIC_LABELS[type] ?? type.toLowerCase().replace(/_/g, ' ')
}

export function formatDuration(seconds: number) {
  if (seconds >= 2 * 86400) return `${Math.round(seconds / 86400)} giorni`
  if (seconds >= 3600) return `${Math.round(seconds / 3600)} h`
  return `${Math.max(1, Math.round(seconds / 60))} min`
}

export function formatKm(km: number) {
  return `${new Intl.NumberFormat('it-IT', { maximumFractionDigits: km < 10 ? 1 : 0 }).format(km)} km`
}

export function formatEur(n: number, decimals = 0) {
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(n)
}

export function formatDate(iso: string | null | undefined) {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function formatMonth(month: string) {
  const [y, m] = month.split('-').map(Number)
  return new Date(y, m - 1, 1).toLocaleDateString('it-IT', { month: 'short', year: 'numeric' })
}

export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` }
}

export function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000)
}

/** Coordinates encoded in a place key ("place:45.123,9.456"). */
export function placeKeyCoords(key: string): [number, number] | null {
  const m = /^place:(-?\d+\.\d+),(-?\d+\.\d+)$/.exec(key)
  return m ? [Number(m[1]), Number(m[2])] : null
}

export function cssVar(name: string, fallback: string) {
  if (typeof window === 'undefined') return fallback
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

export function webglAvailable() {
  try {
    const canvas = document.createElement('canvas')
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'))
  } catch {
    return false
  }
}

/** A deterministic, irregular starfield as an SVG data URI (no external assets). */
export function starfield(count = 260, w = 1200, h = 800, seed = 7) {
  let x = seed
  const rnd = () => ((x = (x * 16807) % 2147483647) - 1) / 2147483646
  const stars = Array.from({ length: count }, () => {
    const r = rnd() < 0.92 ? 0.4 + rnd() * 0.6 : 1 + rnd() * 0.9
    const o = (0.35 + rnd() * 0.65).toFixed(2)
    const tint = rnd() < 0.2 ? '#cfdcff' : rnd() < 0.1 ? '#ffe7c4' : '#ffffff'
    return `<circle cx="${(rnd() * w).toFixed(1)}" cy="${(rnd() * h).toFixed(1)}" r="${r.toFixed(2)}" fill="${tint}" opacity="${o}"/>`
  }).join('')
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'>${stars}</svg>`)}")`
}
