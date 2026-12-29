import { cloudflare } from '@cloudflare/vite-plugin'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** Fetches the 3D code and the number's font along with the app instead of one after the other. */
const preloadGlass: Plugin = {
  name: 'preload-glass',
  transformIndexHtml: {
    order: 'post',
    handler: (_html, { bundle }) => {
      const files = Object.keys(bundle ?? {})
      const glass = files.find((file) => /\/glass-[^/]*\.js$/.test(file))
      const font = files.find((file) => /\/geist-latin-wght-normal-[^/]*\.woff2$/.test(file))
      return [
        ...(font
          ? [
              {
                tag: 'link',
                attrs: { rel: 'preload', href: `/${font}`, as: 'font', type: 'font/woff2', crossorigin: '' },
              },
            ]
          : []),
        ...(glass
          ? [
              {
                tag: 'link',
                attrs: { rel: 'modulepreload', href: `/${glass}`, crossorigin: '', fetchpriority: 'low' },
              },
            ]
          : []),
      ]
    },
  },
}

export default defineConfig({ plugins: [react(), cloudflare(), preloadGlass] })
