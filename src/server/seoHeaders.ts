export const PRIVATE_NOINDEX_PREFIXES = [
  '/admin-portal',
  '/my-bookings',
  '/track',
  '/agency',
  '/api',
] as const;

export function normalizePathname(rawPath: string): string {
  const pathOnly = rawPath.split(/[?#]/, 1)[0] || '/';
  const collapsed = pathOnly.replace(/\/+$/, '');
  return collapsed || '/';
}

export function hasTrackQuery(
  query?: Record<string, unknown> | string | URLSearchParams,
): boolean {
  if (!query) return false;

  if (typeof query === 'string') {
    const raw = query.startsWith('?') ? query.slice(1) : query;
    return new URLSearchParams(raw).has('track');
  }

  if (query instanceof URLSearchParams) {
    return query.has('track');
  }

  return Object.prototype.hasOwnProperty.call(query, 'track');
}

export function shouldApplyNoIndexHeader(
  rawPath: string,
  query?: Record<string, unknown> | string | URLSearchParams,
): boolean {
  const normalized = normalizePathname(rawPath);

  for (const prefix of PRIVATE_NOINDEX_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return true;
    }
  }

  if (hasTrackQuery(query)) {
    return true;
  }

  return false;
}

export function applySeoResponseHeaders(
  rawPath: string,
  query: Record<string, unknown> | string | URLSearchParams | undefined,
  setHeader: (name: string, value: string) => void,
): boolean {
  if (shouldApplyNoIndexHeader(rawPath, query)) {
    setHeader('X-Robots-Tag', 'noindex, nofollow');
    return true;
  }
  return false;
}
