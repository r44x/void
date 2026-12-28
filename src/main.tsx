import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-700.css'
import '@fontsource/jetbrains-mono/latin-ext-400.css'
import '@fontsource/jetbrains-mono/latin-ext-700.css'
import './styles.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { startServiceWorker } from './pwa.ts'
import { startStore } from './sync/store.ts'

startServiceWorker()

const root = createRoot(document.getElementById('root')!)

// The data on this device is loaded before the first paint, so screens never flash empty.
startStore().then(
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
