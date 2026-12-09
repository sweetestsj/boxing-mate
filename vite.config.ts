import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5852,
    strictPort: true,
    allowedHosts: ['.ts.net'],
    proxy: {
      '/api': 'http://127.0.0.1:5853',
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 5852,
    strictPort: true,
    allowedHosts: ['.ts.net'],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
