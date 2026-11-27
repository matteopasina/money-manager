import { parseLocalDate } from './date'

export const CHART_PERIODS = [
  { label: '3M', months: 3 }, { label: '6M', months: 6 },
  { label: '1A', months: 12 }, { label: '3A', months: 36 },
  { label: 'Tutto', months: null },
] as const

function shiftMonths(date: string, months: number): string {
  const value = parseLocalDate(date)
  const target = new Date(value.getFullYear(), value.getMonth() + months, 1)
  target.setDate(Math.min(value.getDate(), new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()))
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}-${String(target.getDate()).padStart(2, '0')}`
}

/** Anchor short windows to the last real snapshot, never the projection's end. */
export function chartDateRange(dates: string[], anchor: string, months: number | null, forecast = false): [string, string] | undefined {
  if (!dates.length || !anchor) return undefined
  const sorted = [...dates].sort()
  if (months === null) return [sorted[0], sorted.at(-1)!]
  return [shiftMonths(anchor, -months), forecast ? shiftMonths(anchor, months) : anchor]
}
