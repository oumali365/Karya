import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiResponse } from '../../server/http';

const mockRpc = vi.fn();
const mockSupabaseClient = {
  rpc: mockRpc,
};
const mockGetSupabaseServiceClient = vi.fn<() => typeof mockSupabaseClient | null>(
  () => mockSupabaseClient,
);

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockGetSupabaseServiceClient(),
  getServerSupabaseConfig: () => ({
    url: 'https://test.supabase.co',
    serviceRoleKey: 'test-service-role-key-012345678901234567890123456789',
  }),
}));

import { checkRateLimit } from '../../server/security';
import { handleAdminVerifyPin } from '../../server/adminHandlers';
import { handleAgencyAuth } from '../../server/agencyHandlers';
import { handleReceiptUploadUrl } from '../../server/bookingHandlers';

interface MockResponseRecorder {
  statusCode: number;
  body: Record<string, unknown> | null;
  headers: Record<string, string | string[]>;
  res: ApiResponse;
}

function createMockRes(): MockResponseRecorder {
  const recorder: MockResponseRecorder = {
    statusCode: 200,
    body: null,
    headers: {},
    res: {
      status(code: number) {
        recorder.statusCode = code;
        return recorder.res;
      },
      json(body: unknown) {
        recorder.body = body as Record<string, unknown>;
        return recorder.res;
      },
      setHeader(name: string, value: string | string[]) {
        recorder.headers[name.toLowerCase()] = value;
        return recorder.res;
      },
    },
  };
  return recorder;
}

describe('Fail-Closed Rate Limiting Remediation (Batch 1)', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origVitest = process.env.VITEST;
  const origRateLimitSecret = process.env.RATE_LIMIT_SECRET;
  const origAdminPin = process.env.ADMIN_PIN;

  const restoreEnv = () => {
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
    if (origVitest !== undefined) {
      process.env.VITEST = origVitest;
    } else {
      delete process.env.VITEST;
    }
    if (origRateLimitSecret !== undefined) {
      process.env.RATE_LIMIT_SECRET = origRateLimitSecret;
    } else {
      delete process.env.RATE_LIMIT_SECRET;
    }
    if (origAdminPin !== undefined) {
      process.env.ADMIN_PIN = origAdminPin;
    } else {
      delete process.env.ADMIN_PIN;
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RATE_LIMIT_SECRET = 'prod-test-rate-limit-secret-min-32-characters-long';
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
  });

  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
  });

  describe('Production fail-closed behavior (NODE_ENV=production or VERCEL=1)', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
      delete process.env.VERCEL;
      delete process.env.VITEST;
    });

    it('1. missing Supabase client returns allowed: false and unavailable: true without in-memory fallback', async () => {
      mockGetSupabaseServiceClient.mockReturnValue(null);

      const first = await checkRateLimit('admin-pin:198.51.100.1', 6, 60_000);
      const second = await checkRateLimit('admin-pin:198.51.100.1', 6, 60_000);

      expect(first.allowed).toBe(false);
      expect(first.unavailable).toBe(true);
      expect(first.retryAfterSec).toBeGreaterThan(0);
      expect(second.allowed).toBe(false);
      expect(second.unavailable).toBe(true);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('1b. VERCEL=1 enforces fail-closed even when NODE_ENV=test and VITEST=true', async () => {
      process.env.NODE_ENV = 'test';
      process.env.VITEST = 'true';
      process.env.VERCEL = '1';
      mockGetSupabaseServiceClient.mockReturnValue(null);

      const res = await checkRateLimit('agency-auth:198.51.100.2', 10, 60_000);
      expect(res.allowed).toBe(false);
      expect(res.unavailable).toBe(true);
      expect(res.retryAfterSec).toBeGreaterThan(0);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('2. RPC error fails closed with unavailable: true and does not fall back to in-memory', async () => {
      mockRpc.mockResolvedValue({
        data: null,
        error: { message: 'connection to postgres://db.internal failed' },
      });

      const res = await checkRateLimit('admin-pin:198.51.100.3', 6, 60_000);
      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(res.allowed).toBe(false);
      expect(res.unavailable).toBe(true);
      expect(res.retryAfterSec).toBeGreaterThan(0);
    });

    it('3. exception during RPC or client resolution fails closed with unavailable: true', async () => {
      mockRpc.mockRejectedValueOnce(new Error('ECONNREFUSED 127.0.0.1:5432'));

      const rpcThrown = await checkRateLimit('agency-auth:198.51.100.4', 10, 60_000);
      expect(rpcThrown.allowed).toBe(false);
      expect(rpcThrown.unavailable).toBe(true);
      expect(rpcThrown.retryAfterSec).toBeGreaterThan(0);

      mockGetSupabaseServiceClient.mockImplementationOnce(() => {
        throw new Error('Unexpected client init error');
      });

      const clientThrown = await checkRateLimit('receipt-upload:198.51.100.5', 20, 60_000);
      expect(clientThrown.allowed).toBe(false);
      expect(clientThrown.unavailable).toBe(true);
      expect(clientThrown.retryAfterSec).toBeGreaterThan(0);
    });

    it('4. invalid or empty RPC payloads fail closed with unavailable: true', async () => {
      const invalidPayloads: unknown[] = [
        null,
        undefined,
        '',
        'ok',
        42,
        [],
        [{ allowed: true }],
        {},
        { retry_after_sec: 15 },
        { allowed: 'true', retry_after_sec: 0 },
        { allowed: 1, retry_after_sec: 0 },
      ];

      for (let i = 0; i < invalidPayloads.length; i++) {
        mockRpc.mockResolvedValueOnce({ data: invalidPayloads[i], error: null });
        const res = await checkRateLimit(`receipt-upload:198.51.100.${10 + i}`, 20, 60_000);
        expect(res.allowed).toBe(false);
        expect(res.unavailable).toBe(true);
        expect(res.retryAfterSec).toBeGreaterThan(0);
      }
    });

    it('5. valid RPC response respects allowed and retry_after_sec from Supabase', async () => {
      mockRpc.mockResolvedValueOnce({
        data: { allowed: true, retry_after_sec: 0, remaining: 5 },
        error: null,
      });
      const allowedRes = await checkRateLimit('admin-pin:198.51.100.50', 6, 60_000);
      expect(allowedRes.allowed).toBe(true);
      expect(allowedRes.retryAfterSec).toBe(0);
      expect(allowedRes.unavailable).toBeUndefined();

      mockRpc.mockResolvedValueOnce({
        data: { allowed: false, retry_after_sec: 47, remaining: 0 },
        error: null,
      });
      const blockedRes = await checkRateLimit('admin-pin:198.51.100.50', 6, 60_000);
      expect(blockedRes.allowed).toBe(false);
      expect(blockedRes.retryAfterSec).toBe(47);
      expect(blockedRes.unavailable).toBeUndefined();
    });
  });

  describe('Development & Test fallback behavior', () => {
    it('6. in Development, missing Supabase client still uses local in-memory fallback', async () => {
      process.env.NODE_ENV = 'development';
      delete process.env.VERCEL;
      delete process.env.VITEST;
      mockGetSupabaseServiceClient.mockReturnValue(null);

      const key = 'agency-auth:192.0.2.10';
      const first = await checkRateLimit(key, 2, 60_000);
      const second = await checkRateLimit(key, 2, 60_000);
      const third = await checkRateLimit(key, 2, 60_000);

      expect(first.allowed).toBe(true);
      expect(first.notConfigured).toBe(true);
      expect(first.unavailable).toBeUndefined();
      expect(second.allowed).toBe(true);
      expect(third.allowed).toBe(false);
      expect(third.unavailable).toBeUndefined();
      expect(third.retryAfterSec).toBeGreaterThan(0);
    });

    it('7. in Test (VITEST=true, NODE_ENV=test), local in-memory rate limiting works without calling Supabase', async () => {
      process.env.NODE_ENV = 'test';
      process.env.VITEST = 'true';
      delete process.env.VERCEL;

      const key = 'admin-pin:192.0.2.20';
      const first = await checkRateLimit(key, 2, 60_000);
      const second = await checkRateLimit(key, 2, 60_000);
      const third = await checkRateLimit(key, 2, 60_000);

      expect(mockRpc).not.toHaveBeenCalled();
      expect(first.allowed).toBe(true);
      expect(first.unavailable).toBeUndefined();
      expect(second.allowed).toBe(true);
      expect(third.allowed).toBe(false);
      expect(third.unavailable).toBeUndefined();
      expect(third.retryAfterSec).toBeGreaterThan(0);
    });
  });

  describe('HTTP 503 vs HTTP 429 behavior across the three rate-limited handlers', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
      delete process.env.VERCEL;
      delete process.env.VITEST;
      process.env.ADMIN_PIN = '998877';
    });

    it('returns HTTP 503 without retryAfterSec or DB details when rate limiting is unavailable in production', async () => {
      mockGetSupabaseServiceClient.mockReturnValue(null);

      const adminRec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
          },
          socket: { remoteAddress: '203.0.113.10' },
          body: { pin: '998877' },
        },
        adminRec.res,
      );
      expect(adminRec.statusCode).toBe(503);
      expect(adminRec.body?.ok).toBe(false);
      expect(typeof adminRec.body?.correlationId).toBe('string');
      expect(String(adminRec.body?.error)).not.toMatch(/supabase|postgres|rpc|60/i);

      const agencyRec = createMockRes();
      await handleAgencyAuth(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
          },
          socket: { remoteAddress: '203.0.113.11' },
          body: { mode: 'login', phone: '0661001122', pin: '1234' },
        },
        agencyRec.res,
      );
      expect(agencyRec.statusCode).toBe(503);
      expect(agencyRec.body?.ok).toBe(false);
      expect(typeof agencyRec.body?.correlationId).toBe('string');
      expect(String(agencyRec.body?.error)).not.toMatch(/supabase|postgres|rpc|60/i);

      const bookingRec = createMockRes();
      await handleReceiptUploadUrl(
        {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: '203.0.113.12' },
          body: {},
        },
        bookingRec.res,
      );
      expect(bookingRec.statusCode).toBe(503);
      expect(typeof bookingRec.body?.correlationId).toBe('string');
      expect(String(bookingRec.body?.error)).not.toMatch(/supabase|postgres|rpc|60/i);
    });

    it('returns HTTP 429 when rate limiting RPC is available and explicitly denies the request', async () => {
      mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
      mockRpc.mockResolvedValue({
        data: { allowed: false, retry_after_sec: 35, remaining: 0 },
        error: null,
      });

      const adminRec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
          },
          socket: { remoteAddress: '203.0.113.20' },
          body: { pin: '998877' },
        },
        adminRec.res,
      );
      expect(adminRec.statusCode).toBe(429);
      expect(adminRec.body?.ok).toBe(false);
      expect(String(adminRec.body?.error)).toContain('35');

      const agencyRec = createMockRes();
      await handleAgencyAuth(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
          },
          socket: { remoteAddress: '203.0.113.21' },
          body: { mode: 'login', phone: '0661001122', pin: '1234' },
        },
        agencyRec.res,
      );
      expect(agencyRec.statusCode).toBe(429);
      expect(agencyRec.body?.ok).toBe(false);
      expect(String(agencyRec.body?.error)).toContain('35');

      const bookingRec = createMockRes();
      await handleReceiptUploadUrl(
        {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: '203.0.113.22' },
          body: {},
        },
        bookingRec.res,
      );
      expect(bookingRec.statusCode).toBe(429);
      expect(typeof bookingRec.body?.correlationId).toBe('string');
      expect(String(bookingRec.body?.error)).toContain('35');
    });
  });
});
