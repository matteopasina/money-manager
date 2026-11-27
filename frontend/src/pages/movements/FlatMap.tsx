// Fallback when WebGL is unavailable: a static equirectangular SVG with the
// same aggregated bubbles and arcs, drawn from the local country borders.
import type { FeatureCollection } from 'geojson'
import { useMemo } from 'react'
import type { MovementMapView } from '../../api/client'
import { curvedLine, radiusScale, type SizeMetric } from './mapData'

const W = 1000, H = 500
const x = (lon: number) => ((lon + 180) / 360) * W
const y = (lat: number) => ((90 - lat) / 180) * H

function ringPath(ring: number[][]) {
  return ring.map(([lon, lat], i) => `${i ? 'L' : 'M'}${x(lon).toFixed(1)},${y(lat).toFixed(1)}`).join('') + 'Z'
}

interface Props {
  data: MovementMapView | null
  countries: FeatureCollection | null
  sizeMetric: SizeMetric
  selectedKey: string | null
  onSelectGroup: (key: string, lon: number, lat: number) => void
  onSelectArc: (key: string) => void
}

export default function FlatMap({ data, countries, sizeMetric, selectedKey, onSelectGroup, onSelectArc }: Props) {
  const borders = useMemo(() => (countries?.features ?? []).map(f => {
    const g = f.geometry
    const polys = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : []
    return polys.map(p => ringPath(p[0])).join('')
  }), [countries])
  const bubbles = (data?.bubbles ?? []).filter(b => b.lat !== null && b.lon !== null)
  const r = radiusScale(bubbles.map(b => b[sizeMetric]), 3, 26)
  return (
    <svg className="flat-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Mappa piatta dei tuoi spostamenti">
      <rect width={W} height={H} className="flat-map-sea" />
      {borders.map((d, i) => <path key={i} d={d} className="flat-map-land" />)}
      {(data?.arcs ?? []).map(a => (
        <polyline key={a.key} className="flat-map-arc" points={curvedLine(a.from, a.to).map(([lo, la]) => `${x(lo)},${y(la)}`).join(' ')}
          onClick={() => onSelectArc(a.key)}><title>{`${a.from_name} ↔ ${a.to_name}: ${a.trips} viaggi`}</title></polyline>
      ))}
      {bubbles.map(b => (
        <circle key={b.key} cx={x(b.lon as number)} cy={y(b.lat as number)} r={r(b[sizeMetric])}
          className={`flat-map-bubble${selectedKey === b.key ? ' selected' : ''}`}
          role="button" aria-label={b.name || 'Zona'} tabIndex={0}
          onClick={() => onSelectGroup(b.key, b.lon as number, b.lat as number)}
          onKeyDown={e => { if (e.key === 'Enter') onSelectGroup(b.key, b.lon as number, b.lat as number) }}>
          <title>{`${b.name || 'Zona'}: ${b.visits} visite`}</title>
        </circle>
      ))}
    </svg>
  )
}
