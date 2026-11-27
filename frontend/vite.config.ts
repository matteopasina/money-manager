import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import mkcert from 'vite-plugin-mkcert'

export default defineConfig(({ command, mode }) => ({
  // mkcert serves the dev server over https://localhost:5173 with a
  // locally-trusted cert (via the system mkcert CA) — required because
  // Enable Banking rejects http:// redirect URLs, even for localhost.
  plugins: [react(), ...(command === 'serve' && mode !== 'test' ? [mkcert()] : [])],
  optimizeDeps: {
    include: ['react-plotly.js/factory', 'plotly.js/dist/plotly-basic.min.js'],
  },
  server: {
    proxy: {
      // API_PROXY_TARGET lets a second dev instance point at another backend (e.g. a demo DB).
      '/api': process.env.API_PROXY_TARGET ?? 'http://localhost:8000',
    },
  },
  build: {
    outDir: '../backend/static/dist',
    emptyOutDir: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/__tests__/setup.ts'],
  },
}))
