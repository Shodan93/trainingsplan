import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Fitness',
        short_name: 'Fitness',
        description: 'Fitness-App – Training, Gewicht & Kalorien',
        theme_color: '#141110',
        background_color: '#141110',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        lang: 'de',
        // Kurzbefehle (langes Drücken auf das App-Symbol, Android) – öffnen direkt den Eintrag
        shortcuts: [
          { name: 'Gewicht eintragen', short_name: 'Gewicht', url: '/?neu=gewicht' },
          { name: 'Kalorien eintragen', short_name: 'Kalorien', url: '/?neu=kalorien' },
          { name: 'Barcode scannen', short_name: 'Scannen', url: '/kalorien?add=scan' },
          { name: 'Training starten', short_name: 'Training', url: '/workout' }
        ],
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
        ]
      },
      workbox: {
        cleanupOutdatedCaches: true,
        // App-Hülle samt Schriften vorab speichern, damit sie auch ohne Netz startet
        globPatterns: ['**/*.{js,css,html,svg,png}', '**/inter-latin-wght-normal*.woff2', '**/sora-latin-*.woff2'],
        navigateFallbackDenylist: [/^\/rest\//, /supabase/],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.href.includes('supabase.co'),
            handler: 'NetworkFirst',
            options: { cacheName: 'supabase-api', networkTimeoutSeconds: 8 }
          }
        ]
      }
    })
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-data': ['@supabase/supabase-js', '@tanstack/react-query']
        }
      }
    }
  },
  server: { port: 5173, host: true }
})
