import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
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
  routePolylines?: Set<google.maps.Polyline>
  sendTestFix?: (p: Point) => void
}

const styles = {
  Street: 'roadmap',
  Dark: 'roadmap',
  Satellite: 'satellite',
  Hybrid: 'hybrid',
  Terrain: 'terrain',
} as const

function isGoogleTile(url: URL) {
  return /(^|\.)(googleapis\.com|google\.com)$/.test(url.hostname)
    && /\/(vt|kh)(\/|$)/.test(url.pathname)
}

function observeProviderResponses(page: Page) {
  const tiles = new Map<string, number>()
  const failures = new Set<string>()
  page.on('console', (message) => {
    const authError = message.text().match(/Google Maps JavaScript API error: (\w+)/)
    if (authError) failures.add(authError[1])
  })
  page.on('pageerror', (error) => failures.add(error.name))
  page.on('response', (response) => {
    if (!isGoogleTile(new URL(response.url()))) return
    const contentType = response.headers()['content-type']?.split(';')[0] || ''
    const category = response.status() + ' ' + contentType
    tiles.set(category, (tiles.get(category) || 0) + 1)
  })
  return { tiles, failures }
}

async function nativeMapSurface(page: Page, imagery = false) {
  const observe = () => page.locator('.map-stage .gm-style').first().evaluate((surface) => {
    const rect = surface.getBoundingClientRect()
    const tiles = Array.from(surface.querySelectorAll('img')).filter((img) => {
      if (!img.complete || img.naturalWidth < 128 || img.naturalHeight < 128 || !img.currentSrc) return false
      const url = new URL(img.currentSrc)
      return /(^|\.)(googleapis\.com|google\.com)$/.test(url.hostname)
        && /\/(vt|kh)(\/|$)/.test(url.pathname)
    })
    const tileBounds = tiles
      .filter((tile) => tile.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .map((tile) => tile.getBoundingClientRect())
    const grid = [0.08, 0.29, 0.5, 0.71, 0.92]
    const covered = grid.flatMap((x) => grid.map((y) => {
      const px = rect.left + rect.width * x
      const py = rect.top + rect.height * y
      return tileBounds.some((tile) => px >= tile.left && px <= tile.right && py >= tile.top && py <= tile.bottom)
    })).filter(Boolean).length
    const credits = Array.from(surface.querySelectorAll('.gm-style-cc'))
    const attribution = credits.some((el) => {
      const bounds = el.getBoundingClientRect()
      return bounds.width > 0 && bounds.height > 0
        && bounds.top < innerHeight && bounds.bottom > 0 && bounds.left < innerWidth && bounds.right > 0
        && getComputedStyle(el).visibility !== 'hidden'
        && /(?:Map data|Imagery) ©/i.test(el.textContent || '')
    })
    const uncovered = [0.25, 0.5, 0.75].some((fraction) => {
      const top = document.elementFromPoint(rect.left + rect.width * fraction, rect.top + rect.height * 0.35)
      return Boolean(top && surface.contains(top))
    })
    return {
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      tiles: tiles.length,
      covered,
      attribution,
      imagery: credits.some((el) => (el.textContent || '').includes('Imagery ©')),
      uncovered,
    }
  })
  await expect.poll(async () => {
    const result = await observe()
    return {
      ...result,
      viewportWidth: undefined,
      viewportHeight: undefined,
      fillsViewport: result.width >= result.viewportWidth - 2 && result.height > result.viewportHeight * 0.74,
      tiles: result.tiles > 0,
      paintsViewport: result.covered >= 23,
    }
  }, { timeout: 18000 }).toMatchObject({
    fillsViewport: true, paintsViewport: true, tiles: true, attribution: true, uncovered: true, imagery,
  })
  return observe()
}

async function observeMapInstances(page: Page) {
  await page.waitForFunction(() => typeof google !== 'undefined' && !!google.maps.Map)
  await page.evaluate(() => {
    const win = window as MapTestWindow
    const capture = (map: google.maps.Map) => {
      if (win.workoutTestMap === map) return
      win.workoutTestMap = map
      win.projectionProbe?.setMap(null)
      const probe = new google.maps.OverlayView()
      probe.onAdd = () => {}
      probe.onRemove = () => {}
      probe.draw = () => {}
      probe.setMap(map)
      win.projectionProbe = probe
    }
    const fit = google.maps.Map.prototype.fitBounds
    google.maps.Map.prototype.fitBounds = function (...args: Parameters<typeof fit>) {
      capture(this)
      fit.apply(this, args)
    }
    const selectType = google.maps.Map.prototype.setMapTypeId
    google.maps.Map.prototype.setMapTypeId = function (...args: Parameters<typeof selectType>) {
      capture(this)
      selectType.apply(this, args)
    }
    win.routePolylines = new Set()
    google.maps.Polyline = new Proxy(google.maps.Polyline, {
      construct(target, args) {
        const line = Reflect.construct(target, args)
        win.routePolylines!.add(line)
        return line
      },
    })
  })
}

// Opt in because this exercises Google billing and the configured planning backend.
// No provider responses, browser keys or network traces are saved. A local QA screenshot is opt-in.
test('live Google map styles, overlays, flyover and isolated workout progress', async ({
  page,
  context,
}, testInfo) => {
  test.skip(
    process.env.BREATHEPATH_LIVE_TEST !== '1',
    'Requires the live backend, browser key and billing.',
  )
  test.setTimeout(240_000)
  const provider = observeProviderResponses(page)
  const screenshotDir = process.env.BREATHEPATH_SCREENSHOT_DIR
  const snapshot = async (name: string) => {
    if (screenshotDir) await page.screenshot({ path: join(screenshotDir, name + '.png'), animations: 'disabled' })
  }
  await context.grantPermissions(['geolocation'])
  await context.setGeolocation({ latitude: 37.781, longitude: -122.433, accuracy: 8 })
  await page.goto('/')
  await expect(page.getByText('Live workspace')).toBeVisible({ timeout: 20_000 })
  const styleControls = page.getByRole('group', { name: 'Map style' })
  const styleButton = (style: keyof typeof styles) => styleControls.getByRole('button', { name: style, exact: true })
  await expect(styleButton('Street')).toHaveAttribute('aria-pressed', 'true')
  const initialDesktop = await nativeMapSurface(page)
  await observeMapInstances(page)
  await page.getByRole('button', { name: 'cycling', exact: true }).click()
  await page.getByRole('button', { name: 'Destination', exact: true }).click()
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/plan' && r.request().method() === 'POST',
    { timeout: 90_000 },
  )
  await page.getByRole('button', { name: 'Generate Adventure' }).click()
  const res = await response
  expect(res.status(), 'The live planner should return a successful response').toBe(200)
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
  const selectedCard = plan.routes.length > 1 ? cards.nth(1) : cards.first()
  await selectedCard.click()
  await expect(selectedCard).toHaveAttribute('aria-pressed', 'true')
  await nativeMapSurface(page)
  await snapshot('desktop')
  const mapType = () => page.evaluate(() => (window as MapTestWindow).workoutTestMap?.getMapTypeId())
  const styleEvidence: Record<string, Awaited<ReturnType<typeof nativeMapSurface>>> = {}
  for (const style of ['Street', 'Dark', 'Satellite', 'Hybrid', 'Terrain', 'Street'] as const) {
    const previous = style === 'Dark'
      ? await page.evaluateHandle(() => (window as MapTestWindow).workoutTestMap)
      : null
    await styleButton(style).click()
    await expect(styleButton(style)).toHaveAttribute('aria-pressed', 'true')
    if (previous) {
      await expect.poll(() => previous.evaluate((map) =>
        Boolean((window as MapTestWindow).workoutTestMap && (window as MapTestWindow).workoutTestMap !== map),
      )).toBe(true)
      await previous.dispose()
    }
    await expect.poll(mapType).toBe(styles[style])
    styleEvidence[style] = await nativeMapSurface(page, style === 'Satellite' || style === 'Hybrid')
    await expect(selectedCard).toHaveAttribute('aria-pressed', 'true')
    if (style === 'Dark') await snapshot('map-styles')
  }
  const desktopMap = await page.evaluateHandle(() => (window as MapTestWindow).workoutTestMap)
  await page.setViewportSize({ width: 393, height: 852 })
  if (await page.locator('.sidebar').isVisible()) {
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Planner' }).click()
  }
  const resizedMobile = await nativeMapSurface(page)
  await expect(selectedCard).toHaveAttribute('aria-pressed', 'true')
  expect(await desktopMap.evaluate((map) => (window as MapTestWindow).workoutTestMap === map)).toBe(true)
  await snapshot('mobile')
  await page.setViewportSize({ width: 1440, height: 920 })
  const resizedDesktop = await nativeMapSurface(page)
  await expect(selectedCard).toHaveAttribute('aria-pressed', 'true')
  expect(await desktopMap.evaluate((map) => (window as MapTestWindow).workoutTestMap === map)).toBe(true)
  await desktopMap.dispose()
  const layers = page.getByRole('button', { name: 'Map layers' })
  await layers.click()
  await expect(page.getByLabel('Bicycle infrastructure')).toBeChecked()
  await page.getByLabel('Bicycle infrastructure').uncheck()
  const routeLayer = page.getByRole('checkbox', { name: 'Recommended route', exact: true })
  const alternativesLayer = page.getByRole('checkbox', { name: 'Alternative routes', exact: true })
  const questLayer = page.getByRole('checkbox', { name: 'Quest beacon', exact: true })
  const coinLayer = page.getByRole('checkbox', { name: 'Checkpoint coins', exact: true })
  const polylineCount = () => page.evaluate(() => [...((window as MapTestWindow).routePolylines || [])]
    .filter((line) => line.getMap() === (window as MapTestWindow).workoutTestMap).length)
  await expect(routeLayer).toBeChecked()
  await expect(alternativesLayer).toBeChecked()
  const initialPolylines = await polylineCount()
  expect(initialPolylines).toBeGreaterThan(0)
  await routeLayer.uncheck()
  await expect.poll(polylineCount).toBeLessThan(initialPolylines)
  await expect(alternativesLayer).toBeChecked()
  await alternativesLayer.uncheck()
  await expect.poll(polylineCount).toBe(0)
  await routeLayer.check()
  await expect(alternativesLayer).not.toBeChecked()
  await alternativesLayer.check()
  await expect.poll(polylineCount).toBe(initialPolylines)
  await expect(selectedCard).toHaveAttribute('aria-pressed', 'true')
  const marker = (name: string) => page.locator('.map-stage [title="' + name + '"]').first()
  await questLayer.check()
  await coinLayer.check()
  const selectedRouteId = plan.routes[plan.routes.length > 1 ? 1 : 0].id
  if (plan.quests.some((quest) => quest.route_id === selectedRouteId && quest.checkpoints > 1)) {
    await expect(marker('Quest beacon')).toBeAttached()
    await expect(marker('Checkpoint coin')).toBeAttached()
    await questLayer.uncheck()
    await expect(marker('Quest beacon')).toHaveCount(0)
    await expect(marker('Checkpoint coin')).toBeAttached()
    await questLayer.check()
    await coinLayer.uncheck()
    await expect(marker('Checkpoint coin')).toHaveCount(0)
    await expect(marker('Quest beacon')).toBeAttached()
    await coinLayer.check()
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
  await layers.click()
  await questLayer.uncheck()
  await coinLayer.uncheck()
  await layers.click()
  const sampleNumber = Math.floor(route.samples.length / 2) + 1
  await page.getByRole('button', { name: 'Air sample ' + sampleNumber, exact: true }).click()
  await expect(page.locator('.sample-popup')).toBeVisible()
  await expect(page.locator('.sample-popup')).toContainText('PM2.5')
  await expect(page.locator('.sample-popup')).toContainText('Nearest forecast')
  await layers.click()
  await page.getByLabel('Pollution samples').uncheck()
  await questLayer.check()
  await coinLayer.check()
  await layers.click()
  await page.getByRole('button', { name: 'Flyover', exact: true }).click()
  const playback = page.getByRole('progressbar', { name: 'Preview progress' })
  const previewValue = () => playback.evaluate((el: HTMLProgressElement) => el.value)
  await expect(page.locator('.map-preview-checkpoint')).toContainText('Next checkpoint')
  await expect.poll(previewValue, { timeout: 15000 }).toBeGreaterThan(0.14)
  await expect.poll(mapType).toBe('hybrid')
  const movingFlyover = await nativeMapSurface(page, true)
  await page.getByRole('button', { name: 'Pause preview' }).click()
  await expect(page.getByRole('button', { name: 'Resume preview' })).toBeVisible()
  await expect(page.locator('.map-style-bar')).toHaveAttribute('data-map-tiles', 'ready', { timeout: 18000 })
  const hybridFlyover = await nativeMapSurface(page, true)
  await snapshot('flyover')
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
  await expect.poll(mapType).toBe('roadmap')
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
    await page.getByRole('button', { name: 'Back to adventure' }).click()
  } else {
    await expect(page.getByRole('button', { name: 'Start GPS workout' })).toBeDisabled()
  }
  await styleButton('Terrain').click()
  await expect.poll(mapType).toBe('terrain')
  await page.reload()
  await expect(styleButton('Terrain')).toHaveAttribute('aria-pressed', 'true')
  const persistedTerrain = await nativeMapSurface(page)
  expect([...provider.tiles].some(([key, count]) => key.startsWith('200 image/') && count > 0)).toBe(true)
  expect([...provider.failures]).toEqual([])
  await testInfo.attach('native-google-map-evidence', {
    contentType: 'application/json',
    body: JSON.stringify({
      initialDesktop, styleEvidence, resizedMobile, resizedDesktop, movingFlyover, hybridFlyover, persistedTerrain,
      tileResponses: Object.fromEntries(provider.tiles),
      browserFailures: [...provider.failures],
    }, null, 2),
  })

})

test('cold mobile Google map paints every style and keeps its native credits', async ({ browser, baseURL }, testInfo) => {
  test.skip(process.env.BREATHEPATH_LIVE_TEST !== '1', 'Requires a deployed map with a configured browser key.')
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  })
  try {
    const page = await context.newPage()
    const provider = observeProviderResponses(page)
    await page.goto('/')
    await page.getByRole('button', { name: 'Collapse panel' }).click()
    const styleBar = page.getByRole('group', { name: 'Map style' })
    const evidence: Record<string, Awaited<ReturnType<typeof nativeMapSurface>>> = {}
    for (const style of ['Street', 'Dark', 'Satellite', 'Hybrid', 'Terrain'] as const) {
      const button = styleBar.getByRole('button', { name: style, exact: true })
      if (style !== 'Street') await button.click()
      await expect(button).toHaveAttribute('aria-pressed', 'true')
      await expect(styleBar).toHaveAttribute('data-map-tiles', 'ready', { timeout: 18000 })
      evidence[style] = await nativeMapSurface(page, style === 'Satellite' || style === 'Hybrid')
    }
    await page.reload()
    await expect(styleBar.getByRole('button', { name: 'Terrain', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect([...provider.tiles].some(([key, count]) => key.startsWith('200 image/') && count > 0)).toBe(true)
    expect([...provider.failures]).toEqual([])
    await testInfo.attach('cold-mobile-native-google-map', {
      contentType: 'application/json',
      body: JSON.stringify({
        styles: evidence,
        tileResponses: Object.fromEntries(provider.tiles),
        browserFailures: [...provider.failures],
      }, null, 2),
    })
  } finally {
    await context.close()
  }
})
