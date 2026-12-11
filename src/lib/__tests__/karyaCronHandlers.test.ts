import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';

const mockRpc = vi.fn();
const mockSupabaseClient = {
  rpc: mockRpc,
};
const mockGetSupabaseServiceClient = vi.fn(() => mockSupabaseClient);

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockGetSupabaseServiceClient(),
}));

import { handleCronExpireBookings } from '../../server/cronHandlers';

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

describe('Cron Handlers & Observability Hardening (/api/cron/expire-bookings)', () => {
  const prevCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'test-cron-secret-123';
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
  });

  afterEach(() => {
    process.env.CRON_SECRET = prevCronSecret;
  });

  it('1. Both Cron operations succeed with HTTP 200 and correct counts', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'expire_stale_pending_bookings') return { data: 5, error: null };
      if (fnName === 'auto_complete_returned_bookings') return { data: 3, error: null };
      return { data: 0, error: null };
    });

    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'GET',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.ok).toBe(true);
    expect(rec.body?.status).toBe('success');
    expect(rec.body?.expiredCount).toBe(5);
    expect(rec.body?.autoCompletedCount).toBe(3);
    expect(typeof rec.body?.correlationId).toBe('string');
  });

  it('2. Expiration succeeds and automatic completion fails returns partial failure status and HTTP 500', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'expire_stale_pending_bookings') return { data: 4, error: null };
      if (fnName === 'auto_complete_returned_bookings') return { data: null, error: { message: 'DB connection timeout' } };
      return { data: 0, error: null };
    });

    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'POST',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(500);
    expect(rec.body?.ok).toBe(false);
    expect(rec.body?.status).toBe('partial_failure');
    expect(rec.body?.expiredCount).toBe(4);
    expect(rec.body?.autoCompletedCount).toBe(0);
    const ops = rec.body?.operations as Record<string, any>;
    expect(ops.expire_stale_pending_bookings.success).toBe(true);
    expect(ops.auto_complete_returned_bookings.success).toBe(false);
    expect(ops.auto_complete_returned_bookings.error).toBe('DB connection timeout');
  });

  it('3. Expiration fails and automatic completion succeeds returns partial failure status and HTTP 500', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'expire_stale_pending_bookings') return { data: null, error: { message: 'Lock acquisition failed' } };
      if (fnName === 'auto_complete_returned_bookings') return { data: 2, error: null };
      return { data: 0, error: null };
    });

    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'GET',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(500);
    expect(rec.body?.ok).toBe(false);
    expect(rec.body?.status).toBe('partial_failure');
    expect(rec.body?.expiredCount).toBe(0);
    expect(rec.body?.autoCompletedCount).toBe(2);
    const ops = rec.body?.operations as Record<string, any>;
    expect(ops.expire_stale_pending_bookings.success).toBe(false);
    expect(ops.auto_complete_returned_bookings.success).toBe(true);
  });

  it('4. Both operations fail returns total failure status and HTTP 500', async () => {
    mockRpc.mockImplementation(async () => {
      return { data: null, error: { message: 'System unavailable' } };
    });

    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'GET',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(500);
    expect(rec.body?.ok).toBe(false);
    expect(rec.body?.status).toBe('failure');
  });

  it('5. Unauthorized Cron requests are rejected with HTTP 401', async () => {
    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'GET',
        headers: { authorization: 'Bearer wrong-secret' },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('6. Missing CRON_SECRET is rejected with HTTP 401', async () => {
    delete process.env.CRON_SECRET;
    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'GET',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('7. RPC returns unexpected data (null/undefined) handled gracefully', async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });

    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'GET',
        headers: { authorization: 'Bearer test-cron-secret-123' },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.expiredCount).toBe(0);
    expect(rec.body?.autoCompletedCount).toBe(0);
  });

  it('8. Logging records correct operation name and correlation ID', async () => {
    const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockRpc.mockResolvedValue({ data: 1, error: null });

    const rec = createMockRes();
    await handleCronExpireBookings(
      {
        method: 'GET',
        headers: {
          authorization: 'Bearer test-cron-secret-123',
          'x-correlation-id': 'corr-cron-999',
        },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.correlationId).toBe('corr-cron-999');
    expect(consoleSpy).toHaveBeenCalled();
    const logCallArg = consoleSpy.mock.calls[0]?.[1] || '';
    expect(logCallArg).toContain('corr-cron-999');
    expect(logCallArg).toContain('expire_stale_pending_bookings');
    expect(logCallArg).toContain('auto_complete_returned_bookings');
    consoleSpy.mockRestore();
  });
});
