import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { registerSW } from 'virtual:pwa-register'
import '@fontsource-variable/inter'
import '@fontsource/sora/600.css'
import '@fontsource/sora/700.css'
import { AuthProvider } from './lib/auth'
import { initLook, initMotion } from './lib/theme'
import { ErrorBoundary, Toaster, ConfirmHost, toast } from './components/ui'
import App from './App'
import './index.css'

initLook()
initMotion()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,          // 1 Min „frisch" → Tab-Wechsel sofort ohne Reload
      gcTime: 30 * 60_000,        // 30 Min im Cache halten
      refetchOnWindowFocus: false,
      retry: 1
    }
  }
})

// Neue Version: von selbst übernehmen, sobald es nicht stört – sonst lief die App
// tagelang „alt" weiter, weil der Hinweis übersehen wurde. Nur mitten im Training oder
// bei offenem Eingabe-Sheet wird gewartet (mit Hinweis) und danach nachgeholt.
const busy = () => /^\/(workout\/run|ausdauer\/live)/.test(location.pathname)
  || !!document.querySelector('[role="dialog"], [role="alertdialog"]')
let updateTimer: number | undefined
const updateSW = registerSW({
  onNeedRefresh() {
    if (!busy()) { updateSW(true); return }
    toast('Neue Version verfügbar', { kind: 'info', actionLabel: 'Aktualisieren', ms: 10 * 60_000, undo: () => updateSW(true) })
    window.clearInterval(updateTimer)
    updateTimer = window.setInterval(() => { if (!busy()) { window.clearInterval(updateTimer); updateSW(true) } }, 5000)
  },
  onRegisteredSW(_url, reg) {
    if (!reg) return
    const check = () => { reg.update().catch(() => { /* offline */ }) }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
    window.setInterval(check, 30 * 60_000)
  }
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <AuthProvider>
            <App />
            <Toaster />
            <ConfirmHost />
          </AuthProvider>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  </React.StrictMode>
)
