import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';

const { mockRpc, mockFrom, mockGetSupabaseServiceClient } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockGetSupabaseServiceClient: vi.fn(),
}));

vi.mock('../../server/supabaseAdmin.ts', () => ({
  getSupabaseServiceClient: mockGetSupabaseServiceClient,
}));

import { validateBookingTransition } from '../bookingPolicy';
import { isSecurityConfigError, withApiErrorGuard } from '../../server/http';
import {
  getVoucherSigningSecret,
  resetRateLimit,
  verifyCsrfProtection,
} from '../../server/security';
import {
  handleBookingVoucher,
  handleCreateBooking,
  handleCustomerBookingLookup,
} from '../../server/bookingHandlers';
import { handleAdminSession } from '../../server/adminHandlers';
import { handleAgencySession } from '../../server/agencyHandlers';
import { handleHealthCheck } from '../../server/healthHandler';
import healthRoute from '../../../api/health';

function createMockRes() {
  let statusCode = 200;
  let body: any = null;
  const headers: Record<string, string | string[]> = {};

  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return payload;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
      return res;
    },
  };

  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    get headers() {
      return headers;
    },
  };
}

const VALID_CAR_ID = '11111111-1111-4111-8111-111111111111';
const VALID_BANK_ID = '22222222-2222-4222-8222-222222222222';

describe('Batch 1 & Batch 2 Hardening Verification', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origVitest = process.env.VITEST;
  const origVoucherSecret = process.env.VOUCHER_SIGNING_SECRET;
  const origRateSecret = process.env.RATE_LIMIT_SECRET;
  const origAdminSecret = process.env.ADMIN_SESSION_SECRET;
  const origAllowedOrigins = process.env.ALLOWED_ORIGINS;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'test';
    delete process.env.VERCEL;
    delete process.env.VOUCHER_SIGNING_SECRET;
    process.env.ALLOWED_ORIGINS = 'https://karya.ma';
    mockGetSupabaseServiceClient.mockReturnValue({
      rpc: mockRpc,
      from: mockFrom,
    });
    mockRpc.mockResolvedValue({
      data: { allowed: true, retry_after_sec: 0 },
      error: null,
    });
  });

  afterEach(() => {
    if (origNodeEnv !== undefined) process.env.NODE_ENV = origNodeEnv;
    else delete process.env.NODE_ENV;
    if (origVercel !== undefined) process.env.VERCEL = origVercel;
    else delete process.env.VERCEL;
    if (origVitest !== undefined) process.env.VITEST = origVitest;
    else delete process.env.VITEST;
    if (origVoucherSecret !== undefined) process.env.VOUCHER_SIGNING_SECRET = origVoucherSecret;
    else delete process.env.VOUCHER_SIGNING_SECRET;
    if (origRateSecret !== undefined) process.env.RATE_LIMIT_SECRET = origRateSecret;
    else delete process.env.RATE_LIMIT_SECRET;
    if (origAdminSecret !== undefined) process.env.ADMIN_SESSION_SECRET = origAdminSecret;
    else delete process.env.ADMIN_SESSION_SECRET;
    if (origAllowedOrigins !== undefined) process.env.ALLOWED_ORIGINS = origAllowedOrigins;
    else delete process.env.ALLOWED_ORIGINS;
  });

  it('Batch 1.1: system actor is allowed to transition returned bookings to completed', () => {
    expect(validateBookingTransition('returned', 'completed', 'system')).toEqual({
      valid: true,
    });
  });

  it('Batch 1.2: handleCreateBooking rejects past deliveryAt beyond clock-skew grace window', async () => {
    const pastDelivery = new Date(Date.now() - 25 * 60 * 1000).toISOString();
    const rec = createMockRes();
    await handleCreateBooking(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          host: 'karya.ma',
          'sec-fetch-site': 'same-origin',
          'x-requested-with': 'XMLHttpRequest',
        },
        socket: { remoteAddress: '198.51.100.40' },
        body: {
          agencyCarId: VALID_CAR_ID,
          customerName: 'كريم بناني',
          customerCin: 'BE123456',
          customerPhone: '0661223344',
          days: 3,
          deliveryAt: pastDelivery,
          platformBankId: VALID_BANK_ID,
          customerLicenseNumber: '15/44321',
          customerLicenseIssueDate: '2020-01-15',
          pickupLocation: 'الدار البيضاء',
          idempotencyKey: 'past-date-check-1',
        },
      } as ApiRequest,
      rec.res,
    );

    expect(rec.statusCode).toBe(400);
    expect(rec.body?.ok).toBe(false);
    expect(String(rec.body?.error)).toContain('الحاضر أو المستقبل');
    expect(mockRpc).not.toHaveBeenCalled();

    // Near-now date within 10-minute clock-skew grace window should proceed to RPC
    mockRpc.mockResolvedValueOnce({
      data: [
        {
          booking_id: VALID_CAR_ID,
          booking_code: 'KRY-NEAR1',
          total_amount: 900,
          commission_amount: 90,
          agency_payout_amount: 810,
          customer_access_token: 'a'.repeat(48),
        },
      ],
      error: null,
    });
    const nearNowRec = createMockRes();
    await handleCreateBooking(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          host: 'karya.ma',
          'sec-fetch-site': 'same-origin',
          'x-requested-with': 'XMLHttpRequest',
        },
        socket: { remoteAddress: '198.51.100.40' },
        body: {
          agencyCarId: VALID_CAR_ID,
          customerName: 'كريم بناني',
          customerCin: 'BE123456',
          customerPhone: '0661223344',
          days: 3,
          deliveryAt: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
          platformBankId: VALID_BANK_ID,
          customerLicenseNumber: '15/44321',
          customerLicenseIssueDate: '2020-01-15',
          pickupLocation: 'الدار البيضاء',
          idempotencyKey: 'near-now-check-1',
        },
      } as ApiRequest,
      nearNowRec.res,
    );
    expect(nearNowRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('create_booking', expect.any(Object));
  });

  it('Batch 1.3: SQL migrations enforce past-delivery check and clean dispute resolution accounting', () => {
    const rootDir = process.cwd();
    const sql0004 = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0004_public_and_customer_rpcs.sql'),
      'utf8',
    );
    const sql0006 = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0006_admin_and_settlement_rpcs.sql'),
      'utf8',
    );

    expect(sql0004).toContain("p_delivery_at < NOW() - INTERVAL '10 minutes'");
    expect(sql0006).toContain('IF v_booking.returned_at IS NULL AND v_booking.agency_id IS NOT NULL THEN');
    expect(sql0006).not.toContain("'غير متوفر'");
  });

  it('Batch 2.1: VOUCHER_SIGNING_SECRET is mandatory in production and mapped to 503 via withApiErrorGuard', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ADMIN_SESSION_SECRET = 'admin-secret-value-at-least-32-characters-long';
    delete process.env.VOUCHER_SIGNING_SECRET;

    expect(() => getVoucherSigningSecret()).toThrowError(
      /VOUCHER_SIGNING_SECRET is mandatory in production/i,
    );
    expect(
      isSecurityConfigError(new Error('VOUCHER_SIGNING_SECRET missing')),
    ).toBe(true);

    const guarded = withApiErrorGuard(() => {
      getVoucherSigningSecret();
    });
    const guardRec = createMockRes();
    await guarded({ method: 'GET', headers: {} }, guardRec.res);
    expect(guardRec.statusCode).toBe(503);
    expect(guardRec.body?.notConfigured).toBe(true);

    // Valid dedicated secret works in production
    process.env.VOUCHER_SIGNING_SECRET = 'voucher-signing-secret-distinct-32-chars-min';
    expect(getVoucherSigningSecret()).toBe('voucher-signing-secret-distinct-32-chars-min');

    // handleBookingVoucher propagates security config error rather than masking it as 500
    delete process.env.VOUCHER_SIGNING_SECRET;
    process.env.RATE_LIMIT_SECRET = 'rate-limit-secret-value-at-least-32-chars';
    mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'check_rate_limit') {
        return { data: { allowed: true, retry_after_sec: 0 }, error: null };
      }
      if (fn === 'get_booking_voucher_for_customer_v1') {
        return {
          data: {
            booking_id: VALID_CAR_ID,
            booking_code: 'KRY-VCH1',
            status: 'confirmed',
            agency_id: VALID_BANK_ID,
            days: 3,
            daily_price: 250,
            total_amount: 750,
            commission_amount: 75,
            agency_payout_amount: 675,
            delivery_at: '2026-12-25T10:00:00.000Z',
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const guardedVoucher = withApiErrorGuard(handleBookingVoucher);
    const voucherRec = createMockRes();
    await guardedVoucher(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          host: 'karya.ma',
          'sec-fetch-site': 'same-origin',
          'x-requested-with': 'XMLHttpRequest',
        },
        socket: { remoteAddress: '198.51.100.41' },
        body: {
          bookingCode: 'KRY-VCH1',
          customerPhone: '0661223344',
        },
      } as ApiRequest,
      voucherRec.res,
    );
    expect(voucherRec.statusCode).toBe(503);
    expect(voucherRec.body?.notConfigured).toBe(true);
  });

  it('Batch 2.2: resetRateLimit safely logs and returns instead of crashing when RATE_LIMIT_SECRET is absent in production', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.RATE_LIMIT_SECRET;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(resetRateLimit('admin-pin:127.0.0.1')).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('Batch 2.3: verifyCsrfProtection closes hostless origin/referer, origin/referer mismatch, protocol downgrade, and prod host-only XHR bypasses', () => {
    // Hostless Origin or Referer must be rejected even with X-Requested-With
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          origin: 'https://evil.com',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(false);
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          referer: 'https://evil.com/path',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(false);

    // Mismatched Origin and Referer must be rejected
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          host: 'karya.ma',
          origin: 'https://karya.ma',
          referer: 'http://karya.ma/admin',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(false);

    // Protocol downgrade under HTTPS proxy must be rejected
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          host: 'karya.ma',
          origin: 'http://karya.ma',
          'x-forwarded-proto': 'https',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(false);

    // Production request with Host + X-Requested-With but no Origin/Referer/Sec-Fetch-Site must be rejected
    process.env.NODE_ENV = 'production';
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          host: 'karya.ma',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(false);

    // Valid same-origin production request succeeds
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          host: 'karya.ma',
          origin: 'https://karya.ma',
          'sec-fetch-site': 'same-origin',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(true);
  });

  it('Batch 2.4 & 2.5: sensitive endpoints set Cache-Control: no-store, private and /api/health uses withApiErrorGuard', async () => {
    const adminRec = createMockRes();
    await handleAdminSession({ method: 'GET', headers: {} }, adminRec.res);
    expect(adminRec.headers['cache-control']).toBe('no-store, private');
    expect(adminRec.headers['pragma']).toBe('no-cache');

    const agencyRec = createMockRes();
    await handleAgencySession({ method: 'GET', headers: {} }, agencyRec.res);
    expect(agencyRec.headers['cache-control']).toBe('no-store, private');

    const lookupRec = createMockRes();
    await handleCustomerBookingLookup({ method: 'GET', headers: {} }, lookupRec.res);
    expect(lookupRec.headers['cache-control']).toBe('no-store, private');

    const healthRec = createMockRes();
    await handleHealthCheck({ method: 'GET', headers: {} }, healthRec.res);
    expect(healthRec.headers['cache-control']).toBe('no-store, private');

    // /api/health catches unexpected errors cleanly via withApiErrorGuard
    const wrappedRec = createMockRes();
    await healthRoute({ method: 'GET', headers: {}, query: undefined } as ApiRequest, wrappedRec.res);
    expect(wrappedRec.statusCode).toBe(200);
    expect(wrappedRec.headers['x-correlation-id']).toBeTruthy();
    expect(wrappedRec.headers['cache-control']).toBe('no-store, private');
  });
});
