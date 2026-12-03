import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  workers: 1,
  timeout: 150_000,
  use: {
    baseURL: process.env.BREATHEPATH_URL || 'http://localhost:5173',
    channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome',
    viewport: { width: 1440, height: 920 },
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
})
