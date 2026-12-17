import type { ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { normalizeBaseUrl } from './src/core/apiPath.js';

export const base = normalizeBaseUrl(process.env.VITE_BASE_PATH);
const host = process.env.VITE_HOST?.trim() || '127.0.0.1';
const apiProxyTarget =
  process.env.VITE_API_PROXY_TARGET?.trim() || 'http://127.0.0.1:5853';

const proxy: Record<string, string | ProxyOptions> = {
  '/api': apiProxyTarget,
};

if (base !== '/') {
  const basePrefix = base.slice(0, -1);
  proxy[`${base}api`] = {
    target: apiProxyTarget,
    rewrite: (reqPath: string) =>
      reqPath.startsWith(`${basePrefix}/`)
        ? reqPath.slice(basePrefix.length)
        : reqPath,
  };
}

export default defineConfig({
  base,
  plugins: [react()],
  server: {
    host,
    port: 5852,
    strictPort: true,
    allowedHosts: ['.ts.net'],
    proxy,
  },
  preview: {
    host,
    port: 5852,
    strictPort: true,
    allowedHosts: ['.ts.net'],
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
});
