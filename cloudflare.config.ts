import { bindings, defineConfig, exports } from 'cf/config'
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'popin',
    compatibilityDate: '2026-12-01',
    entrypoint,
    observability: { enabled: true },
    assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*'] },
    env: { ADMIN_PASSWORD: bindings.secret() },
    exports: {
      Room: exports.durableObject({ storage: 'sqlite' }),
      Directory: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
