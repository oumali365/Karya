import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getClientIp, type ApiRequest, type ApiResponse } from '../../server/http';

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

describe('Trusted Client IP Extraction & Unknown IP Isolation (Phase 2)', () => {
  const origVercel = process.env.VERCEL;
  const origNodeEnv = process.env.NODE_ENV;
  const origVitest = process.env.VITEST;
  const origRateLimitSecret = process.env.RATE_LIMIT_SECRET;

  const restoreEnv = () => {
    if (origVercel !== undefined) {
      process.env.VERCEL = origVercel;
    } else {
      delete process.env.VERCEL;
    }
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
    if (origRateLimitSecret !== undefined) {
      process.env.RATE_LIMIT_SECRET = origRateLimitSecret;
    } else {
      delete process.env.RATE_LIMIT_SECRET;
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.VERCEL;
    process.env.RATE_LIMIT_SECRET = 'trusted-ip-test-rate-limit-secret-32chars-min';
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
  });

  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
  });

  describe('On Vercel (VERCEL=1)', () => {
    beforeEach(() => {
      process.env.VERCEL = '1';
    });

    it('1. returns valid IP from x-vercel-forwarded-for', () => {
      const req: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': '203.0.113.45',
        },
      };
      expect(getClientIp(req)).toBe('203.0.113.45');

      const mixedCaseReq: ApiRequest = {
        headers: {
          'X-Vercel-Forwarded-For': '198.51.100.77',
        },
      };
      expect(getClientIp(mixedCaseReq)).toBe('198.51.100.77');
    });

    it('2. returns unknown when x-vercel-forwarded-for is missing even with spoofed x-real-ip, x-forwarded-for, and socket', () => {
      const req: ApiRequest = {
        headers: {
          'x-real-ip': '198.51.100.10',
          'x-forwarded-for': '203.0.113.99',
        },
        socket: { remoteAddress: '10.0.0.5' },
      };
      expect(getClientIp(req)).toBe('unknown');
    });

    it('3. returns unknown without fallback when x-vercel-forwarded-for is empty or invalid', () => {
      const emptyReq: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': '   ',
          'x-real-ip': '198.51.100.10',
          'x-forwarded-for': '203.0.113.99',
        },
        socket: { remoteAddress: '10.0.0.5' },
      };
      expect(getClientIp(emptyReq)).toBe('unknown');

      const invalidReq: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': 'not-a-valid-ip',
          'x-real-ip': '198.51.100.10',
          'x-forwarded-for': '203.0.113.99',
        },
        socket: { remoteAddress: '10.0.0.5' },
      };
      expect(getClientIp(invalidReq)).toBe('unknown');
    });

    it('4. rejects comma-separated values in x-vercel-forwarded-for and returns unknown', () => {
      const req: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': '203.0.113.1, 198.51.100.2',
        },
      };
      expect(getClientIp(req)).toBe('unknown');

      const trailingCommaReq: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': '203.0.113.1,',
        },
      };
      expect(getClientIp(trailingCommaReq)).toBe('unknown');
    });

    it('5. rejects multi-element arrays in x-vercel-forwarded-for and returns unknown', () => {
      const multiArrayReq: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': ['203.0.113.1', '198.51.100.2'],
        },
      };
      expect(getClientIp(multiArrayReq)).toBe('unknown');

      const emptyArrayReq: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': [],
        },
      };
      expect(getClientIp(emptyArrayReq)).toBe('unknown');

      const singleArrayWithCommaReq: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': ['203.0.113.1, 198.51.100.2'],
        },
      };
      expect(getClientIp(singleArrayWithCommaReq)).toBe('unknown');

      const singleValidArrayReq: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': ['203.0.113.88'],
        },
      };
      expect(getClientIp(singleValidArrayReq)).toBe('203.0.113.88');
    });
  });

  describe('Outside Vercel (VERCEL unset)', () => {
    beforeEach(() => {
      delete process.env.VERCEL;
    });

    it('6. uses req.socket.remoteAddress exclusively and ignores all forwarding headers', () => {
      const req: ApiRequest = {
        headers: {
          'x-vercel-forwarded-for': '203.0.113.100',
          'x-real-ip': '198.51.100.200',
          'x-forwarded-for': '192.0.2.50',
        },
        socket: { remoteAddress: '10.20.30.40' },
      };
      expect(getClientIp(req)).toBe('10.20.30.40');
    });

    it('7. returns unknown when socket or remoteAddress is missing or invalid', () => {
      expect(
        getClientIp({
          headers: {
            'x-vercel-forwarded-for': '203.0.113.100',
            'x-real-ip': '198.51.100.200',
            'x-forwarded-for': '192.0.2.50',
          },
        }),
      ).toBe('unknown');

      expect(
        getClientIp({
          headers: {},
          socket: { remoteAddress: '' },
        }),
      ).toBe('unknown');

      expect(
        getClientIp({
          headers: {},
          socket: { remoteAddress: 'invalid-socket-ip' },
        }),
      ).toBe('unknown');
    });
  });

  describe('8 & 9. IPv4, IPv6, IPv4-mapped IPv6, and malformed/non-string inputs', () => {
    it('normalizes IPv4, IPv6, and IPv4-mapped IPv6 consistently on Vercel and outside Vercel', () => {
      process.env.VERCEL = '1';
      expect(
        getClientIp({ headers: { 'x-vercel-forwarded-for': '203.0.113.7:54321' } }),
      ).toBe('203.0.113.7');
      expect(
        getClientIp({
          headers: { 'x-vercel-forwarded-for': '2001:0db8:0000:0000:0000:0000:0000:0001' },
        }),
      ).toBe('2001:db8::1');
      expect(
        getClientIp({ headers: { 'x-vercel-forwarded-for': '[2001:db8::2]:443' } }),
      ).toBe('2001:db8::2');
      expect(
        getClientIp({ headers: { 'x-vercel-forwarded-for': '::ffff:192.0.2.128' } }),
      ).toBe('192.0.2.128');
      expect(
        getClientIp({ headers: { 'x-vercel-forwarded-for': '::ffff:c000:0280' } }),
      ).toBe('192.0.2.128');

      delete process.env.VERCEL;
      expect(
        getClientIp({ headers: {}, socket: { remoteAddress: '::ffff:198.51.100.25' } }),
      ).toBe('198.51.100.25');
      expect(
        getClientIp({ headers: {}, socket: { remoteAddress: '2001:db8::a' } }),
      ).toBe('2001:db8::a');
    });

    it('rejects malformed and non-string runtime inputs safely with unknown', () => {
      process.env.VERCEL = '1';
      expect(
        getClientIp({
          headers: { 'x-vercel-forwarded-for': 12345 as unknown as string },
        }),
      ).toBe('unknown');
      expect(
        getClientIp({
          headers: { 'x-vercel-forwarded-for': { ip: '1.2.3.4' } as unknown as string },
        }),
      ).toBe('unknown');
      expect(
        getClientIp({
          headers: { 'x-vercel-forwarded-for': [123 as unknown as string] },
        }),
      ).toBe('unknown');
      expect(
        getClientIp({
          headers: { 'x-vercel-forwarded-for': '999.999.999.999' },
        }),
      ).toBe('unknown');
      expect(
        getClientIp({
          headers: { 'x-vercel-forwarded-for': '203.0.113.1 203.0.113.2' },
        }),
      ).toBe('unknown');
      expect(getClientIp(null as unknown as ApiRequest)).toBe('unknown');

      delete process.env.VERCEL;
      expect(
        getClientIp({
          headers: {},
          socket: { remoteAddress: 999 as unknown as string },
        }),
      ).toBe('unknown');
    });
  });

  describe('10. Environment isolation & unknown IP rate-limit protection (HTTP 503)', () => {
    it('prevents unknown IP from becoming a shared rate-limit key and routes to unavailable / HTTP 503', async () => {
      process.env.VERCEL = '1';
      process.env.NODE_ENV = 'production';
      delete process.env.VITEST;

      // Even with Supabase RPC mocked to allow everything, unknown must NOT share a rate-limit key
      mockRpc.mockResolvedValue({
        data: { allowed: true, retry_after_sec: 0, remaining: 5 },
        error: null,
      });

      const rlDirect = await checkRateLimit('admin-pin:unknown', 6, 60_000);
      expect(rlDirect.allowed).toBe(false);
      expect(rlDirect.unavailable).toBe(true);
      expect(mockRpc).not.toHaveBeenCalled();

      // Spoofed x-forwarded-for without x-vercel-forwarded-for resolves to 'unknown' -> HTTP 503
      const adminRec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-for': '203.0.113.10',
          },
          body: { pin: '123456' },
        },
        adminRec.res,
      );
      expect(adminRec.statusCode).toBe(503);
      expect(adminRec.body?.ok).toBe(false);
      expect(typeof adminRec.body?.correlationId).toBe('string');

      const agencyRec = createMockRes();
      await handleAgencyAuth(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-real-ip': '203.0.113.11',
          },
          body: { mode: 'login', phone: '0661001122', pin: '1234' },
        },
        agencyRec.res,
      );
      expect(agencyRec.statusCode).toBe(503);
      expect(agencyRec.body?.ok).toBe(false);
      expect(typeof agencyRec.body?.correlationId).toBe('string');

      const bookingRec = createMockRes();
      await handleReceiptUploadUrl(
        {
          method: 'POST',
          headers: {
            'x-vercel-forwarded-for': '203.0.113.1, 203.0.113.2',
          },
          body: {},
        },
        bookingRec.res,
      );
      expect(bookingRec.statusCode).toBe(503);
      expect(typeof bookingRec.body?.correlationId).toBe('string');

      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('isolates VERCEL env state between tests (VERCEL is not leaked after previous test)', () => {
      expect(process.env.VERCEL).toBeUndefined();
      const req: ApiRequest = {
        headers: { 'x-vercel-forwarded-for': '203.0.113.55' },
        socket: { remoteAddress: '10.10.10.10' },
      };
      expect(getClientIp(req)).toBe('10.10.10.10');
    });
  });
});
