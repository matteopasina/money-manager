// Pure helpers turning aggregated API responses into GeoJSON for MapLibre
// (kept free of map/DOM code so they are unit-testable).
import type { FeatureCollection } from 'geojson'
import type { MovementArc, MovementBubble, MovementMapView, MovementPlace, MovementRoutes, MovementSpend } from '../../api/client'
import { modeColor } from './format'

export type SizeMetric = 'seconds' | 'visits'
type FC = FeatureCollection

const EMPTY: FC = { type: 'FeatureCollection', features: [] }

export function radiusScale(values: number[], minPx = 5, maxPx = 38) {
  const max = Math.max(0, ...values)
  return (v: number) => (max <= 0 ? minPx : minPx + (maxPx - minPx) * Math.sqrt(Math.max(0, v) / max))
}

export function bubblesToGeoJSON(bubbles: MovementBubble[], metric: SizeMetric): FC {
  const located = bubbles.filter(b => b.lat !== null && b.lon !== null && (b.visits > 0 || b.km > 0))
  const r = radiusScale(located.map(b => b[metric]))
  return {
    type: 'FeatureCollection',
    features: located.map(b => ({
      type: 'Feature',
      id: b.key,
      geometry: { type: 'Point', coordinates: [b.lon as number, b.lat as number] },
      properties: { key: b.key, name: b.name, radius: r(b[metric]), visits: b.visits, seconds: b.seconds, km: b.km },
    })),
  }
}

/** Quadratic Bézier between two lon/lat points, bulging sideways, so arcs
 *  read as journeys rather than borders. Crosses the antimeridian the short way. */
export function curvedLine(from: [number, number], to: [number, number], segments = 32, bend = 0.2): [number, number][] {
  const [x0, y0] = from
  let x1 = to[0]
  const y1 = to[1]
  if (x1 - x0 > 180) x1 -= 360
  if (x0 - x1 > 180) x1 += 360
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2
  const dx = x1 - x0, dy = y1 - y0
  const cx = mx - dy * bend, cy = my + dx * bend
  const pts: [number, number][] = []
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const x = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx + t * t * x1
    const y = (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy + t * t * y1
    pts.push([x, Math.max(-85, Math.min(85, y))])
  }
  return pts
}

export function arcsToGeoJSON(arcs: MovementArc[]): FC {
  const maxTrips = Math.max(1, ...arcs.map(a => a.trips))
  return {
    type: 'FeatureCollection',
    features: arcs.map(a => {
      const top = Object.entries(a.modes).sort((x, y) => y[1] - x[1])[0]?.[0] ?? ''
      return {
        type: 'Feature',
        id: a.key,
        geometry: { type: 'LineString', coordinates: curvedLine(a.from, a.to) },
        properties: {
          key: a.key, trips: a.trips, km: a.km, label: `${a.from_name || '?'} ↔ ${a.to_name || '?'}`,
          width: 1.2 + 6 * Math.sqrt(a.trips / maxTrips), color: modeColor(top),
        },
      }
    }),
  }
}

export function spendingToGeoJSON(spending: MovementSpend[] | undefined, category: string | null | undefined): FC {
  if (!spending?.length) return EMPTY
  const rows = spending
    .filter(s => s.lat !== null && s.lon !== null)
    .map(s => ({ ...s, value: category ? s.by_category[category] ?? 0 : s.amount }))
    .filter(s => s.value > 0)
  const r = radiusScale(rows.map(s => s.value), 4, 30)
  return {
    type: 'FeatureCollection',
    features: rows.map(s => ({
      type: 'Feature',
      id: `spend-${s.key}`,
      geometry: { type: 'Point', coordinates: [s.lon as number, s.lat as number] },
      properties: { key: s.key, name: s.name, amount: s.value, radius: r(s.value), color: s.color, category: category || s.top_category },
    })),
  }
}

export function placesToGeoJSON(places: MovementPlace[] | undefined, metric: SizeMetric): FC {
  if (!places?.length) return EMPTY
  const r = radiusScale(places.map(p => p[metric]), 4, 18)
  return {
    type: 'FeatureCollection',
    features: places.map(p => ({
      type: 'Feature',
      id: p.key,
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { key: p.key, radius: r(p[metric]), label: p.label ?? '', labelled: p.label ? 1 : 0, visits: p.visits, seconds: p.seconds },
    })),
  }
}

export function heatToGeoJSON(heat: MovementMapView['heat']): FC {
  if (!heat?.length) return EMPTY
  const max = Math.max(...heat.map(h => h.w), 1)
  return {
    type: 'FeatureCollection',
    features: heat.map(h => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [h.lon, h.lat] },
      properties: { w: Math.sqrt(h.w / max) },
    })),
  }
}

export function routesToGeoJSON(routes: MovementRoutes | null | undefined): FC {
  if (!routes?.lines.length) return EMPTY
  return {
    type: 'FeatureCollection',
    features: routes.lines.map((l, i) => ({
      type: 'Feature',
      id: i,
      geometry: { type: 'LineString', coordinates: l.coords },
      properties: { mode: l.mode, color: modeColor(l.mode), km: l.km, date: l.date },
    })),
  }
}

export function polygonToGeoJSON(points: [number, number][]): FC {
  if (points.length < 2) return EMPTY
  const closed = [...points, points[0]]
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [closed] }, properties: {} }],
  }
}

/** Target zoom when flying to a group, one semantic level deeper. */
export function flyZoomFor(key: string) {
  if (key.startsWith('country:')) return 4.6
  if (key.startsWith('region:')) return 7
  if (key.startsWith('city:')) return 10.5
  if (key.startsWith('place:')) return 14
  if (key.startsWith('cell:')) {
    const lvl = key.split(':')[1]
    return { country: 4.6, region: 7, city: 10.5, place: 14 }[lvl] ?? 6
  }
  return 6
}

/** Rectangle polygon from two lon/lat corners. */
export function boxPolygon(a: [number, number], b: [number, number]): [number, number][] {
  return [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]]
}

export function closePolygon(points: [number, number][]): [number, number][] {
  if (!points.length) return points
  const [f, l] = [points[0], points[points.length - 1]]
  return f[0] === l[0] && f[1] === l[1] ? points : [...points, f]
}
