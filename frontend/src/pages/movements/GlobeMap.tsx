import type { FeatureCollection } from 'geojson'
import { useEffect, useLayoutEffect, useRef } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
// The worker is a standalone module; point MapLibre at Vite's copy of it
// (its default import.meta.url lookup breaks after dependency pre-bundling).
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import type { MovementMapView, MovementRoutes } from '../../api/client'
import {
  arcsToGeoJSON, boxPolygon, bubblesToGeoJSON, closePolygon, heatToGeoJSON, placesToGeoJSON,
  polygonToGeoJSON, routesToGeoJSON, spendingToGeoJSON, type SizeMetric,
} from './mapData'
import { cssVar } from './format'

export type Tool = 'pan' | 'box' | 'lasso'
export type Background = 'osm' | 'none'
export type Projection = 'globe' | 'mercator'
export interface LayerToggles { places: boolean; trips: boolean; routes: boolean; spending: boolean }
export interface ViewState { zoom: number; bbox: string }
export interface FlyTarget { lon: number; lat: number; zoom: number; seq: number }

interface Props {
  data: MovementMapView | null
  routes: MovementRoutes | null
  countries: FeatureCollection | null
  layers: LayerToggles
  sizeMetric: SizeMetric
  category: string | null
  projection: Projection
  background: Background
  isDark: boolean
  tool: Tool
  fly: FlyTarget | null
  fit?: { bbox: [number, number, number, number]; seq: number } | null
  highlight: [number, number] | null
  area: [number, number][] | null
  selectedKey: string | null
  onView: (v: ViewState) => void
  onSelectGroup: (key: string, lon: number, lat: number) => void
  onSelectArc: (key: string) => void
  onArea: (polygon: [number, number][]) => void
  onFailure: () => void
}

maplibregl.setWorkerUrl(workerUrl)

const EARTH_TILES = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg'
const EARTH_ATTRIBUTION = 'Immagini: <a href="https://earthdata.nasa.gov/gibs" target="_blank" rel="noreferrer">NASA GIBS</a> Blue Marble'
const OSM_ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'
const SOURCES = ['countries', 'heat', 'routes', 'arcs', 'bubbles', 'spending', 'places', 'selection', 'highlight'] as const
type SourceId = typeof SOURCES[number]

// The globe is "seen from space" in both themes: deep ocean, natural land.
function palette(isDark: boolean) {
  return {
    bg: '#0B2545',
    land: '#2E4A3B',
    border: '#6E8B79',
    ink: cssVar('--ink', isDark ? '#EDE5D5' : '#2B2519'),
    accent: cssVar('--accent', '#C2562A'),
    gain: cssVar('--gain', '#3F7A55'),
    card: cssVar('--bg-card', isDark ? '#242019' : '#FBF7EF'),
  }
}

function setData(map: maplibregl.Map, id: SourceId, data: FeatureCollection) {
  const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined
  src?.setData(data)
}

function bboxOf(map: maplibregl.Map) {
  const b = map.getBounds()
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map(n => n.toFixed(3)).join(',')
}

// Push the current props into the map's sources (and labelled-place markers).
const MARKERS = new WeakMap<maplibregl.Map, maplibregl.Marker[]>()

function syncMap(map: maplibregl.Map, p: Props, drawingNow: boolean) {
  const d = p.data
  setData(map, 'bubbles', p.layers.places && d && d.level !== 'place' ? bubblesToGeoJSON(d.bubbles, p.sizeMetric) : { type: 'FeatureCollection', features: [] })
  setData(map, 'arcs', p.layers.trips && d ? arcsToGeoJSON(d.arcs) : { type: 'FeatureCollection', features: [] })
  setData(map, 'places', p.layers.places && d ? placesToGeoJSON(d.places, p.sizeMetric) : { type: 'FeatureCollection', features: [] })
  setData(map, 'heat', p.layers.places && d ? heatToGeoJSON(d.heat) : { type: 'FeatureCollection', features: [] })
  setData(map, 'spending', p.layers.spending && d ? spendingToGeoJSON(d.spending, p.category) : { type: 'FeatureCollection', features: [] })
  setData(map, 'routes', p.layers.routes ? routesToGeoJSON(p.routes) : { type: 'FeatureCollection', features: [] })
  if (!drawingNow) setData(map, 'selection', polygonToGeoJSON(p.area ?? []))
  setData(map, 'highlight', p.highlight
    ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: p.highlight }, properties: {} }] }
    : { type: 'FeatureCollection', features: [] })

  // Labelled places get an HTML marker (no glyph server: everything stays local).
  MARKERS.get(map)?.forEach(m => m.remove())
  MARKERS.set(map, (p.layers.places ? d?.places ?? [] : []).filter(pl => pl.label).slice(0, 60).map(pl => {
    const el = document.createElement('div')
    el.className = 'globe-place-label'
    el.textContent = pl.label
    return new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -10] }).setLngLat([pl.lon, pl.lat]).addTo(map)
  }))
}


export default function GlobeMap(props: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<maplibregl.Map | null>(null)
  const ready = useRef(false)
  const propsRef = useRef(props)
  useLayoutEffect(() => { propsRef.current = props })
  const drawing = useRef<{ start: [number, number] | null; points: [number, number][] }>({ start: null, points: [] })

  // ── create once ──
  useEffect(() => {
    if (!container.current) return
    let map: maplibregl.Map
    const pal = palette(propsRef.current.isDark)
    try {
      map = new maplibregl.Map({
        container: container.current,
        style: {
          version: 8,
          sources: {},
          layers: [{ id: 'background', type: 'background', paint: { 'background-color': pal.bg } }],
          projection: { type: propsRef.current.projection },
        },
        center: [10, 35],
        zoom: 1.4,
        attributionControl: { compact: true },
        renderWorldCopies: false,
      })
    } catch {
      propsRef.current.onFailure()
      return
    }
    mapRef.current = map
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
    map.on('error', (e: { error?: { message?: string } }) => {
      // Never log the event payload: tile URLs reveal the viewed area.
      if (/webgl/i.test(e.error?.message ?? '')) propsRef.current.onFailure()
    })

    map.on('load', () => {
      for (const id of SOURCES) map.addSource(id, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addLayer({ id: 'countries-fill', type: 'fill', source: 'countries', paint: { 'fill-color': pal.land, 'fill-opacity': 1 } })
      map.addLayer({ id: 'countries-line', type: 'line', source: 'countries', paint: { 'line-color': pal.border, 'line-width': 0.6 } })
      map.addLayer({
        id: 'heat', type: 'heatmap', source: 'heat', maxzoom: 17,
        paint: {
          'heatmap-weight': ['get', 'w'],
          'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 9, 0.8, 15, 2],
          'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 9, 12, 15, 30],
          'heatmap-opacity': 0.75,
          'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'],
            0, 'rgba(0,0,0,0)', 0.2, 'rgba(212,162,76,0.45)', 0.5, 'rgba(201,123,74,0.7)', 0.8, 'rgba(194,86,42,0.85)', 1, 'rgba(140,40,20,0.95)'],
        },
      })
      map.addLayer({ id: 'routes', type: 'line', source: 'routes', layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 2.6, 'line-opacity': 0.95 } })
      map.addLayer({
        id: 'arcs', type: 'line', source: 'arcs', layout: { 'line-cap': 'round' },
        paint: { 'line-color': '#FFD9A8', 'line-width': ['get', 'width'], 'line-opacity': 0.7, 'line-blur': 0.6 },
      })
      map.addLayer({
        id: 'bubbles', type: 'circle', source: 'bubbles',
        paint: {
          'circle-radius': ['get', 'radius'], 'circle-color': '#FF9A5A', 'circle-opacity': 0.5,
          'circle-stroke-color': '#FFE3C7', 'circle-stroke-width': ['case', ['boolean', ['feature-state', 'selected'], false], 3, 1.2],
        },
      })
      map.addLayer({
        id: 'spending', type: 'circle', source: 'spending',
        paint: { 'circle-radius': ['get', 'radius'], 'circle-color': ['get', 'color'], 'circle-opacity': 0.6, 'circle-stroke-color': pal.card, 'circle-stroke-width': 1 },
      })
      map.addLayer({
        id: 'places', type: 'circle', source: 'places',
        paint: {
          'circle-radius': ['get', 'radius'], 'circle-color': ['case', ['==', ['get', 'labelled'], 1], pal.gain, pal.accent],
          'circle-opacity': 0.85, 'circle-stroke-color': pal.card, 'circle-stroke-width': 1.5,
        },
      })
      map.addLayer({ id: 'selection-fill', type: 'fill', source: 'selection', paint: { 'fill-color': pal.accent, 'fill-opacity': 0.12 } })
      map.addLayer({ id: 'selection-line', type: 'line', source: 'selection', paint: { 'line-color': pal.accent, 'line-width': 2, 'line-dasharray': [2, 1] } })
      map.addLayer({
        id: 'highlight', type: 'circle', source: 'highlight',
        paint: { 'circle-radius': 14, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': pal.ink, 'circle-stroke-width': 3 },
      })

      const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'globe-popup', offset: 10 })
      for (const layer of ['bubbles', 'places', 'spending', 'arcs']) {
        map.on('mouseenter', layer, () => { map.getCanvas().style.cursor = propsRef.current.tool === 'pan' ? 'pointer' : 'crosshair' })
        map.on('mouseleave', layer, () => { map.getCanvas().style.cursor = ''; popup.remove() })
        map.on('mousemove', layer, e => {
          const p = e.features?.[0]?.properties
          if (!p) return
          const text = layer === 'arcs' ? `${p.label} · ${p.trips} viaggi`
            : layer === 'spending' ? `${p.name || 'Zona'} · ${Math.round(p.amount)} € (${p.category})`
              : layer === 'places' ? (p.label || `${p.visits} visite`) : `${p.name || 'Zona'} · ${p.visits} visite`
          popup.setLngLat(e.lngLat).setText(text).addTo(map)
        })
      }
      map.on('click', e => {
        if (propsRef.current.tool !== 'pan') return
        const hit = map.queryRenderedFeatures(e.point, { layers: ['places', 'bubbles', 'spending', 'arcs'].filter(l => map.getLayer(l)) })[0]
        if (!hit) return
        const key = String(hit.properties?.key ?? '')
        if (hit.layer.id === 'arcs') propsRef.current.onSelectArc(key)
        else if (hit.geometry.type === 'Point') {
          const [lon, lat] = hit.geometry.coordinates as [number, number]
          propsRef.current.onSelectGroup(key, lon, lat)
        }
      })
      map.on('moveend', () => propsRef.current.onView({ zoom: map.getZoom(), bbox: bboxOf(map) }))
      ready.current = true
      syncMap(map, propsRef.current, false)
      propsRef.current.onView({ zoom: map.getZoom(), bbox: bboxOf(map) })
    })

    return () => {
      ready.current = false
      MARKERS.get(map)?.forEach(m => m.remove())
      map.remove()
      mapRef.current = null
    }
  }, [])

  const { data, routes, layers, sizeMetric, category, area, highlight } = props
  useEffect(() => {
    if (mapRef.current && ready.current) syncMap(mapRef.current, propsRef.current, !!drawing.current.start)
  }, [data, routes, layers, sizeMetric, category, area, highlight])

  // Selected bubble outline.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready.current || !props.selectedKey) return
    try { map.setFeatureState({ source: 'bubbles', id: props.selectedKey }, { selected: true }) } catch { /* not rendered */ }
    const key = props.selectedKey
    return () => { try { map.setFeatureState({ source: 'bubbles', id: key }, { selected: false }) } catch { /* removed */ } }
  }, [props.selectedKey, props.data])

  // Background: NASA Blue Marble from afar, OSM streets close up. Both are
  // added only in this mode, so "senza sfondo" makes no external requests.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const apply = () => {
      const pal = palette(props.isDark)
      map.setPaintProperty('background', 'background-color', pal.bg)
      map.setSky({
        'sky-color': '#000814', 'horizon-color': '#4F8FD6', 'fog-color': '#1D3F6E',
        'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.6,
        'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 1, 7, 0],
      })
      if (map.getLayer('countries-fill')) {
        map.setPaintProperty('countries-fill', 'fill-color', pal.land)
        map.setPaintProperty('countries-line', 'line-color', pal.border)
        setData(map, 'countries', props.background === 'none' && props.countries ? props.countries : { type: 'FeatureCollection', features: [] })
      }
      const below = map.getLayer('countries-fill') ? 'countries-fill' : undefined
      if (props.background === 'osm') {
        if (!map.getSource('earth')) {
          map.addSource('earth', { type: 'raster', tiles: [EARTH_TILES], tileSize: 256, maxzoom: 8, attribution: EARTH_ATTRIBUTION })
          map.addLayer({ id: 'earth', type: 'raster', source: 'earth', maxzoom: 8,
            paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5, 1, 7, 0], 'raster-fade-duration': 200 } }, below)
        }
        if (!map.getSource('osm')) {
          map.addSource('osm', {
            type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19,
            attribution: OSM_ATTRIBUTION,
          })
          map.addLayer({ id: 'osm', type: 'raster', source: 'osm', minzoom: 5,
            paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0, 7, 1] } }, below)
        }
        const dark = props.isDark
        map.setPaintProperty('osm', 'raster-brightness-min', dark ? 0.9 : 0)
        map.setPaintProperty('osm', 'raster-brightness-max', dark ? 0.08 : 1)
        map.setPaintProperty('osm', 'raster-saturation', dark ? -0.75 : -0.35)
        map.setPaintProperty('osm', 'raster-contrast', dark ? 0.1 : -0.05)
      } else {
        for (const id of ['osm', 'earth']) {
          if (map.getLayer(id)) map.removeLayer(id)
          if (map.getSource(id)) map.removeSource(id)
        }
      }
    }
    if (ready.current) apply()
    else map.once('load', apply)
  }, [props.background, props.isDark, props.countries])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const apply = () => map.setProjection({ type: props.projection })
    if (ready.current) apply()
    else map.once('load', apply)
  }, [props.projection])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !props.fit) return
    const [w, so, e, n] = props.fit.bbox
    const go = () => map.fitBounds([[w, so], [e, n]], { padding: 60, maxZoom: 9, duration: 1600 })
    if (ready.current) go()
    else map.once('load', go)
  }, [props.fit])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !props.fly) return
    // Non-essential: MapLibre jumps instead of flying when the user prefers reduced motion.
    map.flyTo({ center: [props.fly.lon, props.fly.lat], zoom: props.fly.zoom, speed: 1.2, essential: false })
  }, [props.fly])

  // ── box / lasso selection ──
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const canvas = map.getCanvasContainer()
    if (props.tool === 'pan') {
      map.dragPan.enable()
      map.getCanvas().style.cursor = ''
      return
    }
    map.dragPan.disable()
    map.getCanvas().style.cursor = 'crosshair'
    const at = (ev: MouseEvent): [number, number] => {
      const rect = canvas.getBoundingClientRect()
      const ll = map.unproject([ev.clientX - rect.left, ev.clientY - rect.top])
      return [Number(ll.lng.toFixed(5)), Number(ll.lat.toFixed(5))]
    }
    const draw = (pts: [number, number][]) => ready.current && setData(map, 'selection', polygonToGeoJSON(pts))
    const down = (ev: MouseEvent) => {
      if (ev.button !== 0) return
      ev.preventDefault()
      drawing.current = { start: at(ev), points: [at(ev)] }
    }
    const move = (ev: MouseEvent) => {
      const d = drawing.current
      if (!d.start) return
      if (propsRef.current.tool === 'box') draw(boxPolygon(d.start, at(ev)))
      else {
        d.points.push(at(ev))
        draw(d.points)
      }
    }
    const up = (ev: MouseEvent) => {
      const d = drawing.current
      if (!d.start) return
      const pts = propsRef.current.tool === 'box' ? boxPolygon(d.start, at(ev)) : d.points
      drawing.current = { start: null, points: [] }
      if (pts.length >= 3) propsRef.current.onArea(closePolygon(pts))
    }
    const esc = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        drawing.current = { start: null, points: [] }
        draw([])
      }
    }
    canvas.addEventListener('mousedown', down)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    window.addEventListener('keydown', esc)
    return () => {
      canvas.removeEventListener('mousedown', down)
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      window.removeEventListener('keydown', esc)
    }
  }, [props.tool])

  return <div ref={container} className="globe-canvas" data-testid="globe-map" />
}
