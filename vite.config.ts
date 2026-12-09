import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: process.env.VITE_HOST?.trim() || '127.0.0.1',
    port: 5852,
    strictPort: true,
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api':
        process.env.VITE_API_PROXY_TARGET?.trim() || 'http://127.0.0.1:5853',
    },
  },
  preview: {
    host: process.env.VITE_HOST?.trim() || '127.0.0.1',
    port: 5852,
    strictPort: true,
    allowedHosts: ['.ts.net'],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
