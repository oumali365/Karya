export const AGENCY_LOGO_BUCKET = 'agency-logos';
export const AGENCY_LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB

export const ALLOWED_AGENCY_LOGO_MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
};

export const AGENCY_LOGO_ACCEPT_ATTR = 'image/png,image/webp,image/jpeg';

const LOGO_STORAGE_PATH_RE =
  /^logos\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|webp|jpg)$/i;

export function getAgencyLogoExtensionForMime(contentType: unknown): string | null {
  if (typeof contentType !== 'string') return null;
  const normalized = contentType.trim().toLowerCase();
  return ALLOWED_AGENCY_LOGO_MIME_TO_EXT[normalized] ?? null;
}

export function isValidAgencyLogoStoragePath(
  rawPath: unknown,
  expectedAgencyId?: string,
): rawPath is string {
  if (typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('\\')) return false;

  const match = LOGO_STORAGE_PATH_RE.exec(trimmed);
  if (!match) return false;

  if (expectedAgencyId) {
    return match[1].toLowerCase() === expectedAgencyId.trim().toLowerCase();
  }
  return true;
}

function isUsableBaseUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  const clean = rawUrl.trim();
  return (
    /^https?:\/\//i.test(clean) &&
    !clean.includes('unconfigured') &&
    !clean.includes('your-project') &&
    !clean.includes('example.com')
  );
}

/**
 * Resolves a stored agency logo path (logos/<agency_id>/<uuid>.<ext>) or safe URL
 * into a displayable HTTPS URL, returning null for invalid, unsafe, or SVG inputs.
 */
export function resolveAgencyLogoDisplayUrl(
  rawLogo: unknown,
  supabaseBaseUrl?: string | null,
): string | null {
  if (typeof rawLogo !== 'string') return null;
  const trimmed = rawLogo.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('local://') ||
    lower.endsWith('.svg') ||
    lower.includes('.svg?')
  ) {
    return null;
  }

  if (isValidAgencyLogoStoragePath(trimmed)) {
    if (!isUsableBaseUrl(supabaseBaseUrl)) {
      return null;
    }
    const base = supabaseBaseUrl.trim().replace(/\/+$/, '');
    return `${base}/storage/v1/object/public/${AGENCY_LOGO_BUCKET}/${trimmed.toLowerCase()}`;
  }

  if (/^https:\/\//i.test(trimmed) || /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(trimmed)) {
    return trimmed;
  }

  return null;
}
