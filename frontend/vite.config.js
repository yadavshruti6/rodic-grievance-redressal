import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // Local dev: the API runs on :4000 (see backend README).
      '/api': 'http://localhost:4000',
    },
  },
  preview: { port: 4173 },
});
