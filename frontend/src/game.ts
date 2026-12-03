import { useEffect, useMemo, useRef, useState } from 'react'
import type { Mode, Point, Quest, Route } from './data'
export type RideMode = 'demo' | 'gps'
const blank = () => ({ xp: 0, completed: 0, coins: 0, achievements: [] as string[] })
type Ledger = ReturnType<typeof blank>
function load(mode: RideMode): Ledger {
  try {
    const a = JSON.parse(localStorage.getItem('breathepath.v1.' + mode) || 'null')
    if (
      a &&
      [a.xp, a.completed, a.coins].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0) &&
      Array.isArray(a.achievements) &&
      a.achievements.every((v: unknown) => typeof v === 'string')
    )
      return a
  } catch {
    /* private browsing or old save */
  }
  return blank()
}
const rad = Math.PI / 180
export function meters(a: Point, b: Point) {
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)))
}
// Take the shorter arc when a route crosses the antimeridian.
const longitudeDelta = (a: number, b: number) => ((b - a + 540) % 360) - 180
export function bearing(a: Point, b: Point) {
  const change = longitudeDelta(a.lng, b.lng) * rad
  const from = a.lat * rad
  const to = b.lat * rad
  const east = Math.sin(change) * Math.cos(to)
  const north = Math.cos(from) * Math.sin(to) - Math.sin(from) * Math.cos(to) * Math.cos(change)
  return (Math.atan2(east, north) / rad + 360) % 360
}

export function track(points: Point[]) {
  const distances = [0]
  for (let i = 1; i < points.length; i++)
    distances.push(distances[i - 1] + meters(points[i - 1], points[i]))
  const length = distances.at(-1) || 0
  const at = (fraction: number): Point => {
    const m = Math.min(1, Math.max(0, fraction)) * length
    if (!(m > 0)) return points[0]
    let lo = 1
    let hi = distances.length - 1
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (distances[mid] < m) lo = mid + 1
      else hi = mid
    }
    const i = lo
    const f = (m - distances[i - 1]) / (distances[i] - distances[i - 1] || 1)
    return {
      lat: points[i - 1].lat + (points[i].lat - points[i - 1].lat) * f,
      lng:
        ((points[i - 1].lng + longitudeDelta(points[i - 1].lng, points[i].lng) * f + 540) % 360) - 180,
    }
  }
  return { length, at, distances }
}
// Conservative activity plausibility limits for GPS rewards (m/s), never performance targets.
const rewardSpeed: Record<Mode, number> = { walking: 3.2, jogging: 5.5, running: 9, cycling: 18 }
export function excessiveMotion(
  activity: Mode,
  measured: number | null,
  previous: Point | null,
  current: Point,
  elapsedMs: number,
  uncertainty: number,
) {
  if (measured !== null && Number.isFinite(measured) && measured > rewardSpeed[activity]) return true
  if (!previous || elapsedMs < 1500 || elapsedMs > 30000) return false
  const covered = Math.max(0, meters(previous, current) - uncertainty)
  return covered / (elapsedMs / 1000) > rewardSpeed[activity]
}
function freshConditions(evaluatedAt?: string) {
  if (!evaluatedAt) return false
  const age = Date.now() - Date.parse(evaluatedAt)
  return Number.isFinite(age) && age >= -60000 && age <= 3600000
}
export function useAdventure(route?: Route, quest?: Quest, evaluatedAt?: string) {
  const [ride, setRide] = useState<RideMode | null>(null),
    [progress, setProgress] = useState(0),
    [coins, setCoins] = useState(0)
  const [position, setPosition] = useState<Point | null>(null),
    [message, setMessage] = useState(''),
    [summary, setSummary] = useState<{
      mode: RideMode
      xp: number
      coins: number
      km: number
      kcal: number
      title: string
    } | null>(null)
  const [ledger, setLedger] = useState(() => ({ gps: load('gps'), demo: load('demo') }))
  const path = useMemo(() => track(route?.geometry || []), [route?.geometry])
  const checkpoints = useMemo(
    () =>
      path.length && quest
        ? Array.from({ length: quest.checkpoints }, (_, i) => path.at((i + 1) / quest.checkpoints))
        : [],
    [path, quest],
  )
  const stopRef = useRef<() => void>(() => {})
  useEffect(() => () => stopRef.current(), [route?.id, route?.geometry])
  function stop() {
    stopRef.current()
    setRide(null)
    setPosition(null)
    setProgress(0)
    setCoins(0)
  }
  function start(mode: RideMode) {
    if (!route || !quest || !path.length || !checkpoints.length) return
    stop()
    if (mode === 'gps' && (!quest.eligible || !freshConditions(evaluatedAt))) {
      setMessage(quest.reason || 'Replan to refresh environmental conditions.')
      return
    }
    if (mode === 'gps' && !navigator.geolocation) {
      setMessage('GPS is unavailable in this browser.')
      return
    }
    setMessage('')
    setSummary(null)
    setRide(mode)
    let ended = false,
      collected = 0,
      watch: number | undefined,
      timer: number | undefined
    let begun = false,
      lastFraction = 0
    let previousFix: { point: Point; timestamp: number; accuracy: number } | null = null
    const cleanup = () => {
      ended = true
      if (watch !== undefined) navigator.geolocation.clearWatch(watch)
      if (timer !== undefined) clearInterval(timer)
    }
    stopRef.current = cleanup
    function finish() {
      if (ended) return
      cleanup()
      setRide(null)
      const xp = quest!.xp
      const stored = load(mode)
      const prior = stored.completed >= ledger[mode].completed ? stored : ledger[mode]
      const completed = prior.completed + 1
      const achievements = [
        ...new Set([
          ...prior.achievements,
          'First finish',
          ...(completed >= 5 ? ['Five adventures'] : []),
        ]),
      ]
      const next = { xp: prior.xp + xp, completed, coins: prior.coins + collected, achievements }
      try {
        localStorage.setItem('breathepath.v1.' + mode, JSON.stringify(next))
      } catch {
        setMessage('Storage unavailable. This session holds your progress.')
      }
      setLedger((v) => ({ ...v, [mode]: next }))
      setSummary({
        mode,
        xp,
        coins: collected,
        km: route!.metrics.km,
        kcal: route!.metrics.active,
        title: quest!.title,
      })
    }
    function advance(p: Point, f: number) {
      if (ended) return
      setPosition(p)
      setProgress(f)
      if (mode === 'demo')
        collected = Math.min(checkpoints.length, Math.floor(f * checkpoints.length + 1e-8))
      else if (
        collected < checkpoints.length &&
        meters(p, checkpoints[collected]) <= 45 &&
        Math.abs(f - (collected + 1) / checkpoints.length) < 0.12
      )
        collected++
      setCoins(collected)
      if (collected === checkpoints.length && (mode === 'gps' || f >= 1)) finish()
    }
    if (mode === 'demo') {
      const startTime = performance.now()
      setPosition(path.at(0))
      timer = window.setInterval(() => {
        const f = Math.min(1, (performance.now() - startTime) / 28000)
        advance(path.at(f), f)
      }, 100)
    } else {
      setMessage('GPS tracking is on. Checkpoints collect automatically from the start.')
      watch = navigator.geolocation.watchPosition(
        ({ coords, timestamp }) => {
          if (ended || coords.accuracy > 50 || Date.now() - timestamp > 30000) return
          if (!freshConditions(evaluatedAt)) {
            stop()
            setMessage('Conditions have expired. Tracking ended. Replan when stopped.')
            return
          }
          const p = { lat: coords.latitude, lng: coords.longitude }
          if (!begun) {
            if (meters(p, path.at(0)) > 55) return
            begun = true
          }
          if (
            excessiveMotion(
              route.activity,
              coords.speed,
              previousFix?.point || null,
              p,
              timestamp - (previousFix?.timestamp || timestamp),
              coords.accuracy + (previousFix?.accuracy || 0),
            )
          ) {
            stop()
            setMessage('GPS movement exceeded the tracking range for this activity. Rewards ended.')
            return
          }
          previousFix = { point: p, timestamp, accuracy: coords.accuracy }
          // Match the nearest plausible segment, including sparse polylines and loops.
          let dist = Infinity,
            f = lastFraction
          const geom = route.geometry
          for (let i = 1; i < geom.length; i++) {
            const a = geom[i - 1],
              b = geom[i],
              c = Math.cos(p.lat * rad)
            const dlng = longitudeDelta(a.lng, b.lng),
              dx = dlng * c,
              dy = b.lat - a.lat
            const t = Math.max(
              0,
              Math.min(
                1,
                (longitudeDelta(a.lng, p.lng) * c * dx + (p.lat - a.lat) * dy) /
                  (dx * dx + dy * dy || 1),
              ),
            )
            const fraction =
              (path.distances[i - 1] + t * (path.distances[i] - path.distances[i - 1])) / path.length
            if (
              fraction < lastFraction - 0.03 ||
              fraction > lastFraction + Math.max(0.12, 150 / path.length)
            )
              continue
            const d = meters(p, { lat: a.lat + t * dy, lng: a.lng + t * dlng })
            if (d < dist) {
              dist = d
              f = fraction
            }
          }
          if (dist <= 50) {
            lastFraction = Math.max(lastFraction, f)
            const nextFraction = (collected + 1) / checkpoints.length
            if (lastFraction > nextFraction + Math.min(0.1, 80 / path.length)) {
              stop()
              setMessage('A checkpoint was missed. Tracking ended; continue your workout normally.')
              return
            }
            advance(p, lastFraction)
          }
        },
        () => {
          if (ended) return
          stop()
          setMessage('GPS tracking stopped. Check location permission and signal.')
        },
        { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
      )
    }
  }
  return {
    ride,
    progress,
    coins,
    position,
    message,
    summary,
    ledger,
    checkpoints,
    start,
    stop,
    dismiss: () => {
      setSummary(null)
      setPosition(null)
      setProgress(0)
      setCoins(0)
    },
  }
}
export type Game = ReturnType<typeof useAdventure>
