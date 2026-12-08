import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        topologyEditor: fileURLToPath(new URL('./topology-editor.html', import.meta.url)),
        topologyPreview: fileURLToPath(new URL('./topology-preview.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5273,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/topo-api': { target: 'http://127.0.0.1:8790', rewrite: p => p.replace(/^\/topo-api/, '/api') },
    },
  },
});
