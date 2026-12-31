import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server runs at http://localhost:5173 and proxies the API to Django.
// The production build is emitted with /static/ asset URLs so Django can serve
// it directly from frontend/dist (see backend/editor_project/urls.py).
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/static/' : '/',
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2500,
  },
}));
