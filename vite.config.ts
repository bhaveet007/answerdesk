import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// `vite build --mode server` makes the copy the Node server hands out: same pages, but talking HTTP.
export default defineConfig(({ mode }) => ({
  root: 'web',
  plugins: [react()],
  define: { __DEMO__: JSON.stringify(mode !== 'server') },
  build: { outDir: mode === 'server' ? 'dist-server' : 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
  worker: { format: 'es' as const },
  server: { proxy: { '/api': 'http://127.0.0.1:8787' } },
  test: { root: '.', include: ['test/**/*.test.ts'] },
}));
