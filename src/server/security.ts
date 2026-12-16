import crypto from 'node:crypto';
import { getHeader, normalizeIp, type ApiRequest, type ApiResponse } from './http.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';

export const ADMIN_COOKIE_NAME = 'karya_admin_session';
export const AGENCY_COOKIE_NAME = 'karya_agency_session';
export const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
export const AGENCY_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export const getSessionSecret = (): string => {
  const secret = process.env.ADMIN_SESSION_SECRET?.trim();
  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';

  if (isProduction) {
    if (!secret || secret.length < 32) {
      throw new Error(
        '[SECURITY ERROR] ADMIN_SESSION_SECRET is mandatory in production and must be a secure string of at least 32 characters.',
      );
    }
    return secret;
  }

  if (secret) {
    return secret;
  }

  return 'karya-local-dev-fallback-secret-key-32bytes-min';
};

export const getVoucherSigningSecret = (): string => {
  const dedicated = process.env.VOUCHER_SIGNING_SECRET?.trim();
  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';

  if (isProduction) {
    if (!dedicated || dedicated.length < 32) {
      throw new Error(
        '[SECURITY ERROR] VOUCHER_SIGNING_SECRET is mandatory in production and must be a secure string of at least 32 characters.',
      );
    }
    return dedicated;
  }

  if (dedicated) {
    return dedicated;
  }

  return getSessionSecret();
};

export const getRateLimitSecret = (): string => {
  const secret = process.env.RATE_LIMIT_SECRET?.trim();
  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';

  if (isProduction) {
    if (!secret || secret.length < 32) {
      throw new Error(
        '[SECURITY ERROR] RATE_LIMIT_SECRET is mandatory in production and must be a secure string of at least 32 characters.',
      );
    }
    return secret;
  }

  if (secret) {
    return secret;
  }

  return 'karya-local-dev-fallback-rate-limit-secret-key-32bytes-min';
};

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
  unavailable?: boolean;
  notConfigured?: boolean;
}

export function normalizePhoneForRateLimit(rawPhone: string): string {
  if (!rawPhone || typeof rawPhone !== 'string') return '';
  const ascii = rawPhone
    .normalize('NFKC')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

  let digits = ascii.replace(/[^0-9]/g, '');
  if (!digits) return '';

  if (digits.startsWith('00') && digits.length > 4) {
    digits = digits.slice(2);
  }
  if (digits.startsWith('2120') && digits.length === 13) {
    digits = digits.slice(4);
  } else if (digits.startsWith('212') && digits.length === 12) {
    digits = digits.slice(3);
  } else if (digits.startsWith('0') && digits.length === 10) {
    digits = digits.slice(1);
  }

  return digits;
}

function getRateLimitScopePrefix(normalizedSegments: string[]): string {
  const rawScope = normalizedSegments.slice(0, 2).join(':') || 'rl';
  const safeScope = rawScope.replace(/[^a-z0-9:_-]/g, '');
  return (safeScope || 'rl').slice(0, 48);
}

export function normalizeRateLimitKey(rawKey: string): string {
  if (typeof rawKey !== 'string') return '';
  const nfkc = rawKey.normalize('NFKC').trim();
  if (!nfkc) return '';

  const rawSegments = nfkc.split(':');
  const normalizedSegments = rawSegments.map((seg, idx) => {
    const cleaned = seg.trim().replace(/\s+/g, ' ').toLowerCase();
    if (!cleaned) return '';

    const prev = idx > 0 ? rawSegments[idx - 1].trim().toLowerCase() : '';
    if (prev === 'phone') {
      const phone = normalizePhoneForRateLimit(cleaned);
      return phone || cleaned.replace(/[^a-z0-9]/g, '');
    }

    if (prev === 'ip' || idx === rawSegments.length - 1) {
      const ip = normalizeIp(cleaned);
      if (ip !== 'unknown') {
        return ip;
      }
    }

    return cleaned;
  });

  const canonical = normalizedSegments.join(':');
  if (!canonical) return '';

  const scope = getRateLimitScopePrefix(normalizedSegments);
  const secret = getRateLimitSecret();
  const digest = crypto.createHmac('sha256', secret).update(canonical).digest('hex');
  return `${scope}:${digest}`;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
  blockedUntil: number;
}

const rateLimitStore = new Map<string, RateLimitBucket>();

function checkRateLimitInMemory(
  key: string,
  maxAttempts = 8,
  windowMs = 15 * 60 * 1000,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const existing = rateLimitStore.get(key);

  if (existing && existing.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((existing.blockedUntil - now) / 1000),
    };
  }

  if (!existing || existing.resetAt <= now) {
    rateLimitStore.set(key, {
      count: 1,
      resetAt: now + windowMs,
      blockedUntil: 0,
    });
    return { allowed: true, retryAfterSec: 0 };
  }

  existing.count += 1;
  if (existing.count > maxAttempts) {
    const excess = existing.count - maxAttempts;
    const cooldownMs = Math.min(30 * 60 * 1000, 30_000 * Math.pow(2, Math.min(6, excess - 1)));
    existing.blockedUntil = now + cooldownMs;
    return {
      allowed: false,
      retryAfterSec: Math.ceil(cooldownMs / 1000),
    };
  }

  return { allowed: true, retryAfterSec: 0 };
}

export async function checkRateLimit(
  key: string,
  maxAttempts = 8,
  windowMs = 15 * 60 * 1000,
): Promise<RateLimitResult> {
  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';

  const hasUnknownSegment =
    typeof key === 'string' &&
    key
      .split(':')
      .some((segment) => segment.trim().toLowerCase() === 'unknown');

  if (hasUnknownSegment) {
    return { allowed: false, retryAfterSec: 60, unavailable: true };
  }

  let normalizedKey = '';
  try {
    normalizedKey = normalizeRateLimitKey(key);
  } catch (err) {
    console.error(
      '[RateLimit FailClosed] reason=rate_limit_key_normalization_failed',
      err instanceof Error ? err.name : 'UnknownError',
    );
    return { allowed: false, retryAfterSec: 60, unavailable: true };
  }
  if (!normalizedKey) {
    return { allowed: false, retryAfterSec: 60, unavailable: true };
  }

  if (!isProduction && (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test')) {
    const local = checkRateLimitInMemory(normalizedKey, maxAttempts, windowMs);
    return {
      allowed: local.allowed,
      retryAfterSec: local.retryAfterSec,
      notConfigured: false,
    };
  }

  const scope = normalizedKey.split(':')[0] || 'rate-limit';

  try {
    const supabase = getSupabaseServiceClient();
    if (!supabase) {
      if (isProduction) {
        console.error(`[RateLimit FailClosed] scope=${scope} reason=supabase_client_unavailable`);
        return {
          allowed: false,
          retryAfterSec: 60,
          unavailable: true,
        };
      }
      const local = checkRateLimitInMemory(normalizedKey, maxAttempts, windowMs);
      return {
        allowed: local.allowed,
        retryAfterSec: local.retryAfterSec,
        notConfigured: true,
      };
    }

    const { data, error } = await supabase.rpc('check_rate_limit', {
      p_key: normalizedKey,
      p_max_attempts: maxAttempts,
      p_window_ms: windowMs,
    });

    if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
      const reason = sanitizeDatabaseErrorMessage(error?.message, 'rate_limit_rpc_error');
      if (isProduction) {
        console.error(`[RateLimit FailClosed] scope=${scope} reason=${reason}`);
        return {
          allowed: false,
          retryAfterSec: 60,
          unavailable: true,
        };
      }
      console.warn(`[RateLimit Fallback InMemory] scope=${scope} reason=${reason}`);
      const local = checkRateLimitInMemory(normalizedKey, maxAttempts, windowMs);
      return { allowed: local.allowed, retryAfterSec: local.retryAfterSec };
    }

    const row = data as Record<string, unknown>;
    if (typeof row.allowed !== 'boolean') {
      if (isProduction) {
        console.error(`[RateLimit FailClosed] scope=${scope} reason=invalid_rpc_payload`);
        return {
          allowed: false,
          retryAfterSec: 60,
          unavailable: true,
        };
      }
      console.warn(`[RateLimit Fallback InMemory] scope=${scope} reason=invalid_rpc_payload`);
      const local = checkRateLimitInMemory(normalizedKey, maxAttempts, windowMs);
      return { allowed: local.allowed, retryAfterSec: local.retryAfterSec };
    }

    const retryAfterSec =
      typeof row.retry_after_sec === 'number' && Number.isFinite(row.retry_after_sec)
        ? Math.max(0, Math.ceil(row.retry_after_sec))
        : row.allowed
          ? 0
          : 60;

    return {
      allowed: row.allowed,
      retryAfterSec,
    };
  } catch (err) {
    const reason = sanitizeDatabaseErrorMessage(
      err instanceof Error ? err.message : undefined,
      'rate_limit_unexpected_error',
    );
    if (isProduction) {
      console.error(`[RateLimit FailClosed] scope=${scope} reason=${reason}`);
      return {
        allowed: false,
        retryAfterSec: 60,
        unavailable: true,
      };
    }
    console.warn(`[RateLimit Fallback InMemory] scope=${scope} reason=${reason}`);
    const local = checkRateLimitInMemory(normalizedKey, maxAttempts, windowMs);
    return { allowed: local.allowed, retryAfterSec: local.retryAfterSec };
  }
}

export async function resetRateLimit(key: string): Promise<void> {
  let normalizedKey = '';
  try {
    normalizedKey = normalizeRateLimitKey(key);
  } catch (err) {
    const reason = sanitizeDatabaseErrorMessage(
      err instanceof Error ? err.message : undefined,
      'rate_limit_key_error',
    );
    console.warn(`[RateLimit ResetWarning] reason=${reason}`);
    return;
  }
  if (!normalizedKey) return;

  rateLimitStore.delete(normalizedKey);

  const supabase = getSupabaseServiceClient();
  if (!supabase) return;

  const scope = normalizedKey.split(':')[0] || 'rate-limit';

  try {
    const { error } = await supabase.rpc('reset_rate_limit', {
      p_key: normalizedKey,
    });
    if (error) {
      const reason = sanitizeDatabaseErrorMessage(error.message, 'rate_limit_reset_error');
      console.warn(`[RateLimit ResetWarning] scope=${scope} reason=${reason}`);
    }
  } catch (err) {
    const reason = sanitizeDatabaseErrorMessage(
      err instanceof Error ? err.message : undefined,
      'rate_limit_reset_exception',
    );
    console.warn(`[RateLimit ResetWarning] scope=${scope} reason=${reason}`);
  }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function createSignedToken(subject: string, ttlMs: number): string {
  const secret = getSessionSecret();
  const expiresAt = Date.now() + ttlMs;
  const nonce = crypto.randomBytes(16).toString('hex');
  const payload = `${subject}.${expiresAt}.${nonce}`;
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

export function verifySignedToken(
  token: string | undefined,
  expectedSubject: string,
): { valid: boolean; subject: string | null } {
  const secret = getSessionSecret();
  if (!token) return { valid: false, subject: null };
  const parts = token.split('.');
  if (parts.length !== 4) return { valid: false, subject: null };
  const [subject, expiresStr, nonce, sig] = parts;
  if (subject !== expectedSubject) return { valid: false, subject: null };

  const expiresAt = Number(expiresStr);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    return { valid: false, subject: null };
  }

  const payload = `${subject}.${expiresStr}.${nonce}`;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length) return { valid: false, subject: null };
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { valid: false, subject: null };
  }

  return { valid: true, subject };
}

export function safeSecretCompare(input: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(input).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function extractSingleHost(rawHost: string | undefined): string {
  if (!rawHost) return '';
  return rawHost.split(',')[0].trim().toLowerCase();
}

function extractHostnameWithoutPort(hostHeader: string): string {
  if (!hostHeader) return '';
  if (hostHeader.startsWith('[')) {
    const closeIdx = hostHeader.indexOf(']');
    return closeIdx > 0 ? hostHeader.slice(0, closeIdx + 1).toLowerCase() : hostHeader.toLowerCase();
  }
  return hostHeader.replace(/:\d+$/, '').toLowerCase();
}

export function buildCookieAttributes(req: ApiRequest, maxAgeSeconds: number): string {
  const forwardedProto = getHeader(req, 'x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const host = extractSingleHost(getHeader(req, 'x-forwarded-host') || getHeader(req, 'host'));
  const hostname = extractHostnameWithoutPort(host);
  const isLocalHost = isLoopbackHostname(hostname);
  const originLower = getHeader(req, 'origin')?.trim().toLowerCase() || '';

  let isHttps: boolean;
  if (forwardedProto === 'https' || originLower.startsWith('https://')) {
    isHttps = true;
  } else if (forwardedProto === 'http' || originLower.startsWith('http://') || isLocalHost) {
    isHttps = false;
  } else {
    isHttps = process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  }

  return isHttps
    ? `HttpOnly; Path=/; Max-Age=${maxAgeSeconds}; Secure; SameSite=None; Partitioned`
    : `HttpOnly; Path=/; Max-Age=${maxAgeSeconds}; SameSite=Lax`;
}

export function appendSetCookie(res: ApiResponse, cookieString: string): void {
  res.setHeader('Set-Cookie', cookieString);
}

export function verifyCsrfProtection(req: ApiRequest): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const secFetchSite = getHeader(req, 'sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite !== undefined && secFetchSite !== 'same-origin') {
    return false;
  }

  const host = extractSingleHost(getHeader(req, 'x-forwarded-host') || getHeader(req, 'host'));
  if (host.includes('*')) {
    return false;
  }

  const origin = getHeader(req, 'origin')?.trim();
  const referer = getHeader(req, 'referer')?.trim();
  const forwardedProto = getHeader(req, 'x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();

  let parsedOrigin: URL | null = null;
  let hasMatchedOrigin = false;
  if (origin) {
    if (origin.toLowerCase() === 'null' || !host) {
      return false;
    }
    try {
      parsedOrigin = new URL(origin);
      if (parsedOrigin.protocol !== 'https:' && parsedOrigin.protocol !== 'http:') {
        return false;
      }
      if (forwardedProto === 'https' && parsedOrigin.protocol !== 'https:') {
        return false;
      }
      if (parsedOrigin.host.toLowerCase() !== host) {
        return false;
      }
      hasMatchedOrigin = true;
    } catch {
      return false;
    }
  }

  let parsedReferer: URL | null = null;
  let hasMatchedReferer = false;
  if (referer) {
    if (!host) {
      return false;
    }
    try {
      parsedReferer = new URL(referer);
      if (parsedReferer.protocol !== 'https:' && parsedReferer.protocol !== 'http:') {
        return false;
      }
      if (parsedReferer.host.toLowerCase() !== host) {
        return false;
      }
      hasMatchedReferer = true;
    } catch {
      return false;
    }
  }

  if (parsedOrigin && parsedReferer) {
    if (parsedOrigin.origin.toLowerCase() !== parsedReferer.origin.toLowerCase()) {
      return false;
    }
  }

  if (hasMatchedOrigin || (!origin && hasMatchedReferer)) {
    return true;
  }

  const xRequestedWith = getHeader(req, 'x-requested-with')?.trim();
  if (xRequestedWith !== 'XMLHttpRequest') {
    return false;
  }

  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';
  if (isProduction && host && secFetchSite !== 'same-origin') {
    return false;
  }

  return true;
}

const CUSTOMER_ACCESS_TOKEN_RE = /^[0-9a-f]{48}$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

const STRICT_PLACEHOLDER_MARKERS = [
  'your-domain',
  'your-project',
  'yourdomain',
  'yourproject',
  'unconfigured',
  'placeholder',
  'change-me',
  'changeme',
  'example.com',
  'example.org',
  'example.net',
  'example.invalid',
];

function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function isIpLiteralHostname(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':') || hostname.startsWith('[');
}

function parseTrustedOriginCandidate(rawCandidate: string, isProduction: boolean): string | null {
  const trimmed = rawCandidate.trim();
  if (!trimmed || trimmed === '*' || trimmed.includes('*')) {
    return null;
  }

  const lowerCandidate = trimmed.toLowerCase();
  if (STRICT_PLACEHOLDER_MARKERS.some((marker) => lowerCandidate.includes(marker))) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!parsed.origin || parsed.origin === 'null') {
    return null;
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLoopback = isLoopbackHostname(hostname);

  if (parsed.protocol === 'https:') {
    if (isProduction && (isLoopback || isIpLiteralHostname(hostname))) {
      return null;
    }
  } else if (parsed.protocol === 'http:') {
    if (isProduction || !isLoopback) {
      return null;
    }
  } else {
    return null;
  }

  return parsed.origin.toLowerCase();
}

export function getTrustedBookingOrigins(): Set<string> {
  const isProduction =
    process.env.NODE_ENV === 'production' || process.env.VERCEL === '1';

  const candidates: string[] = [];
  const allowedOriginsEnv = process.env.ALLOWED_ORIGINS || '';
  if (allowedOriginsEnv.trim()) {
    for (const part of allowedOriginsEnv.split(',')) {
      candidates.push(part);
    }
  }
  if (process.env.SITE_URL?.trim()) {
    candidates.push(process.env.SITE_URL);
  }
  if (process.env.VITE_SITE_URL?.trim()) {
    candidates.push(process.env.VITE_SITE_URL);
  }
  if (process.env.APP_URL?.trim()) {
    candidates.push(process.env.APP_URL);
  }

  const origins = new Set<string>();
  for (const candidate of candidates) {
    const normalized = parseTrustedOriginCandidate(candidate, isProduction);
    if (normalized) {
      origins.add(normalized);
    }
  }
  return origins;
}

export function verifyStrictBookingCsrf(req: ApiRequest): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return true;
  }

  const secFetchSite = getHeader(req, 'sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite !== undefined && secFetchSite !== 'same-origin') {
    return false;
  }

  const xRequestedWith = getHeader(req, 'x-requested-with')?.trim();
  const host = extractSingleHost(getHeader(req, 'x-forwarded-host') || getHeader(req, 'host'));
  const originHeader = getHeader(req, 'origin')?.trim();
  const refererHeader = getHeader(req, 'referer')?.trim();

  if (originHeader && originHeader.toLowerCase() === 'null') {
    return false;
  }

  let parsedOrigin: URL | null = null;
  if (originHeader) {
    try {
      parsedOrigin = new URL(originHeader);
    } catch {
      return false;
    }
    if (parsedOrigin.origin.toLowerCase() !== originHeader.toLowerCase()) {
      return false;
    }
  }

  let parsedReferer: URL | null = null;
  if (refererHeader) {
    try {
      parsedReferer = new URL(refererHeader);
    } catch {
      return false;
    }
  }

  const trustedOrigins = getTrustedBookingOrigins();
  if (trustedOrigins.size > 0) {
    if (parsedOrigin) {
      const normalizedOrigin = parsedOrigin.origin.toLowerCase();
      if (!trustedOrigins.has(normalizedOrigin)) {
        return false;
      }
      if (host && parsedOrigin.host.toLowerCase() !== host) {
        return false;
      }
      if (parsedReferer && !trustedOrigins.has(parsedReferer.origin.toLowerCase())) {
        return false;
      }
      return true;
    }

    if (parsedReferer) {
      const normalizedRefererOrigin = parsedReferer.origin.toLowerCase();
      if (!trustedOrigins.has(normalizedRefererOrigin)) {
        return false;
      }
      if (host && parsedReferer.host.toLowerCase() !== host) {
        return false;
      }
      return true;
    }

    return false;
  }

  // Fallback when ALLOWED_ORIGINS / SITE_URL / VITE_SITE_URL / APP_URL are not configured:
  // enforce strict same-origin proof (explicit Fetch/XHR proof + exact Origin/Referer == Host).
  if (secFetchSite !== 'same-origin' && xRequestedWith !== 'XMLHttpRequest') {
    return false;
  }

  if (!host || host.includes('*')) {
    return false;
  }

  const hostname = extractHostnameWithoutPort(host);
  if (
    !hostname ||
    STRICT_PLACEHOLDER_MARKERS.some((marker) => hostname.includes(marker))
  ) {
    return false;
  }

  const isLoopback = isLoopbackHostname(hostname);
  const sourceUrl = parsedOrigin || parsedReferer;
  if (!sourceUrl) {
    return false;
  }

  if (sourceUrl.protocol !== 'https:' && !(sourceUrl.protocol === 'http:' && isLoopback)) {
    return false;
  }

  if (sourceUrl.host.toLowerCase() !== host) {
    return false;
  }

  if (parsedOrigin && parsedReferer) {
    if (parsedOrigin.origin.toLowerCase() !== parsedReferer.origin.toLowerCase()) {
      return false;
    }
  }

  return true;
}

export function extractBearerToken(req: ApiRequest): string | null {
  const authHeader = getHeader(req, 'authorization');
  if (!authHeader || typeof authHeader !== 'string') {
    return null;
  }
  const match = authHeader.trim().match(/^Bearer\s+(\S+)$/);
  if (!match) {
    return null;
  }
  return match[1];
}

export function isValidCustomerAccessTokenFormat(token: string | null | undefined): token is string {
  return typeof token === 'string' && CUSTOMER_ACCESS_TOKEN_RE.test(token);
}

export function hashCustomerAccessToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (!SHA256_HEX_RE.test(aHex) || !SHA256_HEX_RE.test(bHex)) {
    return false;
  }
  const aBuf = Buffer.from(aHex, 'hex');
  const bBuf = Buffer.from(bHex, 'hex');
  if (aBuf.length !== bBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function sanitizeDatabaseErrorMessage(
  message: string | undefined,
  fallback: string,
): string {
  if (!message) return fallback;
  const lower = message.toLowerCase();
  if (
    lower.includes('jwt') ||
    lower.includes('secret') ||
    lower.includes('password') ||
    lower.includes('apikey') ||
    lower.includes('service_role') ||
    lower.includes('postgres://') ||
    lower.includes('postgresql://') ||
    lower.includes('econnrefused') ||
    lower.includes('syntax error') ||
    lower.includes('permission denied')
  ) {
    return fallback;
  }
  return message;
}

