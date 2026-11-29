import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Mini App раздаётся Worker'ом с корня. В разработке API и WebSocket проксируются
// на `wrangler dev` (порт 8787). Без Worker'а работает демо-режим: /?mock=1.
export default defineConfig({
  base: '/',
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', ws: true, changeOrigin: true },
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
});
