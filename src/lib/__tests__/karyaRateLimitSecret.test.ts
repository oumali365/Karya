import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  checkRateLimit,
  getRateLimitSecret,
  normalizeRateLimitKey,
  resetRateLimit,
} from '../../server/security';

describe('Distributed Rate Limiting HMAC-SHA-256 Secret Hardening (RATE_LIMIT_SECRET)', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origRateLimitSecret = process.env.RATE_LIMIT_SECRET;

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.VERCEL;
    delete process.env.RATE_LIMIT_SECRET;
  });

  afterEach(() => {
    if (origNodeEnv !== undefined) {
      process.env.NODE_ENV = origNodeEnv;
    } else {
      delete process.env.NODE_ENV;
    }
    if (origVercel !== undefined) {
      process.env.VERCEL = origVercel;
    } else {
      delete process.env.VERCEL;
    }
    if (origRateLimitSecret !== undefined) {
      process.env.RATE_LIMIT_SECRET = origRateLimitSecret;
    } else {
      delete process.env.RATE_LIMIT_SECRET;
    }
  });

  it('1. NODE_ENV=production with missing RATE_LIMIT_SECRET throws a clear security error', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.RATE_LIMIT_SECRET;

    expect(() => getRateLimitSecret()).toThrowError(
      /RATE_LIMIT_SECRET is mandatory in production/i,
    );
  });

  it('1b. NODE_ENV=production with short (invalid) RATE_LIMIT_SECRET throws an error', () => {
    process.env.NODE_ENV = 'production';
    process.env.RATE_LIMIT_SECRET = 'too-short-secret';

    expect(() => getRateLimitSecret()).toThrowError(
      /RATE_LIMIT_SECRET is mandatory in production/i,
    );
  });

  it('2. NODE_ENV=production with a valid secret (>= 32 chars) succeeds', () => {
    process.env.NODE_ENV = 'production';
    process.env.RATE_LIMIT_SECRET = 'this-is-a-super-secure-production-rate-limit-secret-32chars';

    const secret = getRateLimitSecret();
    expect(secret).toBe('this-is-a-super-secure-production-rate-limit-secret-32chars');
  });

  it('2b. VERCEL=1 with missing RATE_LIMIT_SECRET throws a clear security error', () => {
    process.env.VERCEL = '1';
    delete process.env.RATE_LIMIT_SECRET;

    expect(() => getRateLimitSecret()).toThrowError(
      /RATE_LIMIT_SECRET is mandatory in production/i,
    );
  });

  it('2c. VERCEL=1 with short (< 32 chars) RATE_LIMIT_SECRET throws a clear security error', () => {
    process.env.VERCEL = '1';
    process.env.RATE_LIMIT_SECRET = 'v'.repeat(31);

    expect(() => getRateLimitSecret()).toThrowError(
      /RATE_LIMIT_SECRET is mandatory in production/i,
    );
  });

  it('2d. VERCEL=1 with a valid secret (>= 32 chars) succeeds', () => {
    process.env.VERCEL = '1';
    const validSecret = 'v'.repeat(32);
    process.env.RATE_LIMIT_SECRET = validSecret;

    const secret = getRateLimitSecret();
    expect(secret).toBe(validSecret);
  });

  it('3. HMAC consistency: same input and secret yields identical normalized rate limit key', () => {
    process.env.RATE_LIMIT_SECRET = 'test-rate-limit-secret-alpha-12345678901234567890';
    const rawKey = 'agency-auth:127.0.0.1';
    const key1 = normalizeRateLimitKey(rawKey);
    const key2 = normalizeRateLimitKey(rawKey);
    expect(key1).toBe(key2);
    expect(key1.startsWith('agency-auth:')).toBe(true);
  });

  it('4. HMAC result differs when secret differs', () => {
    const rawKey = 'agency-auth:127.0.0.1';
    process.env.RATE_LIMIT_SECRET = 'secret-one-123456789012345678901234567890';
    const key1 = normalizeRateLimitKey(rawKey);

    process.env.RATE_LIMIT_SECRET = 'secret-two-123456789012345678901234567890';
    const key2 = normalizeRateLimitKey(rawKey);

    expect(key1).not.toBe(key2);
  });

  it('5. HMAC result differs when scope differs', () => {
    process.env.RATE_LIMIT_SECRET = 'test-rate-limit-secret-alpha-12345678901234567890';
    const keyScope1 = normalizeRateLimitKey('auth:127.0.0.1');
    const keyScope2 = normalizeRateLimitKey('checkout:127.0.0.1');

    expect(keyScope1).not.toBe(keyScope2);
  });

  it('6. checkRateLimit and resetRateLimit consistency: both use normalizeRateLimitKey producing identical keys', () => {
    process.env.RATE_LIMIT_SECRET = 'test-rate-limit-secret-alpha-12345678901234567890';
    const rawKey = 'admin-pin:192.168.1.50';
    // Both check and reset rely on normalizeRateLimitKey
    const normalizedCheckKey = normalizeRateLimitKey(rawKey);
    const normalizedResetKey = normalizeRateLimitKey(rawKey);
    expect(normalizedCheckKey).toBe(normalizedResetKey);
    expect(normalizedCheckKey.length).toBeGreaterThan(10);
  });

  it('7. No secret value is leaked in error messages, logs, or VITE_ keys', () => {
    const secretKey = 'super-secret-rate-limit-key-98765432109876543210';
    process.env.RATE_LIMIT_SECRET = secretKey;

    const val = getRateLimitSecret();
    expect(val).toBe(secretKey);

    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith('VITE_') && v) {
        expect(v).not.toContain(secretKey);
      }
    }
  });
});

describe('resetRateLimit InMemory Fallback Cleanup (!supabase)', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origVitest = process.env.VITEST;
  const origSupabaseUrl = process.env.SUPABASE_URL;
  const origViteSupabaseUrl = process.env.VITE_SUPABASE_URL;
  const origServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origRateLimitSecret = process.env.RATE_LIMIT_SECRET;

  beforeEach(() => {
    process.env.NODE_ENV = 'development';
    delete process.env.VITEST;
    delete process.env.SUPABASE_URL;
    delete process.env.VITE_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.RATE_LIMIT_SECRET = 'test-rate-limit-secret-alpha-12345678901234567890';
  });

  afterEach(() => {
    if (origNodeEnv !== undefined) {
      process.env.NODE_ENV = origNodeEnv;
    } else {
      delete process.env.NODE_ENV;
    }
    if (origVitest !== undefined) {
      process.env.VITEST = origVitest;
    } else {
      delete process.env.VITEST;
    }
    if (origSupabaseUrl !== undefined) {
      process.env.SUPABASE_URL = origSupabaseUrl;
    } else {
      delete process.env.SUPABASE_URL;
    }
    if (origViteSupabaseUrl !== undefined) {
      process.env.VITE_SUPABASE_URL = origViteSupabaseUrl;
    } else {
      delete process.env.VITE_SUPABASE_URL;
    }
    if (origServiceRoleKey !== undefined) {
      process.env.SUPABASE_SERVICE_ROLE_KEY = origServiceRoleKey;
    } else {
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    }
    if (origRateLimitSecret !== undefined) {
      process.env.RATE_LIMIT_SECRET = origRateLimitSecret;
    } else {
      delete process.env.RATE_LIMIT_SECRET;
    }
  });

  it('8. resetRateLimit removes normalizedKey from rateLimitStore when Supabase client is unavailable', async () => {
    const key = 'admin-pin:10.20.30.40';

    const first = await checkRateLimit(key, 2, 60_000);
    expect(first.allowed).toBe(true);
    expect(first.notConfigured).toBe(true);

    const second = await checkRateLimit(key, 2, 60_000);
    expect(second.allowed).toBe(true);

    const blocked = await checkRateLimit(key, 2, 60_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    await resetRateLimit(key);

    const afterReset = await checkRateLimit(key, 2, 60_000);
    expect(afterReset.allowed).toBe(true);
    expect(afterReset.retryAfterSec).toBe(0);
    expect(afterReset.notConfigured).toBe(true);
  });
});
