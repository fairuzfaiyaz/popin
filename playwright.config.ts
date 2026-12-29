import { defineConfig } from '@playwright/test'

// Each run looks like a new visitor, so running the tests often does not trip the hourly limits.
const visitor = `10.${Math.floor(Date.now() / 65536) % 256}.${Math.floor(Date.now() / 256) % 256}.${Date.now() % 256}`

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  use: {
    baseURL: 'http://localhost:4173',
    extraHTTPHeaders: { 'CF-Connecting-IP': visitor },
    // The whole browser rather than Playwright's cut-down one, which cannot show notifications.
    ...(process.env.CHROME_PATH
      ? { launchOptions: { executablePath: process.env.CHROME_PATH } }
      : { channel: 'chromium' }),
    contextOptions: { reducedMotion: 'reduce' },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run build && npm run preview -- --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
  },
})
