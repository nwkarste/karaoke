import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// When developing with `npm run dev`, the page is served by Vite — a
// different origin than the Python server. The app's serverUrl defaults to
// the page origin, so API + WebSocket calls would hit Vite, which can't serve
// them (Vite reserves its own WebSocket for HMR, so /ws hangs). This proxy
// forwards /api and /ws to the Python server (`karaoke serve`) so the dev
// server works end-to-end. Override the target with VITE_API_TARGET
// (e.g. VITE_API_TARGET=https://localhost:8443 for an HTTPS server).
const API_TARGET = process.env.VITE_API_TARGET || 'http://localhost:8000'
const targetIsHttps = API_TARGET.startsWith('https')

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // Emit the AudioWorklet processor as a real file. Inlining it as a base64
    // data: URI (the default for small assets) breaks audioWorklet.addModule(),
    // which needs a fetchable same-origin module URL.
    assetsInlineLimit: 0,
  },
  server: {
    proxy: {
      '/api': { target: API_TARGET, changeOrigin: true, secure: targetIsHttps },
      '/ws': { target: API_TARGET, ws: true, changeOrigin: true, secure: targetIsHttps },
    },
  },
})
