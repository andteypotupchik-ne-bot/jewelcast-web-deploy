import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Сборка без vite-plugin-singlefile: Vite выпускает хешированные ассеты в dist/assets,
// public/ копируется как есть (sw.js, manifest.webmanifest, иконки, шрифты).
// CSP на сервере разрешает script-src/style-src 'self' (плюс хеши инлайнов из index.html).
export default defineConfig({
  plugins: [react()],
  build: {
    // В продакшене исходники не торчат в .map-файлах.
    sourcemap: false,
  },
  worker: {
    // Воркеры создаются как new Worker(url, { type: 'module' }).
    format: 'es',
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
