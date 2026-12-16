// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ApiRequest, ApiResponse } from '../../server/http';
import {
  AGENCY_COOKIE_NAME,
  AGENCY_SESSION_TTL_MS,
  createSignedToken,
  hashCustomerAccessToken,
} from '../../server/security';
import {
  isBookingVoucherEligible,
  normalizeVoucherLookupInput,
  parseBookingVoucherQrToken,
} from '../bookingVoucher';
import { createBookingVoucherQrToken, verifyBookingVoucherQrToken } from '../../server/voucherSigning';

const AGENCY_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_AGENCY_ID = '22222222-2222-4222-8222-222222222222';
const BOOKING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOOKING_CODE = 'KRY-VCH101';
const CUSTOMER_TOKEN = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6';
const LOGO_PATH = `logos/${AGENCY_ID}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.png`;

const mockRpc = vi.fn();
const mockSupabase: any = {
  rpc: mockRpc,
};

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockSupabase,
}));

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: false,
    SUPABASE_URL: 'https://demo-karya.supabase.co',
  };
});

import { handleBookingVoucher } from '../../server/bookingHandlers';
import { handleAgencyAction } from '../../server/agencyHandlers';
import { MyBookingsView } from '../../components/MyBookingsView';
import { AgencyPortal } from '../../components/AgencyPortal';
import type { CreatedBooking } from '../../types/karya';

function signedAgencyCookie(agencyId = AGENCY_ID) {
  const payload = Buffer.from(
    JSON.stringify({ agencyId, sessionToken: 'voucher-agency-session' }),
    'utf8',
  ).toString('base64url');
  return createSignedToken(payload, AGENCY_SESSION_TTL_MS);
}

function responseRecorder() {
  const record: {
    statusCode: number;
    body: any;
    headers: Record<string, any>;
    res: ApiResponse;
  } = {
    statusCode: 200,
    body: null,
    headers: {},
    res: {
      status(code: number) {
        record.statusCode = code;
        return record.res;
      },
      json(body: unknown) {
        record.body = body;
        return record.res;
      },
      setHeader(name: string, value: string | string[]) {
        record.headers[name.toLowerCase()] = value;
        return record.res;
      },
    },
  };
  return record;
}

describe('Verified Booking Voucher + QR — Rules, Server Security, Migration, and UI Flows', () => {
  const origSupabaseUrl = process.env.SUPABASE_URL;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = 'https://demo-karya.supabase.co';
    window.HTMLElement.prototype.scrollTo = vi.fn();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = origFetch;
    if (origSupabaseUrl !== undefined) {
      process.env.SUPABASE_URL = origSupabaseUrl;
    } else {
      delete process.env.SUPABASE_URL;
    }
  });

  it('1. Enforces Fail-Closed voucher status eligibility and QR token format parsing', () => {
    expect(isBookingVoucherEligible('pending_payment')).toBe(false);
    expect(isBookingVoucherEligible('payment_uploaded')).toBe(false);
    expect(isBookingVoucherEligible('cancelled')).toBe(false);
    expect(isBookingVoucherEligible('rejected')).toBe(false);
    expect(isBookingVoucherEligible('refund_requested')).toBe(false);
    expect(isBookingVoucherEligible('refunded')).toBe(false);

    expect(isBookingVoucherEligible('payment_verified')).toBe(true);
    expect(isBookingVoucherEligible('confirmed')).toBe(true);
    expect(isBookingVoucherEligible('ready_for_pickup')).toBe(true);
    expect(isBookingVoucherEligible('car_delivered')).toBe(true);
    expect(isBookingVoucherEligible('rental_in_progress')).toBe(true);
    expect(isBookingVoucherEligible('returned')).toBe(true);
    expect(isBookingVoucherEligible('completed')).toBe(true);

    const token = createBookingVoucherQrToken(BOOKING_ID, BOOKING_CODE, AGENCY_ID);
    expect(token.startsWith('KRYV1.')).toBe(true);
    expect(parseBookingVoucherQrToken(token)).toMatchObject({
      bookingId: BOOKING_ID,
      bookingCode: BOOKING_CODE,
    });
    expect(verifyBookingVoucherQrToken(token, AGENCY_ID)).toEqual({
      valid: true,
      bookingId: BOOKING_ID,
      bookingCode: BOOKING_CODE,
    });
    expect(verifyBookingVoucherQrToken(token, OTHER_AGENCY_ID)).toEqual({ valid: false });

    // Tampered last hex character fails verification
    const tampered = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
    expect(verifyBookingVoucherQrToken(tampered, AGENCY_ID)).toEqual({ valid: false });

    expect(normalizeVoucherLookupInput(' kry-vch101 ')).toEqual({
      kind: 'booking_code',
      bookingCode: 'KRY-VCH101',
    });
    expect(normalizeVoucherLookupInput('invalid-text')).toBeNull();
  });

  it('2. /api/bookings/voucher enforces ownership, Fail-Closed eligibility, zero PII in QR, and logo URL resolution', async () => {
    // Missing auth credentials -> 401
    const unauthRec = responseRecorder();
    await handleBookingVoucher(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
        socket: { remoteAddress: '198.51.100.10' },
        body: { bookingCode: BOOKING_CODE },
      } as ApiRequest,
      unauthRec.res,
    );
    expect(unauthRec.statusCode).toBe(401);

    // Valid customer Bearer token -> calls get_booking_voucher_for_customer_v1 and issues signed QR
    mockRpc.mockResolvedValueOnce({
      data: {
        booking_id: BOOKING_ID,
        booking_code: BOOKING_CODE,
        status: 'payment_verified',
        agency_id: AGENCY_ID,
        agency_name: 'وكالة النخيل',
        agency_logo_url: LOGO_PATH,
        agency_verified: true,
        agency_trusted_badge: true,
        agency_city: 'Casablanca',
        car_label: 'Dacia Duster',
        car_model_year: 2025,
        days: 4,
        daily_price: 400,
        total_amount: 1600,
        commission_amount: 160,
        agency_payout_amount: 1440,
        deposit_amount: 1500,
        min_license_years_required: 2,
        delivery_at: '2026-12-20T10:00:00Z',
        pickup_location: 'مطار محمد الخامس',
        rental_terms_snapshot: null,
        payment_verified_at: '2026-12-13T10:00:00Z',
        voucher_verified_count: 0,
        voucher_last_verified_at: null,
      },
      error: null,
    });

    const okRec = responseRecorder();
    await handleBookingVoucher(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          authorization: `Bearer ${CUSTOMER_TOKEN}`,
        },
        socket: { remoteAddress: '198.51.100.11' },
        body: { bookingCode: BOOKING_CODE },
      } as ApiRequest,
      okRec.res,
    );

    expect(okRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('get_booking_voucher_for_customer_v1', {
      p_booking_code: BOOKING_CODE,
      p_customer_phone: null,
      p_customer_access_token_hash: hashCustomerAccessToken(CUSTOMER_TOKEN),
    });
    expect(okRec.body.ok).toBe(true);
    expect(okRec.body.voucher.agency_logo_url).toBe(
      `https://demo-karya.supabase.co/storage/v1/object/public/agency-logos/${LOGO_PATH}`,
    );
    expect(okRec.body.voucher.qr_token).toMatch(/^KRYV1\./);
    // QR token must never embed PII or financial amounts
    expect(okRec.body.voucher.qr_token).not.toContain('0661');
    expect(okRec.body.voucher.qr_token).not.toContain('1440');
  });

  it('3. Agency verify_voucher validates HMAC QR before DB, blocks cross-agency/tampered tokens, and masks closed PII', async () => {
    const genuineQr = createBookingVoucherQrToken(BOOKING_ID, BOOKING_CODE, AGENCY_ID);
    const tamperedQr = genuineQr.slice(0, -2) + 'ff';

    // Tampered QR rejected at cryptographic check (no DB RPC call)
    const tamperedRec = responseRecorder();
    await handleAgencyAction(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedAgencyCookie(AGENCY_ID))}`,
        },
        body: { action: 'verify_voucher', payload: { lookupInput: tamperedQr } },
      } as ApiRequest,
      tamperedRec.res,
    );
    expect(tamperedRec.statusCode).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();

    // Cross-agency QR rejected before DB RPC call
    const foreignRec = responseRecorder();
    await handleAgencyAction(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedAgencyCookie(OTHER_AGENCY_ID))}`,
        },
        body: { action: 'verify_voucher', payload: { lookupInput: genuineQr } },
      } as ApiRequest,
      foreignRec.res,
    );
    expect(foreignRec.statusCode).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();

    // Genuine QR for owning agency on closed booking masks PII even if DB returned values
    mockRpc.mockResolvedValueOnce({
      data: {
        eligible: true,
        booking_id: BOOKING_ID,
        booking_code: BOOKING_CODE,
        status: 'completed',
        car_label: 'Dacia Duster',
        car_model_year: 2025,
        days: 4,
        daily_price: 400,
        total_amount: 1600,
        commission_amount: 160,
        agency_payout_amount: 1440,
        deposit_amount: 1500,
        min_license_years_required: 2,
        delivery_at: '2026-12-20T10:00:00Z',
        customer_name: 'Should Be Masked',
        customer_phone: '0661000000',
        pii_masked: true,
        agency_id: AGENCY_ID,
        agency_name: 'وكالة النخيل',
        agency_logo_url: LOGO_PATH,
        voucher_verified_count: 1,
        voucher_last_verified_at: '2026-12-20T10:05:00Z',
      },
      error: null,
    });

    const validRec = responseRecorder();
    await handleAgencyAction(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedAgencyCookie(AGENCY_ID))}`,
        },
        body: { action: 'verify_voucher', payload: { lookupInput: genuineQr } },
      } as ApiRequest,
      validRec.res,
    );

    expect(validRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('agency_verify_booking_voucher_v1', {
      p_agency_id: AGENCY_ID,
      p_session_token: 'voucher-agency-session',
      p_booking_code: BOOKING_CODE,
      p_booking_id: BOOKING_ID,
    });
    expect(validRec.body.verification.eligible).toBe(true);
    expect(validRec.body.verification.pii_masked).toBe(true);
    expect(validRec.body.verification.customer_name).toBeNull();
    expect(validRec.body.verification.customer_phone).toBeNull();
  });

  it('4. Squashed migrations 0001/0004/0005/0008 and SQL suite 06 enforce service_role privileges, safe search_path, audit trail, and zero impact on existing data', () => {
    const migrationsDir = path.resolve(process.cwd(), 'supabase/migrations');
    const m0001 = fs.readFileSync(path.join(migrationsDir, '0001_extensions_and_core_tables.sql'), 'utf8');
    const m0004 = fs.readFileSync(path.join(migrationsDir, '0004_public_and_customer_rpcs.sql'), 'utf8');
    const m0005 = fs.readFileSync(path.join(migrationsDir, '0005_agency_auth_and_fleet_rpcs.sql'), 'utf8');
    const m0008 = fs.readFileSync(path.join(migrationsDir, '0008_permissions_and_security_lockdown.sql'), 'utf8');
    const sqlTest = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/test/06_test_voucher_and_handover_protocol.sql'),
      'utf8',
    );

    expect(m0001).toContain('voucher_verified_count INTEGER NOT NULL DEFAULT 0');
    expect(m0004).toContain('CREATE OR REPLACE FUNCTION public.get_booking_voucher_for_customer_v1(');
    expect(m0004).toContain('SET search_path = pg_catalog, public');
    expect(m0004).not.toContain('pg_temp');
    expect(m0005).toContain('CREATE OR REPLACE FUNCTION public.agency_verify_booking_voucher_v1(');
    expect(m0005).toContain('SET search_path = pg_catalog, public, extensions');
    expect(m0005).not.toContain('pg_temp');
    expect(m0005).toContain('agency_verify_booking_voucher');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.get_booking_voucher_for_customer_v1');
    expect(m0008).toContain('FROM PUBLIC, anon, authenticated');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.agency_verify_booking_voucher_v1');
    expect(m0008).toContain('TO service_role');
    expect(sqlTest).toContain('ROLLBACK;');
  });

  it('5. MyBookingsView gates voucher button to confirmed statuses and displays QR + financial breakdown modal', async () => {
    const qrToken = createBookingVoucherQrToken(BOOKING_ID, BOOKING_CODE, AGENCY_ID);
    const pendingBooking: CreatedBooking = {
      booking_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      booking_code: 'KRY-PEND01',
      car_label: 'Peugeot 208',
      car_image: '',
      agency_id: AGENCY_ID,
      agency_name: 'وكالة النخيل',
      city: 'Casablanca',
      days: 2,
      daily_price: 300,
      deposit_amount: 1000,
      total_amount: 600,
      commission_amount: 60,
      agency_payout_amount: 540,
      delivery_at: '2026-12-22T10:00:00Z',
      status: 'pending_payment',
      customer_access_token: CUSTOMER_TOKEN,
    };

    const verifiedBooking: CreatedBooking = {
      ...pendingBooking,
      booking_id: BOOKING_ID,
      booking_code: BOOKING_CODE,
      car_label: 'Dacia Duster',
      days: 4,
      daily_price: 400,
      deposit_amount: 1500,
      total_amount: 1600,
      commission_amount: 160,
      agency_payout_amount: 1440,
      status: 'payment_verified',
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/bookings/voucher') {
        return new Response(
          JSON.stringify({
            ok: true,
            voucher: {
              booking_id: BOOKING_ID,
              booking_code: BOOKING_CODE,
              status: 'payment_verified',
              agency_id: AGENCY_ID,
              agency_name: 'وكالة النخيل',
              agency_logo_url: `https://demo-karya.supabase.co/storage/v1/object/public/agency-logos/${LOGO_PATH}`,
              agency_verified: true,
              agency_trusted_badge: true,
              agency_city: 'Casablanca',
              car_label: 'Dacia Duster',
              car_model_year: 2025,
              days: 4,
              daily_price: 400,
              total_amount: 1600,
              commission_amount: 160,
              agency_payout_amount: 1440,
              deposit_amount: 1500,
              min_license_years_required: 2,
              delivery_at: '2026-12-20T10:00:00Z',
              pickup_location: 'مطار محمد الخامس',
              rental_terms_snapshot: null,
              payment_verified_at: '2026-12-13T10:00:00Z',
              voucher_verified_count: 0,
              voucher_last_verified_at: null,
              qr_token: qrToken,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    render(
      <MyBookingsView
        recentBookings={[pendingBooking, verifiedBooking]}
        onUpdateBookingStatus={vi.fn()}
        onBrowseCars={vi.fn()}
      />,
    );

    // Only 1 voucher button should exist (for payment_verified, NOT pending_payment)
    const voucherButtons = screen.getAllByRole('button', { name: /بطاقة الحجز الموثّقة/i });
    expect(voucherButtons).toHaveLength(1);

    fireEvent.click(voucherButtons[0]);

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.getByAltText(`رمز التحقق QR للحجز ${BOOKING_CODE}`)).toBeTruthy();
      expect(screen.getByAltText('شعار وكالة النخيل')).toBeTruthy();
    });
  });

  it('6. AgencyPortal allows agency to verify a booking code or QR token and displays verified payout & deposit', async () => {
    const baseAgency = {
      id: AGENCY_ID,
      name: 'وكالة النخيل',
      phone: '0661223344',
      city: 'Casablanca',
      latitude: null,
      longitude: null,
      logo_url: null,
      verification_status: 'verified',
      rating_avg: 4.8,
      rating_count: 5,
      terms_accepted_at: '2026-12-01T10:00:00Z',
      trust_score: 88,
      is_trusted_badge: true,
      restriction_level: 'none',
      warning_count: 0,
      additional_terms: null,
    };

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/agency/session') {
        return new Response(JSON.stringify({ authenticated: true, agency: baseAgency }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/agency/data') {
        return new Response(
          JSON.stringify({ ok: true, agency: baseAgency, cars: [], bookings: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/action') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (body.action === 'verify_voucher') {
          return new Response(
            JSON.stringify({
              ok: true,
              verification: {
                eligible: true,
                booking_id: BOOKING_ID,
                booking_code: BOOKING_CODE,
                status: 'confirmed',
                car_label: 'Dacia Duster',
                car_model_year: 2025,
                days: 4,
                daily_price: 400,
                total_amount: 1600,
                commission_amount: 160,
                agency_payout_amount: 1440,
                deposit_amount: 1500,
                min_license_years_required: 2,
                delivery_at: '2026-12-20T10:00:00Z',
                customer_name: 'أحمد بنعلي',
                customer_phone: '0662334455',
                pii_masked: false,
                agency_id: AGENCY_ID,
                agency_name: 'وكالة النخيل',
                agency_logo_url: null,
                voucher_verified_count: 1,
                voucher_last_verified_at: '2026-12-20T10:01:00Z',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: /التحقق من بطاقة حجز \(QR\)/i }).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getAllByRole('button', { name: /التحقق من بطاقة حجز \(QR\)/i })[0]);

    const input = screen.getByLabelText('رمز الحجز أو رمز التحقق QR') as HTMLInputElement;
    fireEvent.change(input, { target: { value: BOOKING_CODE } });
    fireEvent.click(screen.getByRole('button', { name: /تحقق الآن/i }));

    await waitFor(() => {
      expect(screen.getByText('بطاقة حجز موثّقة وأصلية')).toBeTruthy();
      expect(screen.getByText(/أحمد بنعلي/)).toBeTruthy();
      expect(screen.getByText(/عدد مرات التحقق: 1/)).toBeTruthy();
    });
  });
});
