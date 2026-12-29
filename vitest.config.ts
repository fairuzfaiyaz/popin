import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: { bindings: { ADMIN_PASSWORD: 'correct horse' } },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
})
