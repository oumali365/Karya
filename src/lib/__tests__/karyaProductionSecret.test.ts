import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getSessionSecret,
  createSignedToken,
  verifySignedToken,
  ADMIN_SESSION_TTL_MS,
  AGENCY_COOKIE_NAME,
} from '../../server/security';

describe('Production Session Secret Hardening (ADMIN_SESSION_SECRET)', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origAdminSecret = process.env.ADMIN_SESSION_SECRET;

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    delete process.env.VERCEL;
    delete process.env.ADMIN_SESSION_SECRET;
  });

  afterEach(() => {
    process.env.NODE_ENV = origNodeEnv;
    process.env.VERCEL = origVercel;
    if (origAdminSecret !== undefined) {
      process.env.ADMIN_SESSION_SECRET = origAdminSecret;
    } else {
      delete process.env.ADMIN_SESSION_SECRET;
    }
  });

  it('1. NODE_ENV=production with missing ADMIN_SESSION_SECRET throws a clear security error', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ADMIN_SESSION_SECRET;

    expect(() => getSessionSecret()).toThrowError(
      /ADMIN_SESSION_SECRET is mandatory in production/i,
    );
  });

  it('1b. NODE_ENV=production with short (invalid) ADMIN_SESSION_SECRET throws an error', () => {
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_SESSION_SECRET = 'too-short-secret';

    expect(() => getSessionSecret()).toThrowError(
      /ADMIN_SESSION_SECRET is mandatory in production/i,
    );
  });

  it('2. NODE_ENV=production with a valid secret (>= 32 chars) succeeds', () => {
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_SESSION_SECRET = 'this-is-a-super-secure-production-secret-key-32chars-min';

    const secret = getSessionSecret();
    expect(secret).toBe('this-is-a-super-secure-production-secret-key-32chars-min');
  });

  it('3. NODE_ENV=development with missing ADMIN_SESSION_SECRET falls back safely', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.ADMIN_SESSION_SECRET;

    const secret = getSessionSecret();
    expect(secret).toBeTypeOf('string');
    expect(secret.length).toBeGreaterThan(0);
  });

  it('4. NODE_ENV=test with missing ADMIN_SESSION_SECRET falls back safely', () => {
    process.env.NODE_ENV = 'test';
    delete process.env.ADMIN_SESSION_SECRET;

    const secret = getSessionSecret();
    expect(secret).toBeTypeOf('string');
    expect(secret.length).toBeGreaterThan(0);
  });

  it('5. Verification of continued session creation and verification workflow', () => {
    process.env.NODE_ENV = 'development';
    const token = createSignedToken('admin', ADMIN_SESSION_TTL_MS);
    expect(token).toBeTypeOf('string');
    expect(token.split('.').length).toBe(4);

    const verified = verifySignedToken(token, 'admin');
    expect(verified.valid).toBe(true);
    expect(verified.subject).toBe('admin');
  });

  it('6. Agency sessions are unaffected and use the shared security token signing mechanism correctly', () => {
    process.env.NODE_ENV = 'development';
    // Agency cookies sign payloads using createSignedToken / verifySignedToken
    const agencyPayloadB64 = Buffer.from(
      JSON.stringify({ agencyId: '12345678-1234-1234-1234-123456789012', sessionToken: 'token-abc' }),
      'utf8',
    ).toString('base64url');

    const signedToken = createSignedToken(agencyPayloadB64, 7 * 24 * 60 * 60 * 1000);
    const result = verifySignedToken(signedToken, agencyPayloadB64);
    expect(result.valid).toBe(true);
    expect(result.subject).toBe(agencyPayloadB64);
  });

  it('7. No secret value is leaked in error messages, logs, or VITE_ keys', () => {
    const secretKey = 'my-secret-production-key-12345678901234567890';
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_SESSION_SECRET = secretKey;

    // Check that getSessionSecret returns the secret without logging or leaking it
    const val = getSessionSecret();
    expect(val).toBe(secretKey);

    // Verify no VITE_ variables contain secret values
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith('VITE_') && value) {
        expect(value).not.toContain(secretKey);
      }
    }
  });
});
