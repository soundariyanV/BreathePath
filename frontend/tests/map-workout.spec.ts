import { test, expect } from '@playwright/test'
import type { Plan, Point } from '../src/data'
import { bearing, excessiveMotion, meters, track } from '../src/game'

test('checkpoints follow accumulated geometry distance including uneven segments', () => {
  const path = track([
    { lat: 0, lng: 0 },
    { lat: 0, lng: 0.001 },
    { lat: 0, lng: 0.01 },
  ])
  expect(path.at(0)).toEqual({ lat: 0, lng: 0 })
  expect(path.at(0.5).lng).toBeCloseTo(0.005, 8)
  expect(path.at(1).lng).toBeCloseTo(0.01, 8)
  expect(path.length).toBeCloseTo(1111.95, 1)
})

test('a route crossing the dateline stays near the route', () => {
  const path = track([
    { lat: 10, lng: 179.95 },
    { lat: 10, lng: -179.95 },
  ])
  expect(Math.abs(path.at(0.5).lng)).toBeCloseTo(180, 5)
  expect(meters(path.at(0), path.at(0.5))).toBeCloseTo(path.length / 2, 0)
  expect(bearing(path.at(0), path.at(1))).toBeCloseTo(90, 1)
})

test('GPS tracking declines excessive speed and discounts location uncertainty', () => {
  const a = { lat: 0, lng: 0 },
    b = { lat: 0, lng: 0.001 }
  expect(excessiveMotion('jogging', 20, null, a, 0, 5)).toBe(true)
  expect(excessiveMotion('walking', null, a, b, 10000, 10)).toBe(true)
  expect(excessiveMotion('cycling', null, a, b, 10000, 10)).toBe(false)
  expect(excessiveMotion('walking', null, a, { lat: 0, lng: 0.00015 }, 5000, 20)).toBe(false)
})

type MapTestWindow = Window & {
  workoutTestMap?: google.maps.Map
  projectionProbe?: google.maps.OverlayView
  sendTestFix?: (p: Point) => void
}

// Opt in because this exercises Google billing and the configured planning backend.
// No provider responses, browser keys or network traces are saved. A local QA screenshot is opt-in.
test('live Google map, route samples, heatmap and isolated simulation progress', async ({
  page,
  context,
}) => {
  test.skip(
    process.env.BREATHEPATH_LIVE_TEST !== '1',
    'Requires the live backend, browser key and billing.',
  )
  await context.grantPermissions(['geolocation'])
  await context.setGeolocation({ latitude: 37.781, longitude: -122.433, accuracy: 8 })
  await page.goto('/')
  await expect(page.getByText('Live workspace')).toBeVisible({ timeout: 20_000 })
  await page.waitForFunction(() => typeof google !== 'undefined' && !!google.maps.Map)
  // Capture the real map when the app calls its native bounds fitting method.
  await page.evaluate(() => {
    const fit = google.maps.Map.prototype.fitBounds
    google.maps.Map.prototype.fitBounds = function (...args: Parameters<typeof fit>) {
      const win = window as MapTestWindow
      win.workoutTestMap = this
      if (!win.projectionProbe) {
        const probe = new google.maps.OverlayView()
        probe.onAdd = () => {}
        probe.onRemove = () => {}
        probe.draw = () => {}
        probe.setMap(this)
        win.projectionProbe = probe
      }
      fit.apply(this, args)
    }
  })
  await page.getByRole('button', { name: 'cycling', exact: true }).click()
  await page.getByRole('button', { name: 'Destination', exact: true }).click()
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/plan' && r.request().method() === 'POST',
    { timeout: 90_000 },
  )
  await page.getByRole('button', { name: 'Generate Adventure' }).click()
  const res = await response
  expect(res.status(), res.ok() ? undefined : await res.text()).toBe(200)
  const plan: Plan = await res.json()
  expect(plan.mode).toBe('live')
  const cards = page.locator('.route-card')
  await expect(cards).toHaveCount(plan.routes.length)
  expect(plan.routes[0].geometry.length).toBeGreaterThan(1)
  if (process.env.BREATHEPATH_QA_SCREENSHOT) {
    await page.waitForFunction(() => !!(window as MapTestWindow).projectionProbe?.getProjection())
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({
      path: process.env.BREATHEPATH_QA_SCREENSHOT,
      animations: 'disabled',
      fullPage: true,
    })
  }
  const layers = page.getByRole('button', { name: 'Map layers' })
  await layers.click()
  await expect(page.getByLabel('Bicycle infrastructure')).toBeChecked()
  await page.getByLabel('Bicycle infrastructure').uncheck()
  for (const kind of ['satellite', 'terrain', 'hybrid', 'roadmap']) {
    await page.getByRole('button', { name: kind, exact: true }).click()
    await expect
      .poll(() => page.evaluate(() => (window as MapTestWindow).workoutTestMap?.getMapTypeId()))
      .toBe(kind)
  }
  await page.getByLabel('Traffic', { exact: true }).check()
  await page.getByLabel('Traffic', { exact: true }).uncheck()
  const tileResponse = page.waitForResponse(
    (r) => new URL(r.url()).pathname.includes('/api/air/tiles/') && r.ok(),
  )
  await page.getByLabel('US AQI heatmap').check()
  const tile = await tileResponse
  expect(tile.headers()['content-type']).toContain('image/png')
  expect((await tile.body()).subarray(1, 4).toString()).toBe('PNG')
  await expect(page.locator('.heat-legend')).toBeVisible()
  await page.getByLabel('US AQI heatmap').uncheck()
  await page.getByLabel('Pollution samples').check()
  await layers.click()
  await page.getByRole('button', { name: 'Current location', exact: true }).click()
  await expect
    .poll(() => page.evaluate(() => (window as MapTestWindow).workoutTestMap?.getZoom()))
    .toBe(15)
  await page.getByRole('button', { name: 'Fit routes' }).click()
  await page.locator('.map-stage').scrollIntoViewIfNeeded()
  const pixel = async (point: Point) =>
    page.evaluate((p) => {
      const win = window as MapTestWindow
      const screen = win
        .projectionProbe!.getProjection()
        .fromLatLngToContainerPixel(new google.maps.LatLng(p))!
      const bounds = win.workoutTestMap!.getDiv().getBoundingClientRect()
      return { x: bounds.left + screen.x, y: bounds.top + screen.y }
    }, point)
  await page.waitForFunction(() => !!(window as MapTestWindow).projectionProbe?.getProjection())
  // Select a non-overlapping interior point on the alternative with the greatest separation.
  let selectedIndex = 0
  if (plan.routes.length > 1) {
    await cards.first().click()
    const r = plan.routes[1]
    const other = plan.routes.filter((v) => v.id !== r.id).flatMap((v) => v.geometry)
    const candidates = r.geometry.slice(1, -1).filter((_, i) => i % 3 === 0)
    const point = candidates.reduce(
      (best, p) => {
        const gap = Math.min(...other.map((q) => meters(q, p)))
        return gap > best.gap ? { point: p, gap } : best
      },
      { point: candidates[0], gap: -1 },
    ).point
    await page.locator('.map-stage').scrollIntoViewIfNeeded()
    await expect(async () => {
      const { x, y } = await pixel(point)
      await page.mouse.click(x, y)
      await expect(cards.nth(1)).toHaveAttribute('aria-pressed', 'true', { timeout: 500 })
    }).toPass({ timeout: 7000 })
    selectedIndex = 1
  }
  const route = plan.routes[selectedIndex]
  const sample = route.samples[Math.floor(route.samples.length / 2)]
  expect(sample.lat).not.toBeNull()
  await expect(async () => {
    const { x, y } = await pixel({ lat: sample.lat!, lng: sample.lng! })
    await page.mouse.click(x, y)
    await expect(page.locator('.sample-popup')).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 7000 })
  await expect(page.locator('.sample-popup')).toContainText('PM2.5')
  await expect(page.locator('.sample-popup')).toContainText('Nearest forecast')
  await page.getByRole('button', { name: 'Flyover', exact: true }).click()
  const playback = page.getByRole('progressbar', { name: 'Preview progress' })
  const previewValue = () => playback.evaluate((el: HTMLProgressElement) => el.value)
  await expect(page.locator('.map-preview-checkpoint')).toContainText('Next checkpoint')
  await expect.poll(previewValue).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Pause preview' }).click()
  await expect(page.getByRole('button', { name: 'Resume preview' })).toBeVisible()
  const pausedAt = await previewValue()
  const camera = await page.evaluate(() => (window as MapTestWindow).workoutTestMap?.getCenter()?.toJSON())
  expect(camera).toBeDefined()
  expect(meters(track(route.geometry).at(pausedAt), camera!)).toBeLessThan(100)
  await page.getByLabel('Playback speed').selectOption('4')
  await expect.poll(previewValue).toBe(pausedAt)
  await page.getByRole('button', { name: 'Resume preview' }).click()
  await expect.poll(previewValue).toBeGreaterThan(pausedAt)
  await page.getByRole('button', { name: 'Reset map orientation' }).click()
  await expect(page.getByRole('button', { name: 'Resume preview' })).toBeVisible()
  await expect.poll(() => page.evaluate(() => (window as MapTestWindow).workoutTestMap?.getHeading() ?? 0)).toBe(0)
  await page.getByRole('button', { name: 'Exit preview' }).click()
  await expect(playback).toHaveCount(0)
  await expect(cards.nth(selectedIndex)).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Adventure', exact: true }).click()
  await page.getByRole('button', { name: 'Demo Ride', exact: true }).click()
  await expect(page.getByText('Simulated workout', { exact: true })).toBeVisible()
  await expect(page.locator('progress')).toHaveJSProperty('max', 1)
  await expect
    .poll(() => page.locator('progress').evaluate((el: HTMLProgressElement) => el.value))
    .toBeGreaterThan(0)
  await expect(page.getByRole('dialog', { name: 'Workout complete' })).toBeVisible({ timeout: 35000 })
  await expect(page.getByRole('dialog', { name: 'Workout complete' })).toContainText(
    'SIMULATION COMPLETE',
  )
  const stored = await page.evaluate(() => ({
    demo: JSON.parse(localStorage.getItem('breathepath.v1.demo') || 'null'),
    gps: localStorage.getItem('breathepath.v1.gps'),
  }))
  expect(stored.demo.completed).toBe(1)
  expect(stored.demo.coins).toBe(plan.quests.find((q) => q.route_id === route.id)?.checkpoints)
  expect(stored.demo.xp).toBeGreaterThan(0)
  expect(stored.gps).toBeNull()
  await page.getByRole('button', { name: 'Back to adventure' }).click()
  await expect(page.getByRole('dialog', { name: 'Workout complete' })).toHaveCount(0)
  const eligibleIndex = plan.routes.findIndex((r) =>
    plan.quests.some((q) => q.route_id === r.id && q.eligible),
  )
  if (eligibleIndex >= 0) {
    const realRoute = plan.routes[eligibleIndex]
    await cards.nth(eligibleIndex).click()
    // Deterministic device GPS fixes in an isolated browser, on the exact route just fetched.
    await page.evaluate(() => {
      const win = window as MapTestWindow
      Object.defineProperty(navigator.geolocation, 'watchPosition', {
        value: (callback: PositionCallback) => {
          win.sendTestFix = (p) =>
            callback({
              coords: { latitude: p.lat, longitude: p.lng, accuracy: 5 },
              timestamp: Date.now(),
            } as GeolocationPosition)
          return 32459
        },
      })
      Object.defineProperty(navigator.geolocation, 'clearWatch', {
        value: () => {
          win.sendTestFix = undefined
        },
      })
    })
    await page.getByRole('button', { name: 'Start GPS workout' }).click()
    await expect(page.getByText('GPS workout', { exact: true })).toBeVisible()
    const geometry = track(realRoute.geometry)
    const steps = Math.max(100, Math.ceil(geometry.length / 10))
    const fixes = Array.from({ length: steps + 1 }, (_, i) => geometry.at(i / steps))
    await page.evaluate((points) => {
      for (const point of points) (window as MapTestWindow).sendTestFix?.(point)
    }, fixes)
    await expect(page.getByRole('dialog', { name: 'Workout complete' })).toContainText(
      'WORKOUT COMPLETE',
    )
    await expect
      .poll(() =>
        page.evaluate(() => JSON.parse(localStorage.getItem('breathepath.v1.gps') || 'null')?.completed),
      )
      .toBe(1)
    await expect
      .poll(() =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem('breathepath.v1.demo') || 'null')?.completed,
        ),
      )
      .toBe(1)
  } else {
    await expect(page.getByRole('button', { name: 'Start GPS workout' })).toBeDisabled()
  }
})
