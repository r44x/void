import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/jetbrains-mono/latin-ext-400.css'
import '@fontsource/jetbrains-mono/latin-ext-500.css'
import '@fontsource/ibm-plex-mono/latin-400.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import '@fontsource/ibm-plex-mono/latin-ext-400.css'
import '@fontsource/ibm-plex-mono/latin-ext-500.css'
import '@fontsource/atkinson-hyperlegible-mono/latin-400.css'
import '@fontsource/atkinson-hyperlegible-mono/latin-500.css'
import '@fontsource/atkinson-hyperlegible-mono/latin-ext-400.css'
import '@fontsource/atkinson-hyperlegible-mono/latin-ext-500.css'
import '@fontsource/atkinson-hyperlegible-next/latin-400.css'
import '@fontsource/atkinson-hyperlegible-next/latin-500.css'
import '@fontsource/atkinson-hyperlegible-next/latin-ext-400.css'
import '@fontsource/atkinson-hyperlegible-next/latin-ext-500.css'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-400-italic.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/inter/latin-ext-400.css'
import '@fontsource/inter/latin-ext-500.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { showRememberedAppearance } from './appearanceStore.ts'
import { startServiceWorker } from './pwa.ts'
import { startFeeds } from './feeds/store.ts'
import { startStore } from './sync/store.ts'
import { startVision } from './vision/start.ts'

showRememberedAppearance()
startServiceWorker()
clearRetired()

/**
 * Culture, shelves for films, series and books, was in 0.5.0 only. This drops what it kept on a device
 * outside the synced records (those go in openLocalDb): its posters, and which shelf was last open.
 */
function clearRetired(): void {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith('void.culture.')) localStorage.removeItem(key)
    void globalThis.caches?.delete('void-posters')
  } catch {
    // Storage that cannot be reached holds nothing to clear.
  }
}

const root = createRoot(document.getElementById('root')!)

// The data on this device is loaded before the first paint, so screens never flash empty.
startStore()
  .then(async (db) => {
    await startFeeds(db)
    startVision(db)
  })
  .then(
    () =>
      root.render(
        <StrictMode>
          <App />
        </StrictMode>,
      ),
    (error: unknown) => {
      console.error(error)
      root.render(
        <p className="fatal">
          VOID could not open its storage on this device. Private browsing windows and full disks are the usual causes.
        </p>,
      )
    },
  )
