import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_BASE_URL,
  normalizeBaseUrl,
  resolveAppPath,
} from '../apiPath';

describe('apiPath (normalizeBaseUrl & resolveAppPath)', () => {
  it('normalizes base URLs with leading and trailing slashes and handles root "/"', () => {
    expect(DEFAULT_APP_BASE_URL).toBe('/boxing-mate/');
    expect(normalizeBaseUrl()).toBe('/boxing-mate/');
    expect(normalizeBaseUrl('')).toBe('/boxing-mate/');
    expect(normalizeBaseUrl('   ')).toBe('/boxing-mate/');
    expect(normalizeBaseUrl('/')).toBe('/');
    expect(normalizeBaseUrl('/boxing-mate')).toBe('/boxing-mate/');
    expect(normalizeBaseUrl('boxing-mate')).toBe('/boxing-mate/');
    expect(normalizeBaseUrl('boxing-mate/')).toBe('/boxing-mate/');
    expect(normalizeBaseUrl(' /apps/boxing-mate ')).toBe('/apps/boxing-mate/');
    expect(normalizeBaseUrl('/boxing_mate-v1.0')).toBe('/boxing_mate-v1.0/');
  });

  it('rejects unsafe or malformed base URLs (schemes, ":", "%", traversal, invalid segment chars) back to /boxing-mate/', () => {
    for (const unsafe of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://evil.com/boxing-mate',
      'https://evil.example.com/boxing-mate',
      'https:evil',
      '//evil.example.com',
      '///',
      '/boxing-mate//',
      '/boxing-mate/..',
      '/boxing-mate/.',
      '/boxing-mate/../other',
      '/boxing-mate/%2e%2e',
      '/boxing-mate/..%2fsecret',
      '/boxing-mate/foo%20bar',
      '/boxing-mate/./sub',
      '/boxing-mate\\evil',
      '/boxing-mate?x=1',
      '/boxing-mate#frag',
      '/boxing-mate/bad$seg',
      '/boxing-mate\u0000',
      '/boxing mate',
    ]) {
      expect(normalizeBaseUrl(unsafe)).toBe('/boxing-mate/');
    }
  });

  it('resolves app paths cleanly against /boxing-mate/, custom bases, and root "/"', () => {
    expect(resolveAppPath('api/summary', '/boxing-mate/')).toBe(
      '/boxing-mate/api/summary',
    );
    expect(resolveAppPath('/api/tts', '/')).toBe('/api/tts');
    expect(resolveAppPath('/api/health', '/boxing-mate/')).toBe(
      '/boxing-mate/api/health',
    );
    expect(resolveAppPath('api/health')).toBe('/boxing-mate/api/health');
    expect(resolveAppPath('api/health', 'boxing-mate')).toBe(
      '/boxing-mate/api/health',
    );
    expect(resolveAppPath('./api/tts', '/boxing-mate')).toBe(
      '/boxing-mate/api/tts',
    );
    expect(resolveAppPath('api/tts?voice=1#fast', '/boxing-mate/')).toBe(
      '/boxing-mate/api/tts?voice=1#fast',
    );
    expect(resolveAppPath('', '/boxing-mate/')).toBe('/boxing-mate/');
    expect(resolveAppPath('/', '/boxing-mate/')).toBe('/boxing-mate/');
    expect(resolveAppPath('', '/')).toBe('/');
    expect(resolveAppPath('/', '/')).toBe('/');
  });

  it('rejects unsafe relative paths and encoded/decoded traversal tokens back to the normalized base URL', () => {
    for (const unsafe of [
      '//evil.example.com/api/tts',
      '///evil.example.com/api/tts',
      'javascript:alert(1)',
      'https://evil.example.com/tts',
      '../package.json',
      './../package.json',
      '.',
      'api/./secret',
      'api/../secret',
      'api/%2e%2e/secret',
      'api/.%2e/secret',
      'api/..%2fsecret',
      'api/%2f..%2fsecret',
      'api/%252e%252e/secret',
      'api/%5csecret',
      'api/tts%ZZ',
      'api/tts\\evil',
      'api/tts\u0000evil',
      'api/with space',
    ]) {
      expect(resolveAppPath(unsafe, '/boxing-mate/')).toBe('/boxing-mate/');
      expect(resolveAppPath(unsafe, '/')).toBe('/');
    }
  });
});
