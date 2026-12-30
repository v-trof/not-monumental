import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = 'http://127.0.0.1:5199'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5198,
    strictPort: true,
    proxy: { '/api': api, '/lsp': { target: api, ws: true } },
    // Plans are saved into the workspace while you type; that must not reload the page.
    watch: { ignored: ['**/workspace/**'] },
  },
  worker: { format: 'es' },
  build: { target: 'es2023', chunkSizeWarningLimit: 5000 },
})
