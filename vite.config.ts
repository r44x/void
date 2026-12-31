import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  plugins: [
    react(),
    VitePWA({
      // Our own worker (src/sw.ts): offline app shell plus background sync.
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'VOID',
        short_name: 'VOID',
        description: 'Weather, feeds, task lists and a wall of things to keep, on your own server.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#0B0B0C',
        theme_color: '#0B0B0C',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
        // Lets other apps share to VOID: pictures, files, links and text land on the Vision wall. The service
        // worker answers this address (src/sw.ts); the field names here are the ones it reads.
        share_target: {
          action: '/share',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: { title: 'title', text: 'text', url: 'url', files: [{ name: 'files', accept: ['*/*'] }] },
        },
        // What a long press on the installed app's icon offers. Their pictures come from scripts/make-shortcut-icons.mjs.
        shortcuts: [
          { name: 'Add task', url: '/lists?add', icons: [{ src: 'shortcut-add.png', sizes: '192x192', type: 'image/png' }] },
          { name: 'Lists', url: '/lists', icons: [{ src: 'shortcut-lists.png', sizes: '192x192', type: 'image/png' }] },
          { name: 'Weather', url: '/weather', icons: [{ src: 'shortcut-weather.png', sizes: '192x192', type: 'image/png' }] },
          { name: 'Feeds', url: '/feeds', icons: [{ src: 'shortcut-feeds.png', sizes: '192x192', type: 'image/png' }] },
        ],
      },
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,txt}'],
      },
    }),
  ],
  server: {
    proxy: { '/api': 'http://localhost:8080' },
  },
})
