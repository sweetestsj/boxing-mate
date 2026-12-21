import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_BASE_URL,
  isRelativeBackendEndpoint,
  normalizeBaseUrl,
  resolveAppPath,
} from '../apiPath';

describe('apiPath (normalizeBaseUrl & resolveAppPath)', () => {
  it('normalizes base URLs with leading and trailing slashes and handles root "/"', () => {
    expect(DEFAULT_APP_BASE_URL).toBe('/boxingmate/');
    expect(normalizeBaseUrl()).toBe('/boxingmate/');
    expect(normalizeBaseUrl('')).toBe('/boxingmate/');
    expect(normalizeBaseUrl('   ')).toBe('/boxingmate/');
    expect(normalizeBaseUrl('/')).toBe('/');
    expect(normalizeBaseUrl('/boxingmate')).toBe('/boxingmate/');
    expect(normalizeBaseUrl('boxingmate')).toBe('/boxingmate/');
    expect(normalizeBaseUrl('boxingmate/')).toBe('/boxingmate/');
    expect(normalizeBaseUrl(' /apps/boxingmate ')).toBe('/apps/boxingmate/');
    expect(normalizeBaseUrl('/boxing_mate-v1.0')).toBe('/boxing_mate-v1.0/');
  });

  it('rejects unsafe or malformed base URLs (schemes, ":", "%", traversal, invalid segment chars) back to /boxingmate/', () => {
    for (const unsafe of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'http://evil.com/boxingmate',
      'https://evil.example.com/boxingmate',
      'https:evil',
      '//evil.example.com',
      '///',
      '/boxingmate//',
      '/boxingmate/..',
      '/boxingmate/.',
      '/boxingmate/../other',
      '/boxingmate/%2e%2e',
      '/boxingmate/..%2fsecret',
      '/boxingmate/foo%20bar',
      '/boxingmate/./sub',
      '/boxingmate\\evil',
      '/boxingmate?x=1',
      '/boxingmate#frag',
      '/boxingmate/bad$seg',
      '/boxingmate\u0000',
      '/boxing mate',
    ]) {
      expect(normalizeBaseUrl(unsafe)).toBe('/boxingmate/');
    }
  });

  it('resolves app paths cleanly against /boxingmate/, custom bases, and root "/"', () => {
    expect(resolveAppPath('api/summary', '/boxingmate/')).toBe(
      '/boxingmate/api/summary',
    );
    expect(resolveAppPath('/api/tts', '/')).toBe('/api/tts');
    expect(resolveAppPath('/api/health', '/boxingmate/')).toBe(
      '/boxingmate/api/health',
    );
    expect(resolveAppPath('api/health')).toBe('/boxingmate/api/health');
    expect(resolveAppPath('api/health', 'boxingmate')).toBe(
      '/boxingmate/api/health',
    );
    expect(resolveAppPath('./api/tts', '/boxingmate')).toBe(
      '/boxingmate/api/tts',
    );
    expect(resolveAppPath('api/tts?voice=1#fast', '/boxingmate/')).toBe(
      '/boxingmate/api/tts?voice=1#fast',
    );
    expect(resolveAppPath('', '/boxingmate/')).toBe('/boxingmate/');
    expect(resolveAppPath('/', '/boxingmate/')).toBe('/boxingmate/');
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
      expect(resolveAppPath(unsafe, '/boxingmate/')).toBe('/boxingmate/');
      expect(resolveAppPath(unsafe, '/')).toBe('/');
    }
  });

  it('identifies strictly relative single-slash backend endpoints via isRelativeBackendEndpoint', () => {
    expect(isRelativeBackendEndpoint('/boxingmate/api/tts')).toBe(true);
    expect(isRelativeBackendEndpoint('/api/summary')).toBe(true);
    expect(isRelativeBackendEndpoint('//evil.example.com/api/tts')).toBe(false);
    expect(isRelativeBackendEndpoint('https://thirdparty.example.com/tts')).toBe(false);
    expect(isRelativeBackendEndpoint('http://127.0.0.1:8880/api/tts')).toBe(false);
    expect(isRelativeBackendEndpoint('api/tts')).toBe(false);
    expect(isRelativeBackendEndpoint('/api\\evil')).toBe(false);
    expect(isRelativeBackendEndpoint('/api/tts\n')).toBe(false);
  });
});
