import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockCreateSignedUploadUrl = vi.fn();
const mockStorageList = vi.fn();
const mockStorageRemove = vi.fn();

const mockSupabaseClient = {
  rpc: mockRpc,
  from: mockFrom,
  storage: {
    from: vi.fn(() => ({
      createSignedUploadUrl: mockCreateSignedUploadUrl,
      list: mockStorageList,
      remove: mockStorageRemove,
    })),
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
  handleCancelDraft,
  handleCreateBooking,
  handleCustomerBookingLookup,
  handleCustomerRefundRequest,
  handleCustomerSubmitComplaint,
  handleCustomerSubmitReview,
  handleReceiptUploadUrl,
} from '../../server/bookingHandlers';
import { handleAgencyAuth } from '../../server/agencyHandlers';
import { handleAdminDashboard } from '../../server/adminHandlers';
import {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  createSignedToken,
} from '../../server/security';
import {
  createBookingVoucherQrToken,
  verifyBookingVoucherQrToken,
} from '../../server/voucherSigning';

const VALID_BOOKING_ID = '11111111-1111-4111-8111-111111111111';
const VALID_CAR_ID = '22222222-2222-4222-8222-222222222222';
const VALID_BANK_ID = '33333333-3333-4333-8333-333333333333';
const VALID_AGENCY_ID = '44444444-4444-4444-8444-444444444444';
const VALID_BOOKING_CODE = 'KRY-PH2001';
const VALID_TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef';

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

interface MockRecorder {
  statusCode: number;
  body: Record<string, any> | null;
  headers: Record<string, string | string[]>;
  res: ApiResponse;
}

function createMockRes(): MockRecorder {
  const rec: MockRecorder = {
    statusCode: 200,
    body: null,
    headers: {},
    res: {
      status(code: number) {
        rec.statusCode = code;
        return rec.res;
      },
      json(body: unknown) {
        rec.body = body as Record<string, any>;
        return rec.res;
      },
      setHeader(name: string, value: string | string[]) {
        rec.headers[name.toLowerCase()] = value;
        return rec.res;
      },
    },
  };
  return rec;
}

function mockBookingsLookup(row: Record<string, unknown> | null) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  mockFrom.mockImplementation((table: string) => {
    if (table === 'bookings') {
      return { select };
    }
    return {
      select: () => ({
        order: () => ({
          order: vi.fn().mockResolvedValue({ data: [], error: null }),
        }),
      }),
    };
  });
}

describe('Phase 2 Hardening — Customer Server APIs, Receipt Cleanup, QR Secret Isolation, Agency Profile & Admin Pagination', () => {
  const origVoucherSecret = process.env.VOUCHER_SIGNING_SECRET;
  const origAdminSecret = process.env.ADMIN_SESSION_SECRET;
  const origSupabaseUrl = process.env.SUPABASE_URL;
  const origAllowedOrigins = process.env.ALLOWED_ORIGINS;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
    process.env.SUPABASE_URL = 'https://demo-karya.supabase.co';
    process.env.ALLOWED_ORIGINS = 'https://karya.ma';
  });

  afterEach(() => {
    if (origVoucherSecret !== undefined) {
      process.env.VOUCHER_SIGNING_SECRET = origVoucherSecret;
    } else {
      delete process.env.VOUCHER_SIGNING_SECRET;
    }
    if (origAdminSecret !== undefined) {
      process.env.ADMIN_SESSION_SECRET = origAdminSecret;
    } else {
      delete process.env.ADMIN_SESSION_SECRET;
    }
    if (origSupabaseUrl !== undefined) {
      process.env.SUPABASE_URL = origSupabaseUrl;
    } else {
      delete process.env.SUPABASE_URL;
    }
    if (origAllowedOrigins !== undefined) {
      process.env.ALLOWED_ORIGINS = origAllowedOrigins;
    } else {
      delete process.env.ALLOWED_ORIGINS;
    }
  });

  it('1. handleCreateBooking enforces CSRF, validates payload, maps CAR_NOT_AVAILABLE to 409, and creates booking', async () => {
    const csrfFail = createMockRes();
    await handleCreateBooking(
      {
        method: 'POST',
        headers: { origin: 'https://evil.example', host: 'karya.ma' },
        socket: { remoteAddress: '198.51.100.1' },
        body: {},
      } as ApiRequest,
      csrfFail.res,
    );
    expect(csrfFail.statusCode).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();

    const sameOriginHeaders = {
      origin: 'https://karya.ma',
      host: 'karya.ma',
      'x-requested-with': 'XMLHttpRequest',
    };

    const invalidPayload = createMockRes();
    await handleCreateBooking(
      {
        method: 'POST',
        headers: sameOriginHeaders,
        socket: { remoteAddress: '198.51.100.2' },
        body: { agencyCarId: VALID_CAR_ID, days: 2 },
      } as ApiRequest,
      invalidPayload.res,
    );
    expect(invalidPayload.statusCode).toBe(400);

    const validBody = {
      agencyCarId: VALID_CAR_ID,
      customerName: 'سعيد العلمي',
      customerCin: 'AB123456',
      customerPhone: '0661001122',
      days: 4,
      deliveryAt: '2026-12-25T10:00:00.000Z',
      platformBankId: VALID_BANK_ID,
      deliveryNotes: 'مكان الاستلام: الدار البيضاء',
      customerLicenseNumber: '14/99881',
      customerLicenseIssueDate: '2020-01-15',
      pickupLocation: 'الدار البيضاء',
      idempotencyKey: 'draft-key-12345678',
    };

    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'CAR_NOT_AVAILABLE' },
    });
    const conflictRec = createMockRes();
    await handleCreateBooking(
      {
        method: 'POST',
        headers: sameOriginHeaders,
        socket: { remoteAddress: '198.51.100.3' },
        body: validBody,
      } as ApiRequest,
      conflictRec.res,
    );
    expect(conflictRec.statusCode).toBe(409);

    mockRpc.mockResolvedValueOnce({
      data: [
        {
          booking_id: VALID_BOOKING_ID,
          booking_code: VALID_BOOKING_CODE,
          total_amount: 1200,
          commission_amount: 120,
          agency_payout_amount: 1080,
          customer_access_token: VALID_TOKEN,
        },
      ],
      error: null,
    });
    const okRec = createMockRes();
    await handleCreateBooking(
      {
        method: 'POST',
        headers: sameOriginHeaders,
        socket: { remoteAddress: '198.51.100.4' },
        body: validBody,
      } as ApiRequest,
      okRec.res,
    );
    expect(okRec.statusCode).toBe(200);
    expect(okRec.body?.ok).toBe(true);
    expect(okRec.body?.booking?.booking_code).toBe(VALID_BOOKING_CODE);
  });

  it('2. handleCustomerBookingLookup supports Bearer token mode and phone mode', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{ booking_id: VALID_BOOKING_ID, booking_code: VALID_BOOKING_CODE }],
      error: null,
    });
    const tokenRec = createMockRes();
    await handleCustomerBookingLookup(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          authorization: `Bearer ${VALID_TOKEN}`,
        },
        socket: { remoteAddress: '198.51.100.5' },
        body: { mode: 'token' },
      } as ApiRequest,
      tokenRec.res,
    );
    expect(tokenRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('get_customer_bookings_by_token', {
      p_access_token: VALID_TOKEN,
    });

    mockRpc.mockResolvedValueOnce({
      data: [{ booking_id: VALID_BOOKING_ID, booking_code: VALID_BOOKING_CODE }],
      error: null,
    });
    const phoneRec = createMockRes();
    await handleCustomerBookingLookup(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        socket: { remoteAddress: '198.51.100.6' },
        body: {
          mode: 'phone',
          bookingCode: VALID_BOOKING_CODE.toLowerCase(),
          customerPhone: '0661001122',
        },
      } as ApiRequest,
      phoneRec.res,
    );
    expect(phoneRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenLastCalledWith('get_customer_booking_by_phone', {
      p_booking_code: VALID_BOOKING_CODE,
      p_customer_phone: '0661001122',
    });
  });

  it('3. handleCustomerRefundRequest closes short-phone bypass and requires valid Bearer token or matching >=8-digit phone', async () => {
    // Missing Bearer and 6-digit partial phone -> 401 (never reaches DB RPC)
    const shortPhoneRec = createMockRes();
    await handleCustomerRefundRequest(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        socket: { remoteAddress: '198.51.100.7' },
        body: {
          bookingId: VALID_BOOKING_ID,
          bookingCode: VALID_BOOKING_CODE,
          customerRib: '230780000123456789012345',
          reason: 'عدم توفر السيارة',
          customerPhone: '066100',
        },
      } as ApiRequest,
      shortPhoneRec.res,
    );
    expect(shortPhoneRec.statusCode).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();

    // Wrong phone against DB record -> 403
    mockBookingsLookup({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'payment_verified',
      customer_phone: '+212 661-001122',
      customer_access_token_hash: sha256Hex(VALID_TOKEN),
    });
    const wrongPhoneRec = createMockRes();
    await handleCustomerRefundRequest(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        socket: { remoteAddress: '198.51.100.8' },
        body: {
          bookingId: VALID_BOOKING_ID,
          bookingCode: VALID_BOOKING_CODE,
          customerRib: '230780000123456789012345',
          reason: 'عدم توفر السيارة',
          customerPhone: '0661999999',
        },
      } as ApiRequest,
      wrongPhoneRec.res,
    );
    expect(wrongPhoneRec.statusCode).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();

    // Matching normalized Moroccan phone -> 200
    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    const matchPhoneRec = createMockRes();
    await handleCustomerRefundRequest(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        socket: { remoteAddress: '198.51.100.9' },
        body: {
          bookingId: VALID_BOOKING_ID,
          bookingCode: VALID_BOOKING_CODE,
          customerRib: '230780000123456789012345',
          reason: 'عدم توفر السيارة',
          customerPhone: '0661 00 11 22',
        },
      } as ApiRequest,
      matchPhoneRec.res,
    );
    expect(matchPhoneRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('request_full_refund', {
      p_booking_id: VALID_BOOKING_ID,
      p_booking_code: VALID_BOOKING_CODE,
      p_customer_rib: '230780000123456789012345',
      p_reason: 'عدم توفر السيارة',
      p_customer_phone: '+212 661-001122',
    });
  });

  it('4. handleCustomerSubmitReview and handleCustomerSubmitComplaint verify ownership and dispatch RPCs', async () => {
    mockBookingsLookup({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'completed',
      customer_phone: '0661001122',
      customer_access_token_hash: sha256Hex(VALID_TOKEN),
    });

    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    const reviewRec = createMockRes();
    await handleCustomerSubmitReview(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          authorization: `Bearer ${VALID_TOKEN}`,
        },
        socket: { remoteAddress: '198.51.100.10' },
        body: {
          bookingId: VALID_BOOKING_ID,
          bookingCode: VALID_BOOKING_CODE,
          rating: 5,
          comment: 'خدمة ممتازة',
        },
      } as ApiRequest,
      reviewRec.res,
    );
    expect(reviewRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('submit_booking_review', {
      p_booking_id: VALID_BOOKING_ID,
      p_booking_code: VALID_BOOKING_CODE,
      p_customer_phone: '0661001122',
      p_rating: 5,
      p_comment: 'خدمة ممتازة',
    });

    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    const complaintRec = createMockRes();
    await handleCustomerSubmitComplaint(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        socket: { remoteAddress: '198.51.100.11' },
        body: {
          bookingId: VALID_BOOKING_ID,
          bookingCode: VALID_BOOKING_CODE,
          customerPhone: '0661001122',
          complaintType: 'off_platform_solicitation',
          description: 'طلبت الوكالة الدفع خارج المنصة عند التسليم.',
        },
      } as ApiRequest,
      complaintRec.res,
    );
    expect(complaintRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenLastCalledWith('submit_booking_complaint', {
      p_booking_id: VALID_BOOKING_ID,
      p_booking_code: VALID_BOOKING_CODE,
      p_customer_phone: '0661001122',
      p_complaint_type: 'off_platform_solicitation',
      p_description: 'طلبت الوكالة الدفع خارج المنصة عند التسليم.',
    });
  });

  it('5. Removes uncommitted receipt files on draft cancellation or file replacement and skips committed receipts', async () => {
    const stalePath = `receipts/${VALID_BOOKING_CODE}/44444444-4444-4444-8444-444444444444.jpg`;
    mockBookingsLookup({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      expires_at: new Date(Date.now() + 60_000).toISOString(),
      receipt_url: null,
      customer_access_token_hash: sha256Hex(VALID_TOKEN),
    });
    mockCreateSignedUploadUrl.mockResolvedValueOnce({
      data: { token: 'signed-tok', signedUrl: 'https://test.supabase.co/signed' },
      error: null,
    });

    const strictHeaders = {
      origin: 'https://karya.ma',
      host: 'karya.ma',
      'x-requested-with': 'XMLHttpRequest',
      authorization: `Bearer ${VALID_TOKEN}`,
    };

    const uploadRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: strictHeaders,
        socket: { remoteAddress: '198.51.100.12' },
        body: {
          bookingId: VALID_BOOKING_ID,
          bookingCode: VALID_BOOKING_CODE,
          contentType: 'image/jpeg',
          fileSize: 1024,
          previousPath: stalePath,
        },
      } as ApiRequest,
      uploadRec.res,
    );
    expect(uploadRec.statusCode).toBe(200);
    expect(mockStorageRemove).toHaveBeenCalledWith([stalePath]);

    // Cancelling draft without receipt_url removes listed uncommitted files
    mockStorageRemove.mockClear();
    mockStorageList.mockResolvedValueOnce({
      data: [{ name: '44444444-4444-4444-8444-444444444444.jpg' }],
    });
    mockRpc.mockResolvedValueOnce({ data: true, error: null });
    const cancelUncommitted = createMockRes();
    await handleCancelDraft(
      {
        method: 'POST',
        headers: strictHeaders,
        socket: { remoteAddress: '198.51.100.13' },
        body: { bookingId: VALID_BOOKING_ID, bookingCode: VALID_BOOKING_CODE },
      } as ApiRequest,
      cancelUncommitted.res,
    );
    expect(cancelUncommitted.statusCode).toBe(200);
    expect(mockStorageRemove).toHaveBeenCalledWith([stalePath]);

    // Cancelling record that already has a committed receipt_url does NOT delete storage
    mockStorageRemove.mockClear();
    mockBookingsLookup({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'cancelled',
      receipt_url: stalePath,
      customer_access_token_hash: sha256Hex(VALID_TOKEN),
    });
    const cancelCommitted = createMockRes();
    await handleCancelDraft(
      {
        method: 'POST',
        headers: strictHeaders,
        socket: { remoteAddress: '198.51.100.14' },
        body: { bookingId: VALID_BOOKING_ID, bookingCode: VALID_BOOKING_CODE },
      } as ApiRequest,
      cancelCommitted.res,
    );
    expect(cancelCommitted.statusCode).toBe(200);
    expect(mockStorageRemove).not.toHaveBeenCalled();
  });

  it('6. VOUCHER_SIGNING_SECRET isolates QR voucher tokens from ADMIN_SESSION_SECRET', () => {
    process.env.ADMIN_SESSION_SECRET = 'admin-session-secret-01234567890123456789';
    delete process.env.VOUCHER_SIGNING_SECRET;
    const legacyFallbackToken = createBookingVoucherQrToken(
      VALID_BOOKING_ID,
      VALID_BOOKING_CODE,
      VALID_AGENCY_ID,
    );

    process.env.VOUCHER_SIGNING_SECRET = 'dedicated-voucher-secret-98765432109876543210';
    expect(verifyBookingVoucherQrToken(legacyFallbackToken, VALID_AGENCY_ID)).toEqual({
      valid: false,
    });

    const isolatedToken = createBookingVoucherQrToken(
      VALID_BOOKING_ID,
      VALID_BOOKING_CODE,
      VALID_AGENCY_ID,
    );
    expect(verifyBookingVoucherQrToken(isolatedToken, VALID_AGENCY_ID)).toEqual({
      valid: true,
      bookingId: VALID_BOOKING_ID,
      bookingCode: VALID_BOOKING_CODE,
    });
  });

  it('7. handleAgencyAuth normalizes agency profile and logo_url display URL consistently with session', async () => {
    const logoStoragePath = `logos/${VALID_AGENCY_ID}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.png`;
    mockRpc.mockResolvedValueOnce({
      data: {
        id: VALID_AGENCY_ID,
        name: 'وكالة النخيل',
        city: 'Casablanca',
        phone: '0661223344',
        logo_url: logoStoragePath,
        verification_status: 'verified',
        session_token: 'session-tok-123',
      },
      error: null,
    });

    const authRec = createMockRes();
    await handleAgencyAuth(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        socket: { remoteAddress: '198.51.100.15' },
        body: { mode: 'login', phone: '0661223344', pin: '1234' },
      } as ApiRequest,
      authRec.res,
    );

    expect(authRec.statusCode).toBe(200);
    expect(authRec.body?.ok).toBe(true);
    expect(authRec.body?.agency?.id).toBe(VALID_AGENCY_ID);
    expect(authRec.body?.agency?.logo_url).toBe(
      `https://demo-karya.supabase.co/storage/v1/object/public/agency-logos/${logoStoragePath}`,
    );
  });

  it('8. handleAdminDashboard applies bounded pagination to bookings and payouts', async () => {
    const orderCreatedMock = vi.fn().mockResolvedValue({ data: [], error: null });
    const orderSortMock = vi.fn(() => ({ order: orderCreatedMock }));
    mockFrom.mockReturnValue({
      select: vi.fn(() => ({ order: orderSortMock })),
    });

    const bookings = Array.from({ length: 5 }, (_, idx) => ({ id: `b-${idx}` }));
    const payouts = Array.from({ length: 4 }, (_, idx) => ({ id: `p-${idx}` }));
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'admin_get_dashboard_data') {
        return { data: { bookings, payouts, agencies: [] }, error: null };
      }
      return { data: { pending_payouts: 1 }, error: null };
    });

    const adminCookie = `${ADMIN_COOKIE_NAME}=${encodeURIComponent(
      createSignedToken('admin', ADMIN_SESSION_TTL_MS),
    )}`;
    const rec = createMockRes();
    await handleAdminDashboard(
      {
        method: 'GET',
        query: {
          bookingsLimit: '2',
          bookingsOffset: '1',
          payoutsLimit: '2',
          payoutsOffset: '2',
        },
        headers: { cookie: adminCookie },
      } as ApiRequest,
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.bookings).toEqual([{ id: 'b-1' }, { id: 'b-2' }]);
    expect(rec.body?.payouts).toEqual([{ id: 'p-2' }, { id: 'p-3' }]);
    expect(rec.body?.pagination).toEqual({
      bookingsTotal: 5,
      bookingsOffset: 1,
      bookingsLimit: 2,
      bookingsHasMore: true,
      payoutsTotal: 4,
      payoutsOffset: 2,
      payoutsLimit: 2,
      payoutsHasMore: false,
    });
  });
});
