import { APIProvider, Map as GoogleMap, Marker, InfoWindow, useMap } from '@vis.gl/react-google-maps'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  CloudSun,
  Compass,
  Focus,
  Layers,
  LocateFixed,
  MapPin,
  Maximize,
  Minimize,
  Pause,
  Play,
  X,
} from 'lucide-react'
import {
  api,
  num,
  weatherName,
  type Mode,
  type Plan,
  type Point,
  type Route,
  type Sample,
} from './data'
import { bearing, track, type Game } from './game'

type Props = {
  plan: Plan | null
  route?: Route
  mode: Mode
  onPick: (id: string) => void
  game: Game
  adventure: boolean
  location: Point | null
  locate: () => void
  busy: boolean
  previewRequest?: number
  onPreviewEnd?: () => void
}
const center = { lat: 37.785, lng: -122.416 }
const kinds = ['roadmap', 'satellite', 'terrain', 'hybrid'] as const
const airBands = [
  ['#00e400', '0–50', 'Good'],
  ['#ffff00', '51–100', 'Moderate'],
  ['#ff7e00', '101–150', 'Unhealthy for sensitive groups'],
  ['#ff0000', '151–200', 'Unhealthy'],
  ['#8f3f97', '201–300', 'Very unhealthy'],
  ['#7e0023', '301+', 'Hazardous'],
] as const
const symbols: Record<Mode, string> = { cycling: '🚲', running: '🏃', jogging: '🏃', walking: '🚶' }
const previewSpeeds = [0.5, 1, 2, 4]

function routePadding(map: google.maps.Map): google.maps.Padding {
  const canvas = map.getDiv().getBoundingClientRect()
  let left = 42
  let bottom = 45
  for (const panel of document.querySelectorAll('.sidebar:not([hidden]), .adventure-results')) {
    if (document.fullscreenElement && !document.fullscreenElement.contains(panel)) continue
    const rect = panel.getBoundingClientRect()
    if (!rect.width || !rect.height || rect.right <= canvas.left || rect.top >= canvas.bottom) continue
    if (panel.matches('.sidebar') && rect.width < canvas.width / 2 && canvas.width >= 740) {
      left = Math.max(left, rect.right - canvas.left + 24)
    } else if (rect.bottom > canvas.bottom - canvas.height / 3) {
      bottom = Math.max(bottom, canvas.bottom - rect.top + 24)
    }
  }
  return {
    left: Math.min(left, canvas.width * 0.64),
    bottom: Math.min(bottom, canvas.height * 0.7),
    top: Math.min(72, canvas.height * 0.13),
    right: Math.min(58, canvas.width * 0.15),
  }
}

function MapContent({
  plan, route, mode, onPick, game, adventure, location, locate, busy, previewRequest, onPreviewEnd,
}: Props) {
  const map = useMap()
  const [layers, setLayers] = useState(false),
    [base, setBase] = useState<(typeof kinds)[number]>('roadmap')
  const [bike, setBike] = useState(mode === 'cycling'),
    [traffic, setTraffic] = useState(false),
    [heat, setHeat] = useState(false),
    [samples, setSamples] = useState(false)
  const [popup, setPopup] = useState<Sample | null>(null),
    [tileError, setTileError] = useState(false)
  const [zoom, setZoom] = useState(13)
  const [canUseVector, setCanUseVector] = useState(false)
  const [vector, setVector] = useState(false)
  const vectorRequested = useRef(false)
  const liveRoutes = useMemo(() => (plan?.mode === 'live' ? plan.routes : []), [plan])
  const [fullscreen, setFullscreen] = useState(false)
  const [previewRoute, setPreviewRoute] = useState<Route>()
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [playback, setPlayback] = useState(0)
  const previewPath = useMemo(
    () => (previewRoute ? track(previewRoute.geometry) : undefined),
    [previewRoute],
  )
  const previewFrame = useRef({ fraction: 0, heading: undefined as number | undefined })
  const lastRequest = useRef(0)
  useEffect(() => {
    const update = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])
  async function toggleFullscreen() {
    const stage = map?.getDiv().closest<HTMLElement>('.map-stage')
    if (document.fullscreenElement) await document.exitFullscreen()
    else await stage?.requestFullscreen()
  }
  useEffect(() => {
    setBike(mode === 'cycling')
  }, [mode])
  useEffect(() => {
    setPopup(null)
  }, [route?.id, plan, samples, adventure])
  useEffect(() => {
    if (map) map.setMapTypeId(base)
  }, [map, base])
  useEffect(() => {
    if (!layers) return
    const context = document.createElement('canvas').getContext('webgl2', {
      failIfMajorPerformanceCaveat: true,
    })
    setCanUseVector(Boolean(context))
    context?.getExtension('WEBGL_lose_context')?.loseContext()
  }, [layers])
  useEffect(() => {
    if (!map || (!vector && !vectorRequested.current)) return
    vectorRequested.current = vector
    if (!vector) {
      map.setRenderingType('RASTER')
      return
    }
    const timeout = window.setTimeout(() => setVector(false), 7000)
    const loaded = map.addListener('tilesloaded', () => {
      if (map.getRenderingType() === 'VECTOR') window.clearTimeout(timeout)
    })
    map.setRenderingType('VECTOR')
    return () => {
      window.clearTimeout(timeout)
      loaded.remove()
    }
  }, [map, vector])
  useEffect(() => {
    if (!map || !bike) return
    const layer = new google.maps.BicyclingLayer()
    layer.setMap(map)
    return () => layer.setMap(null)
  }, [map, bike])
  useEffect(() => {
    if (!map || !traffic) return
    const layer = new google.maps.TrafficLayer()
    layer.setMap(map)
    return () => layer.setMap(null)
  }, [map, traffic])
  useEffect(() => {
    if (!map || !heat || plan?.mode === 'demo') return
    setTileError(false)
    const overlay = new google.maps.ImageMapType({
      name: 'US AQI',
      tileSize: new google.maps.Size(256, 256),
      minZoom: 0,
      maxZoom: 16,
      opacity: 0.46,
      getTileUrl: (coord, z) => {
        const n = 2 ** z
        return z <= 16 && coord.y >= 0 && coord.y < n
          ? api + '/api/air/tiles/' + z + '/' + (((coord.x % n) + n) % n) + '/' + coord.y
          : null
      },
    })
    const error = (e: Event) => {
      if (e.target instanceof HTMLImageElement && e.target.src.includes('/api/air/tiles/'))
        setTileError(true)
    }
    const div = map.getDiv()
    div.addEventListener('error', error, true)
    map.overlayMapTypes.push(overlay)
    return () => {
      div.removeEventListener('error', error, true)
      const i = map.overlayMapTypes.getArray().indexOf(overlay)
      if (i >= 0) map.overlayMapTypes.removeAt(i)
    }
  }, [map, heat, plan?.mode])
  const fit = useCallback(() => {
    if (!map || !liveRoutes.length) return
    const bounds = new google.maps.LatLngBounds()
    liveRoutes.forEach((r) => r.geometry.forEach((p) => bounds.extend(p)))
    if (!bounds.isEmpty()) map.fitBounds(bounds, routePadding(map))
  }, [map, liveRoutes])
  // Refit only on a new evaluation; selecting a card or reranking keeps the camera.
  const fitRef = useRef(fit)
  fitRef.current = fit
  useEffect(() => {
    if (map && plan?.mode === 'live') {
      const frame = requestAnimationFrame(() => fitRef.current())
      return () => cancelAnimationFrame(frame)
    }
  }, [map, plan?.evaluated_at, plan?.mode])
  const endPreview = useCallback(() => {
    setPreviewRoute(undefined)
    onPreviewEnd?.()
    requestAnimationFrame(() => fitRef.current())
  }, [onPreviewEnd])
  const endPreviewRef = useRef(endPreview)
  endPreviewRef.current = endPreview
  useEffect(() => {
    if (!map || !previewRequest || previewRequest === lastRequest.current) return
    lastRequest.current = previewRequest
    if (plan?.mode !== 'live' || !route || game.ride || !track(route.geometry).length) {
      endPreviewRef.current()
      return
    }
    previewFrame.current = { fraction: 0, heading: undefined }
    setPlayback(0)
    setPaused(false)
    setPreviewRoute(route)
  }, [map, previewRequest, route, plan?.mode, game.ride])
  useEffect(() => {
    if (previewRoute && (route?.geometry !== previewRoute.geometry || game.ride)) {
      endPreviewRef.current()
    }
  }, [previewRoute, route?.geometry, game.ride])
  useEffect(() => {
    if (!map || !previewPath || paused) return
    const state = previewFrame.current
    const duration = Math.min(55_000, Math.max(22_000, previewPath.length * 5))
    const zoom = previewPath.length > 15_000 ? 15 : 16
    const lookAhead = Math.min(0.035, 65 / previewPath.length)
    let frame = 0
    let previous = performance.now()
    let previousUpdate = 0
    const draw = (now: number) => {
      const elapsed = Math.min(80, Math.max(0, now - previous))
      previous = now
      state.fraction = Math.min(1, state.fraction + (elapsed * speed) / duration)
      const point = previewPath.at(state.fraction)
      if (map.getRenderingType() === 'VECTOR' && base !== 'terrain') {
        const from = previewPath.at(Math.max(0, state.fraction - lookAhead / 2))
        const target = bearing(from, previewPath.at(Math.min(1, state.fraction + lookAhead)))
        const old = state.heading ?? target
        const turn = ((target - old + 540) % 360) - 180
        state.heading = (old + turn * (1 - Math.exp(-elapsed / 180)) + 360) % 360
        map.moveCamera({ center: point, zoom, heading: state.heading, tilt: 45 })
      } else {
        if (map.getZoom() !== zoom) map.setZoom(zoom)
        map.setCenter(point)
      }
      if (now - previousUpdate >= 50) {
        previousUpdate = now
        setPlayback(state.fraction)
      }
      if (state.fraction < 1) frame = requestAnimationFrame(draw)
      else endPreviewRef.current()
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [map, previewPath, paused, speed, base])
  useEffect(() => {
    if (map && location) {
      map.panTo(location)
      map.setZoom(15)
    }
  }, [map, location])
  useEffect(() => {
    if (!map) return
    const lines: google.maps.Polyline[] = []
    liveRoutes.forEach((r) => {
      const active = r.id === route?.id
      const common = { map, path: r.geometry, geodesic: false }
      const border = new google.maps.Polyline({
        ...common,
        strokeColor: '#101210',
        strokeOpacity: active ? 0.85 : 0.55,
        strokeWeight: active ? 11 : 7,
        zIndex: active ? 7 : 2,
        clickable: false,
      })
      const line = new google.maps.Polyline({
        ...common,
        strokeColor: active ? '#C8FA45' : '#acbb9e',
        strokeOpacity: active ? 1 : 0.69,
        strokeWeight: active ? 6 : 5,
        zIndex: active ? 8 : 3,
      })
      line.addListener('click', () => onPick(r.id))
      lines.push(line, border)
    })
    return () =>
      lines.forEach((l) => {
        google.maps.event.clearInstanceListeners(l)
        l.setMap(null)
      })
  }, [map, liveRoutes, route?.id, onPick])
  const g = route?.geometry || [],
    w = route?.weather[0],
    live = plan?.mode === 'live'
  const checkpointCount = plan?.quests.find((quest) => quest.route_id === previewRoute?.id)?.checkpoints ?? 0
  const nextCheckpoint = Math.min(checkpointCount, Math.floor(playback * checkpointCount) + 1)
  const untilCheckpoint = checkpointCount
    ? (nextCheckpoint / checkpointCount - playback) * (previewRoute?.metrics.km ?? 0)
    : 0
  const previewPosition = previewPath?.at(playback)
  const dot = (color: string, scale: number) => ({
    path: google.maps.SymbolPath.CIRCLE,
    fillColor: color,
    fillOpacity: 1,
    strokeColor: '#fff',
    strokeWeight: 2,
    scale,
  })
  const nearestWeather =
    popup &&
    route?.weather[Math.min(route.weather.length - 1, Math.round((popup.km / route.metrics.km) * 2))]
  return (
    <>
      <GoogleMap
        defaultCenter={center}
        defaultZoom={13}
        colorScheme="DARK"
        renderingType="RASTER"
        disableDefaultUI
        zoomControl
        fullscreenControl={!document.fullscreenEnabled}
        gestureHandling="greedy"
        clickableIcons={false}
        mapTypeControl={false}
        streetViewControl={false}
        onZoomChanged={(e) => setZoom(e.detail.zoom)}
        onDragstart={() => {
          if (previewRoute) setPaused(true)
        }}
        reuseMaps={false}
      >
        {map && live && route && g.length > 0 && (
          <>
            <Marker
              position={g[0]}
              title="Route start"
              label={{ text: 'A', color: '#101210', fontWeight: '700' }}
              icon={dot('#C8FA45', 11)}
              zIndex={20}
            />
            {g.length > 1 && (g[0].lat !== g.at(-1)?.lat || g[0].lng !== g.at(-1)?.lng) && (
              <Marker
                position={g[g.length - 1]}
                title="Destination"
                label={{ text: 'B', color: 'white', fontWeight: '700' }}
                icon={dot('#1D211D', 11)}
                zIndex={21}
              />
            )}
            {samples &&
              route?.samples.map((p, i) =>
                p.lat !== null && p.lng !== null ? (
                  <Marker
                    key={i}
                    position={{ lat: p.lat, lng: p.lng }}
                    title={'Air sample ' + (i + 1)}
                    icon={dot('#244aa0', 6)}
                    onClick={() => setPopup(p)}
                    zIndex={24}
                  />
                ) : null,
              )}
            {(adventure || previewRoute) &&
              game.checkpoints
                .slice(game.coins)
                .map((p, i) => (
                  <Marker
                    key={i + game.coins}
                    position={p}
                    title={
                      i + game.coins === Math.floor(game.checkpoints.length / 2)
                        ? 'Quest beacon'
                        : 'Checkpoint coin'
                    }
                    icon={dot('#FFC857', 10)}
                    label={{
                      text: i + game.coins === Math.floor(game.checkpoints.length / 2) ? '★' : '✦',
                      color: '#372807',
                      fontWeight: '700',
                    }}
                    zIndex={26}
                  />
                ))}
            {game.position && (
              <Marker
                position={game.position}
                title={game.ride === 'gps' ? 'Your position' : 'Simulated workout'}
                icon={dot('#C8FA45', 16)}
                label={{ text: symbols[route.activity], fontSize: '20px' }}
                zIndex={40}
              />
            )}
            {previewPosition && (
              <Marker
                position={previewPosition}
                title="Preview position"
                icon={dot('#C8FA45', 8)}
                zIndex={41}
              />
            )}
          </>
        )}
        {map && location && (
          <Marker position={location} title="Current location" icon={dot('#2873ee', 8)} zIndex={30} />
        )}
        {popup && popup.lat !== null && popup.lng !== null && (
          <InfoWindow position={{ lat: popup.lat, lng: popup.lng }} onCloseClick={() => setPopup(null)}>
            <div className="sample-popup">
              <b>Air sample · {num(popup.km, 1)} km</b>
              <p>
                US AQI {num(popup.aqi)} · PM2.5 {num(popup.pm25, 1)} µg/m³
              </p>
              <p>{popup.time ? new Date(popup.time).toLocaleString() : 'Timestamp unavailable'}</p>
              <p>
                Nearest forecast · {num(nearestWeather?.temperature)} °C ·{' '}
                {weatherName(nearestWeather?.code)}
              </p>
              {nearestWeather?.time && (
                <>
                  <p>
                    {nearestWeather.place} · {new Date(nearestWeather.time).toLocaleString()}
                  </p>
                  <p>
                    Humidity {num(nearestWeather.humidity)}% · rain {num(nearestWeather.rain, 1)} mm ·
                    wind {num(nearestWeather.wind)} km/h at {num(nearestWeather.direction)}°
                  </p>
                </>
              )}
              <small>Source: Includes air quality data from Google</small>
            </div>
          </InfoWindow>
        )}
      </GoogleMap>
      {previewRoute && (
        <section className="map-preview" aria-label="Route flyover">
          <div className="map-preview-controls">
            <button className="mapbtn square" onClick={() => setPaused(!paused)}
              aria-label={paused ? 'Resume preview' : 'Pause preview'}>
              {paused ? <Play size={16} /> : <Pause size={16} />}
            </button>
            <strong>Route flyover</strong>
            <select aria-label="Playback speed" value={speed}
              onChange={(event) => setSpeed(Number(event.target.value))}>
              {previewSpeeds.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
            </select>
            <button className="mapbtn square" onClick={endPreview} aria-label="Exit preview">
              <X size={17} />
            </button>
          </div>
          <progress className="map-preview-progress" aria-label="Preview progress" max={1} value={playback}/>
          <div className="map-preview-stats">
            <span><strong>{num(previewRoute.metrics.km * playback, 2)}</strong> / {num(previewRoute.metrics.km, 1)} km</span>
            <span><strong>{num(previewRoute.metrics.minutes)}</strong> min</span>
            <span><strong>{num(previewRoute.metrics.active)}</strong> active kcal est.</span>
          </div>
          {checkpointCount > 0 && (
            <p className="map-preview-checkpoint">
              Next checkpoint {nextCheckpoint} / {checkpointCount} · {num(Math.max(0, untilCheckpoint) * 1000)} m ahead
            </p>
          )}
        </section>
      )}
      <div className="map-topleft">
        <button className="mapbtn" onClick={() => setLayers(!layers)} aria-expanded={layers}>
          <Layers size={16} /> Map layers <ChevronDown size={13} />
        </button>
        {layers && (
          <div className="layer-box">
            <b>Map view</b>
            <div className="base-grid">
              {kinds.map((k) => (
                <button key={k} aria-pressed={base === k} onClick={() => setBase(k)}>
                  {k}
                </button>
              ))}
            </div>
            {canUseVector && (
              <label>
                <input type="checkbox" checked={vector} onChange={(event) => setVector(event.target.checked)} />
                3D camera
              </label>
            )}
            {(
              [
                ['Bicycle infrastructure', bike, setBike],
                ['Traffic', traffic, setTraffic],
                ['US AQI heatmap', heat, setHeat],
                ['Pollution samples', samples, setSamples],
              ] as const
            ).map(([name, value, set]) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={value}
                  onChange={(e) => set(e.target.checked)}
                  disabled={name === 'US AQI heatmap' && plan?.mode === 'demo'}
                />
                {name}
              </label>
            ))}
            <small>Infrastructure coverage varies. Missing paths do not establish road safety.</small>
          </div>
        )}
      </div>
      {w && (
        <div className="weather-widget">
          <CloudSun size={23} />
          <span>
            <b>{num(w.temperature)}°C</b>
            <small>
              {weatherName(w.code)}
              {plan?.mode === 'demo' ? ' · fixture' : ''}
            </small>
          </span>
        </div>
      )}
      <div className="map-actions">
        <button
          className="mapbtn square"
          title="Reset map orientation"
          aria-label="Reset map orientation"
          onClick={() => {
            if (previewRoute) setPaused(true)
            previewFrame.current.heading = undefined
            map?.moveCamera({ heading: 0, tilt: 0 })
          }}
        >
          <Compass size={17} />
        </button>
        <button
          className="mapbtn square"
          title="Current location"
          aria-label="Current location"
          onClick={() => {
            if (previewRoute) setPaused(true)
            locate()
          }}
        >
          <LocateFixed size={17} />
        </button>
        <button
          className="mapbtn square"
          title="Fit routes"
          aria-label="Fit routes"
          disabled={!liveRoutes.length}
          onClick={previewRoute ? endPreview : fit}
        >
          <Focus size={16} />
        </button>
        {document.fullscreenEnabled && (
          <button
            className="mapbtn square"
            title={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            onClick={() =>
              void toggleFullscreen().catch(() => setFullscreen(Boolean(document.fullscreenElement)))
            }
          >
            {fullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        )}
      </div>
      {heat && (
        <div className="heat-legend">
          <b>US AQI</b>
          <div>
            {airBands.map(([c, range, label]) => (
              <span
                key={range}
                title={label}
                aria-label={range + ' ' + label}
                style={{ borderTop: '5px solid ' + c }}
              >
                {range}
              </span>
            ))}
          </div>
          <small>
            {zoom > 16 ? 'Zoom out to view tiles. ' : tileError ? 'Some tiles are unavailable. ' : ''}
            Source: Includes air quality data from Google
          </small>
        </div>
      )}
      {busy && (
        <div className="map-loading">
          <span className="spinner" /> Evaluating routes
        </div>
      )}
    </>
  )
}
export default function RouteMap(props: Props) {
  const key = import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY
  const [error, setError] = useState(false)
  const unavailable = !key || error
  const { previewRequest, onPreviewEnd } = props
  useEffect(() => {
    if (unavailable && previewRequest) onPreviewEnd?.()
  }, [unavailable, previewRequest, onPreviewEnd])
  return (
    <div className="map-stage" aria-label="Interactive Google Map">
      {!unavailable ? (
        <APIProvider apiKey={key} onError={() => setError(true)}>
          <MapContent {...props} />
        </APIProvider>
      ) : (
        <div className="map-empty">
          <MapPin size={32} />
          <h3>Google Maps is unavailable</h3>
          <p>
            {key
              ? 'Check Maps JavaScript API access and browser-key restrictions.'
              : 'Set the browser key in frontend/.env to load the interactive map.'}
          </p>
        </div>
      )}
    </div>
  )
}
