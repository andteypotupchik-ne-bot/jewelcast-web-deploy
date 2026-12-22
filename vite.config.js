import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    // В продакшене исходники не торчат в .map-файлах (CSP-хеши считаются по index.html).
    sourcemap: false,
  },
  server: {
    fs: {
      // Never expose server data, backups, docs, scripts, tools, env files or manifests via dev server.
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem}',
        '**/.git/**',
        '**/backups/**',
        '**/server/data/**',
        '**/tools/**',
        '**/docs/**',
        '**/scripts/**',
        '**/.env*',
        '**/package*.json',
      ],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: false,
      },
    },
  },
})
