import type { Connect, Plugin, ProxyOptions } from 'vite';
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

function splitReqUrl(url: string): { pathname: string; suffix: string } {
  const qIdx = url.indexOf('?');
  const hIdx = url.indexOf('#');
  let splitIdx = url.length;
  if (qIdx >= 0 && qIdx < splitIdx) {
    splitIdx = qIdx;
  }
  if (hIdx >= 0 && hIdx < splitIdx) {
    splitIdx = hIdx;
  }
  return {
    pathname: url.slice(0, splitIdx),
    suffix: url.slice(splitIdx),
  };
}

function createTailscaleStrippedPathMiddleware(
  resolvedBase: string,
): Connect.NextHandleFunction {
  const normalizedBase = resolvedBase.endsWith('/')
    ? resolvedBase
    : `${resolvedBase}/`;
  const baseWithoutTrailingSlash = normalizedBase.slice(0, -1);

  return (req, _res, next) => {
    const rawUrl = req.url;
    if (
      normalizedBase === '/' ||
      typeof rawUrl !== 'string' ||
      !rawUrl.startsWith('/') ||
      rawUrl.startsWith('//')
    ) {
      next();
      return;
    }

    const { pathname, suffix } = splitReqUrl(rawUrl);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      next();
      return;
    }
    if (pathname.startsWith(normalizedBase)) {
      next();
      return;
    }
    if (pathname === baseWithoutTrailingSlash) {
      req.url = `${normalizedBase}${suffix}`;
      next();
      return;
    }

    req.url = `${baseWithoutTrailingSlash}${rawUrl}`;
    next();
  };
}

function tailscaleStrippedPathPlugin(): Plugin {
  let resolvedBase = base;

  return {
    name: 'boxing-mate:tailscale-stripped-path',
    configResolved(config) {
      resolvedBase = config.base;
    },
    configureServer(server) {
      if (resolvedBase !== '/') {
        server.middlewares.use(
          createTailscaleStrippedPathMiddleware(resolvedBase),
        );
      }
    },
    configurePreviewServer(server) {
      if (resolvedBase !== '/') {
        server.middlewares.use(
          createTailscaleStrippedPathMiddleware(resolvedBase),
        );
      }
    },
  };
}

export default defineConfig({
  base,
  plugins: [react(), tailscaleStrippedPathPlugin()],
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
