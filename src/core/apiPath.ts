export const DEFAULT_APP_BASE_URL = '/boxing-mate/';

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const WHITESPACE_RE = /\s/;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const MAX_PATH_LENGTH = 2048;

function hasTraversalSegment(pathPart: string): boolean {
  if (/%2e%2e/i.test(pathPart)) {
    return true;
  }
  const segments = pathPart.split('/');
  for (const segment of segments) {
    const lowered = segment.toLowerCase();
    if (lowered === '..' || lowered === '.%2e' || lowered === '%2e.') {
      return true;
    }
  }
  return false;
}

function splitPathAndSuffix(rawPath: string): { pathPart: string; suffix: string } {
  const qIndex = rawPath.indexOf('?');
  const hIndex = rawPath.indexOf('#');
  let splitIndex = rawPath.length;
  if (qIndex >= 0 && qIndex < splitIndex) {
    splitIndex = qIndex;
  }
  if (hIndex >= 0 && hIndex < splitIndex) {
    splitIndex = hIndex;
  }
  return {
    pathPart: rawPath.slice(0, splitIndex),
    suffix: rawPath.slice(splitIndex),
  };
}

/**
 * Pure, DOM-free base URL normalizer returning `'/'` or `'/<prefix>/'`.
 * Falls back to `'/boxing-mate/'` when missing, empty, or unsafe.
 */
export function normalizeBaseUrl(baseUrl?: string): string {
  if (typeof baseUrl !== 'string') {
    return DEFAULT_APP_BASE_URL;
  }
  if (CONTROL_CHAR_RE.test(baseUrl)) {
    return DEFAULT_APP_BASE_URL;
  }

  const trimmed = baseUrl.trim();
  if (trimmed === '') {
    return DEFAULT_APP_BASE_URL;
  }
  if (
    trimmed.length > MAX_PATH_LENGTH ||
    WHITESPACE_RE.test(trimmed) ||
    trimmed.includes('\\') ||
    trimmed.includes('?') ||
    trimmed.includes('#') ||
    trimmed.includes('://') ||
    trimmed.includes('//')
  ) {
    return DEFAULT_APP_BASE_URL;
  }

  if (trimmed === '/') {
    return '/';
  }

  const stripped = trimmed.replace(/^\/|\/$/g, '');
  if (stripped === '') {
    return '/';
  }
  if (hasTraversalSegment(stripped)) {
    return DEFAULT_APP_BASE_URL;
  }

  const segments = stripped.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.') {
      return DEFAULT_APP_BASE_URL;
    }
  }

  return `/${stripped}/`;
}

/**
 * Resolves an app-relative API or asset path against a Vite `BASE_URL`
 * while normalizing slashes and rejecting unsafe schemes or traversal tokens.
 */
export function resolveAppPath(
  relativePath: string,
  baseUrl: string = DEFAULT_APP_BASE_URL,
): string {
  const normalizedBase = normalizeBaseUrl(baseUrl);
  if (typeof relativePath !== 'string' || CONTROL_CHAR_RE.test(relativePath)) {
    return normalizedBase;
  }

  const trimmed = relativePath.trim();
  if (trimmed === '' || trimmed === '/') {
    return normalizedBase;
  }
  if (
    trimmed.length > MAX_PATH_LENGTH ||
    WHITESPACE_RE.test(trimmed) ||
    trimmed.includes('\\') ||
    trimmed.startsWith('//') ||
    SCHEME_PREFIX_RE.test(trimmed)
  ) {
    return normalizedBase;
  }

  const { pathPart, suffix } = splitPathAndSuffix(trimmed);
  if (pathPart.includes('//')) {
    return normalizedBase;
  }

  const cleanPathPart = pathPart.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  if (hasTraversalSegment(cleanPathPart)) {
    return normalizedBase;
  }

  const resolved = `${normalizedBase}${cleanPathPart}${suffix}`;
  return resolved.length <= MAX_PATH_LENGTH ? resolved : normalizedBase;
}
