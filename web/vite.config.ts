import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    // Emit the AudioWorklet processor as a real file. Inlining it as a base64
    // data: URI (the default for small assets) breaks audioWorklet.addModule(),
    // which needs a fetchable same-origin module URL.
    assetsInlineLimit: 0,
  },
})
