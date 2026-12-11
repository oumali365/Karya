import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';
import {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  createSignedToken,
} from '../../server/security';

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockGetUser = vi.fn();

const mockSupabaseClient = {
  rpc: mockRpc,
  from: mockFrom,
  auth: {
    getUser: mockGetUser,
  },
};

const mockGetSupabaseServiceClient = vi.fn(() => mockSupabaseClient);

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockGetSupabaseServiceClient(),
  getServerSupabaseConfig: () => ({
    url: 'https://test.supabase.co',
    serviceRoleKey: 'test-service-role-key-012345678901234567890123456789',
  }),
}));

import {
  handleAdminAction,
  handleAdminDashboard,
  handleAdminVerifyPin,
} from '../../server/adminHandlers';

const VALID_BOOKING_ID = '11111111-1111-4111-8111-111111111111';
const VALID_PAYOUT_ID = '22222222-2222-4222-8222-222222222222';
const VALID_BANK_ID = '33333333-3333-4333-8333-333333333333';
const VALID_AGENCY_ID = '44444444-4444-4444-8444-444444444444';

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

function makeSignedAdminCookie(): string {
  const token = createSignedToken('admin', ADMIN_SESSION_TTL_MS);
  return `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`;
}

function makeActionReq(
  action: string,
  payload: Record<string, unknown>,
  overrides: Partial<ApiRequest> = {},
): ApiRequest {
  return {
    method: 'POST',
    headers: {
      'x-requested-with': 'XMLHttpRequest',
      cookie: makeSignedAdminCookie(),
    },
    body: { action, payload },
    ...overrides,
  };
}

describe('Admin Financial Server Handlers (/api/admin/dashboard & /api/admin/action)', () => {
  const prevAdminPin = process.env.ADMIN_PIN;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_PIN = '998877';
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
  });

  afterEach(() => {
    process.env.ADMIN_PIN = prevAdminPin;
  });

  describe('Authentication & CSRF enforcement', () => {
    it('rejects unauthenticated GET /api/admin/dashboard with 401 and hits zero RPCs', async () => {
      const rec = createMockRes();
      await handleAdminDashboard(
        {
          method: 'GET',
          headers: {},
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(401);
      expect(mockRpc).not.toHaveBeenCalled();
      expect(mockFrom).not.toHaveBeenCalled();
    });

    it('rejects POST /api/admin/action missing CSRF protection with 403', async () => {
      const rec = createMockRes();
      await handleAdminAction(
        {
          method: 'POST',
          headers: { cookie: makeSignedAdminCookie() },
          body: { action: 'verify_payment', payload: { bookingId: VALID_BOOKING_ID } },
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(403);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('rejects unauthenticated POST /api/admin/action with 401', async () => {
      const rec = createMockRes();
      await handleAdminAction(
        {
          method: 'POST',
          headers: { 'x-requested-with': 'XMLHttpRequest' },
          body: { action: 'verify_payment', payload: { bookingId: VALID_BOOKING_ID } },
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(401);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('returns platform_banks alongside dashboard data for authenticated admin sessions', async () => {
      const orderCreatedMock = vi.fn().mockResolvedValue({
        data: [
          { id: VALID_BANK_ID, code: 'CIH', is_active: true },
          { id: '55555555-5555-4555-8555-555555555555', code: 'ATW', is_active: false },
        ],
        error: null,
      });
      const orderSortMock = vi.fn(() => ({ order: orderCreatedMock }));
      const selectMock = vi.fn(() => ({ order: orderSortMock }));
      mockFrom.mockReturnValue({ select: selectMock });

      mockRpc.mockImplementation(async (fnName: string) => {
        if (fnName === 'admin_get_dashboard_data') {
          return { data: { bookings: [], payouts: [], agencies: [] }, error: null };
        }
        return { data: { pending_payouts: 1 }, error: null };
      });

      const rec = createMockRes();
      await handleAdminDashboard(
        {
          method: 'GET',
          headers: { cookie: makeSignedAdminCookie() },
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(200);
      expect(mockFrom).toHaveBeenCalledWith('platform_banks');
      expect(Array.isArray(rec.body?.platform_banks)).toBe(true);
      expect((rec.body?.platform_banks as unknown[]).length).toBe(2);
    });
  });

  describe('Input validation & RPC dispatch across all 6 financial operations', () => {
    it('A. verify_payment validates UUID and dispatches admin_verify_payment', async () => {
      const badRec = createMockRes();
      await handleAdminAction(makeActionReq('verify_payment', { bookingId: 'not-a-uuid' }), badRec.res);
      expect(badRec.statusCode).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const goodRec = createMockRes();
      await handleAdminAction(
        makeActionReq('verify_payment', {
          bookingId: VALID_BOOKING_ID,
          idempotencyKey: `admin-verify:${VALID_BOOKING_ID}`,
        }),
        goodRec.res,
      );

      expect(goodRec.statusCode).toBe(200);
      expect(goodRec.body?.ok).toBe(true);
      expect(mockRpc).toHaveBeenCalledWith('admin_verify_payment', {
        p_booking_id: VALID_BOOKING_ID,
        p_admin_pin: '998877',
        p_idempotency_key: `admin-verify:${VALID_BOOKING_ID}`,
      });
    });

    it('B. reject_payment rejects blank reason and dispatches admin_reject_payment', async () => {
      const badRec = createMockRes();
      await handleAdminAction(
        makeActionReq('reject_payment', { bookingId: VALID_BOOKING_ID, reason: '   ' }),
        badRec.res,
      );
      expect(badRec.statusCode).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const goodRec = createMockRes();
      await handleAdminAction(
        makeActionReq('reject_payment', {
          bookingId: VALID_BOOKING_ID,
          reason: 'صورة الوصل غير واضحة',
        }),
        goodRec.res,
      );

      expect(goodRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith('admin_reject_payment', {
        p_booking_id: VALID_BOOKING_ID,
        p_reason: 'صورة الوصل غير واضحة',
        p_admin_pin: '998877',
      });
    });

    it('C. resolve_dispute validates resolution enum & split amount and dispatches admin_resolve_dispute', async () => {
      const badResType = createMockRes();
      await handleAdminAction(
        makeActionReq('resolve_dispute', {
          bookingId: VALID_BOOKING_ID,
          resolution: 'unsupported_mode',
          refundAmount: 50,
        }),
        badResType.res,
      );
      expect(badResType.statusCode).toBe(400);

      const badSplitZero = createMockRes();
      await handleAdminAction(
        makeActionReq('resolve_dispute', {
          bookingId: VALID_BOOKING_ID,
          resolution: 'resolved_split',
          refundAmount: 0,
        }),
        badSplitZero.res,
      );
      expect(badSplitZero.statusCode).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const splitRec = createMockRes();
      await handleAdminAction(
        makeActionReq('resolve_dispute', {
          bookingId: VALID_BOOKING_ID,
          resolution: 'resolved_split',
          refundAmount: 45.5,
          reason: 'تسوية جزئية بالتراضي',
        }),
        splitRec.res,
      );

      expect(splitRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith('admin_resolve_dispute', {
        p_booking_id: VALID_BOOKING_ID,
        p_resolution: 'resolved_split',
        p_refund_amount: 45.5,
        p_reason: 'تسوية جزئية بالتراضي',
        p_admin_pin: '998877',
      });
    });

    it('D. upsert_platform_bank & toggle_platform_bank validate inputs and call SQL RPCs', async () => {
      const missingFieldRec = createMockRes();
      await handleAdminAction(
        makeActionReq('upsert_platform_bank', {
          code: 'CIH',
          shortName: 'CIH Bank',
          displayNameAr: 'بنك CIH',
          accountHolderName: '',
          rib: '2307800001234',
        }),
        missingFieldRec.res,
      );
      expect(missingFieldRec.statusCode).toBe(400);

      const badToggleRec = createMockRes();
      await handleAdminAction(
        makeActionReq('toggle_platform_bank', { bankId: VALID_BANK_ID, isActive: 'true' }),
        badToggleRec.res,
      );
      expect(badToggleRec.statusCode).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();

      mockRpc.mockResolvedValueOnce({ data: VALID_BANK_ID, error: null });
      const upsertRec = createMockRes();
      await handleAdminAction(
        makeActionReq('upsert_platform_bank', {
          id: null,
          code: 'cashplus',
          shortName: 'Cash Plus',
          displayNameAr: 'كاش بلوس',
          accountHolderName: 'Karya SARL',
          rib: '0661122334',
          channelType: 'payment_agency',
          sortOrder: 4,
          isActive: true,
        }),
        upsertRec.res,
      );
      expect(upsertRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith('admin_upsert_platform_bank', {
        p_id: null,
        p_code: 'CASHPLUS',
        p_short_name: 'Cash Plus',
        p_display_name_ar: 'كاش بلوس',
        p_account_holder_name: 'Karya SARL',
        p_rib: '0661122334',
        p_logo_url: null,
        p_channel_type: 'payment_agency',
        p_sort_order: 4,
        p_is_active: true,
        p_admin_pin: '998877',
      });

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const toggleRec = createMockRes();
      await handleAdminAction(
        makeActionReq('toggle_platform_bank', { bankId: VALID_BANK_ID, isActive: false }),
        toggleRec.res,
      );
      expect(toggleRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith('admin_toggle_platform_bank', {
        p_bank_id: VALID_BANK_ID,
        p_is_active: false,
        p_admin_pin: '998877',
      });
    });

    it('E. manage_agency_perks enforces [0..0.5], preserves null on unrelated updates, and passes 0 to reset', async () => {
      const badOverRec = createMockRes();
      await handleAdminAction(
        makeActionReq('manage_agency_perks', {
          agencyId: VALID_AGENCY_ID,
          commission_override: 0.75,
        }),
        badOverRec.res,
      );
      expect(badOverRec.statusCode).toBe(400);

      const badNegativeRec = createMockRes();
      await handleAdminAction(
        makeActionReq('manage_agency_perks', {
          agencyId: VALID_AGENCY_ID,
          commission_override: -0.05,
        }),
        badNegativeRec.res,
      );
      expect(badNegativeRec.statusCode).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const setRec = createMockRes();
      await handleAdminAction(
        makeActionReq('manage_agency_perks', {
          agencyId: VALID_AGENCY_ID,
          commission_override: 0.08,
        }),
        setRec.res,
      );
      expect(setRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith('admin_manage_agency_perks', {
        p_agency_id: VALID_AGENCY_ID,
        p_admin_pin: '998877',
        p_is_trusted_badge: null,
        p_boost_priority: null,
        p_commission_override: 0.08,
        p_restriction_level: null,
        p_reset_warnings: false,
      });

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const resetRec = createMockRes();
      await handleAdminAction(
        makeActionReq('manage_agency_perks', {
          agencyId: VALID_AGENCY_ID,
          commission_override: 0,
        }),
        resetRec.res,
      );
      expect(resetRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenLastCalledWith('admin_manage_agency_perks', {
        p_agency_id: VALID_AGENCY_ID,
        p_admin_pin: '998877',
        p_is_trusted_badge: null,
        p_boost_priority: null,
        p_commission_override: 0,
        p_restriction_level: null,
        p_reset_warnings: false,
      });
    });

    it('F. mark_payout_sent requires UUID + bankTransferReference and dispatches admin_mark_payout_sent', async () => {
      const missingRefRec = createMockRes();
      await handleAdminAction(
        makeActionReq('mark_payout_sent', {
          payoutId: VALID_PAYOUT_ID,
          bankTransferReference: '   ',
        }),
        missingRefRec.res,
      );
      expect(missingRefRec.statusCode).toBe(400);
      expect(mockRpc).not.toHaveBeenCalled();

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const goodRec = createMockRes();
      await handleAdminAction(
        makeActionReq('mark_payout_sent', {
          payoutId: VALID_PAYOUT_ID,
          idempotencyKey: `admin-payout:${VALID_PAYOUT_ID}`,
          bankTransferReference: 'VIR-CIH-2026-0041',
        }),
        goodRec.res,
      );
      expect(goodRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith('admin_mark_payout_sent', {
        p_payout_id: VALID_PAYOUT_ID,
        p_admin_pin: '998877',
        p_idempotency_key: `admin-payout:${VALID_PAYOUT_ID}`,
        p_bank_transfer_reference: 'VIR-CIH-2026-0041',
      });
    });

    it('propagates RPC business errors as HTTP 400 with error message', async () => {
      mockRpc.mockResolvedValueOnce({
        data: null,
        error: { message: 'الحجز غير موجود أو ليس في حالة نزاع قائمة' },
      });

      const rec = createMockRes();
      await handleAdminAction(
        makeActionReq('resolve_dispute', {
          bookingId: VALID_BOOKING_ID,
          resolution: 'resolved_agency',
          refundAmount: 0,
          reason: 'توضيح',
        }),
        rec.res,
      );

      expect(rec.statusCode).toBe(400);
      expect(rec.body?.error).toContain('ليس في حالة نزاع قائمة');
    });

    it('sanitizes internal DB / permission errors in admin actions without leaking internals', async () => {
      mockRpc.mockResolvedValueOnce({
        data: null,
        error: { message: 'permission denied for function admin_verify_payment with service_role' },
      });

      const rec = createMockRes();
      await handleAdminAction(
        makeActionReq('verify_payment', {
          bookingId: VALID_BOOKING_ID,
        }),
        rec.res,
      );

      expect(rec.statusCode).toBe(400);
      expect(String(rec.body?.error)).not.toMatch(/permission denied|service_role/i);
      expect(rec.body?.error).toBe('تعذر تنفيذ عملية الإدارة.');
    });
  });

  describe('Track A: handleAdminVerifyPin strictly uses service_role and fails closed', () => {
    it('fails closed with 503 when ADMIN_PIN is unset and service_role client is missing (never falls back to anonKey fetch)', async () => {
      delete process.env.ADMIN_PIN;
      mockGetSupabaseServiceClient.mockReturnValue(null as unknown as typeof mockSupabaseClient);
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const rec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-for': '10.0.0.51',
          },
          socket: { remoteAddress: '10.0.0.51' },
          body: { pin: '123456' },
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(503);
      expect(rec.body?.notConfigured).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mockRpc).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it('calls verify_admin_pin exclusively via service_role client and handles valid/invalid PINs', async () => {
      delete process.env.ADMIN_PIN;
      mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);

      mockRpc.mockResolvedValueOnce({ data: false, error: null });
      const badRec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-for': '10.0.0.52',
          },
          socket: { remoteAddress: '10.0.0.52' },
          body: { pin: 'wrong-pin' },
        },
        badRec.res,
      );
      expect(badRec.statusCode).toBe(401);
      expect(mockRpc).toHaveBeenCalledWith('verify_admin_pin', { p_pin: 'wrong-pin' });

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const goodRec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-for': '10.0.0.53',
          },
          socket: { remoteAddress: '10.0.0.53' },
          body: { pin: 'valid-db-pin' },
        },
        goodRec.res,
      );
      expect(goodRec.statusCode).toBe(200);
      expect(goodRec.body?.ok).toBe(true);
      expect(typeof goodRec.body?.token).toBe('string');
    });

    it('fails closed with sanitized 500 when verify_admin_pin RPC returns an internal DB error', async () => {
      delete process.env.ADMIN_PIN;
      mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
      mockRpc.mockResolvedValueOnce({
        data: null,
        error: { message: 'permission denied for function verify_admin_pin' },
      });

      const rec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-for': '10.0.0.54',
          },
          socket: { remoteAddress: '10.0.0.54' },
          body: { pin: '123456' },
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(500);
      expect(rec.body?.ok).toBe(false);
      expect(String(rec.body?.error)).not.toContain('permission denied');
      expect(rec.body?.error).toBe('تعذر التحقق من الرمز السري للإدارة حالياً.');
    });
  });
});
