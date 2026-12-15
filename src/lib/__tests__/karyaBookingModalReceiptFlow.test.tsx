// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CarOffer, PlatformBank } from '../../types/karya';

const { mockRpc, mockFrom, mockUploadToSignedUrl } = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockUploadToSignedUrl: vi.fn(),
}));

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: true,
    supabase: {
      rpc: mockRpc,
      from: mockFrom,
      storage: {
        from: vi.fn(() => ({
          uploadToSignedUrl: mockUploadToSignedUrl,
        })),
      },
    },
  };
});

import { BookingModal } from '../../components/BookingModal';

const BOOKING_ID = '11111111-1111-4111-8111-111111111111';
const BOOKING_CODE = 'KRY-UI9901';
const BANK_ID = '33333333-3333-4333-8333-333333333333';
const ACCESS_TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef';

const TEST_CAR: CarOffer = {
  id: 'car-ui-1',
  agency_id: 'ag-ui-1',
  agency_name: 'وكالة الأمان',
  agency_rating: 4.9,
  agency_rating_count: 10,
  brand: 'Dacia',
  model: 'Logan',
  model_year: 2025,
  fuel_type: 'diesel',
  transmission: 'manual',
  seats: 5,
  primary_image_url: '/car.jpg',
  gallery_images: ['/car.jpg'],
  daily_price: 250,
  deposit_amount: 0,
  city: 'Casablanca',
  status: 'available',
  distance_km: 2,
};

const TEST_BANKS: PlatformBank[] = [
  {
    id: BANK_ID,
    code: 'CIH',
    short_name: 'CIH',
    display_name_ar: 'بنك CIH',
    account_holder_name: 'Karya SARL',
    rib: '230780000123456789',
    channel_type: 'bank',
    sort_order: 1,
    is_active: true,
  },
];

function setupSupabaseMocks() {
  const orderMock = vi.fn().mockResolvedValue({ data: TEST_BANKS, error: null });
  const eqMock = vi.fn(() => ({ order: orderMock }));
  const selectMock = vi.fn(() => ({ eq: eqMock }));
  mockFrom.mockImplementation((table: string) => {
    if (table === 'platform_banks') {
      return { select: selectMock };
    }
    return {
      select: () => ({
        eq: () => ({
          single: vi.fn().mockResolvedValue({ data: { status: 'payment_uploaded' }, error: null }),
        }),
      }),
    };
  });

  mockRpc.mockImplementation(async (fnName: string) => {
    if (fnName === 'get_platform_settings') {
      return { data: null, error: null };
    }
    throw new Error(`Unexpected direct browser RPC: ${fnName}`);
  });

  mockUploadToSignedUrl.mockResolvedValue({ data: { path: `receipts/${BOOKING_CODE}/uuid.jpg` }, error: null });
}

async function advanceBookingModalToReviewStep() {
  render(
    <BookingModal
      car={TEST_CAR}
      onClose={vi.fn()}
      onBookingCompleted={vi.fn()}
    />,
  );

  // Wait for banks to load
  await waitFor(() => {
    expect(mockFrom).toHaveBeenCalledWith('platform_banks');
  });

  fireEvent.change(screen.getByLabelText(/الاسم الكامل/i), { target: { value: 'سعيد العلمي' } });
  fireEvent.change(screen.getByLabelText(/رقم البطاقة الوطنية/i), { target: { value: 'AB123456' } });
  fireEvent.change(screen.getByLabelText(/رقم الهاتف/i), { target: { value: '0661001122' } });
  fireEvent.change(screen.getByLabelText(/رقم رخصة السياقة/i), { target: { value: '14/99881' } });
  fireEvent.change(screen.getByLabelText(/تاريخ إصدار الرخصة/i), { target: { value: '2020-01-15' } });
  fireEvent.change(screen.getByLabelText(/عنوان الاستلام/i), { target: { value: 'الدار البيضاء' } });

  const pledgeCheckbox = screen.getByRole('checkbox');
  fireEvent.click(pledgeCheckbox);

  fireEvent.click(screen.getByRole('button', { name: /متابعة للدفع/i }));

  await waitFor(() => {
    expect(screen.getByLabelText(/مرجع التحويل/i)).toBeTruthy();
  });

  fireEvent.change(screen.getByLabelText(/مرجع التحويل/i), { target: { value: 'VIR-2026-1001' } });
  fireEvent.change(screen.getByLabelText(/اسم صاحب الحساب أو المرسل/i), {
    target: { value: 'سعيد العلمي' },
  });

  const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
  const receiptFile = new File(['receipt-bytes'], 'receipt.jpg', { type: 'image/jpeg' });
  fireEvent.change(fileInput, { target: { files: [receiptFile] } });

  fireEvent.click(screen.getByRole('button', { name: /تأكيد الدفع وإرفاق الوصل/i }));

  await waitFor(() => {
    expect(screen.getByRole('button', { name: /إرسال طلب الحجز/i })).toBeTruthy();
  });
}

describe('BookingModal Batch B UI Flow — Bearer Token & Server Receipt Submit', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    window.HTMLElement.prototype.scrollTo = vi.fn();
    setupSupabaseMocks();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  it('sends Authorization: Bearer token to receipt-upload and receipt-submit and never calls submit_payment_receipt RPC from browser', async () => {
    const fetchCalls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const serverPath = `receipts/${BOOKING_CODE}/11111111-2222-4333-8444-555555555555.jpg`;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      fetchCalls.push({ url, headers, body });

      if (url === '/api/bookings/create') {
        return new Response(
          JSON.stringify({
            ok: true,
            booking: {
              booking_id: BOOKING_ID,
              booking_code: BOOKING_CODE,
              total_amount: 750,
              commission_amount: 75,
              agency_payout_amount: 675,
              deposit_amount: 0,
              min_license_years_required: 2,
              bank_code: 'CIH',
              bank_holder_name: 'Karya SARL',
              bank_rib: '230780000123456789',
              customer_access_token: ACCESS_TOKEN,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/bookings/receipt-upload') {
        return new Response(
          JSON.stringify({
            ok: true,
            path: serverPath,
            token: 'upload-signed-token',
            signedUrl: 'https://test.supabase.co/signed',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/bookings/receipt-submit') {
        return new Response(
          JSON.stringify({
            ok: true,
            bookingId: BOOKING_ID,
            bookingCode: BOOKING_CODE,
            status: 'payment_uploaded',
            receiptUrl: serverPath,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    await advanceBookingModalToReviewStep();

    fireEvent.click(screen.getByRole('button', { name: /إرسال طلب الحجز/i }));

    await waitFor(() => {
      expect(screen.getAllByText(/تم استلام طلب الحجز بنجاح/i).length).toBeGreaterThan(0);
    });

    // Browser MUST NOT call create_booking or submit_payment_receipt RPC directly
    const rpcNames = mockRpc.mock.calls.map((c) => c[0]);
    expect(rpcNames).not.toContain('create_booking');
    expect(rpcNames).not.toContain('submit_payment_receipt');

    expect(fetchCalls).toHaveLength(3);
    expect(fetchCalls[0].url).toBe('/api/bookings/create');
    expect(fetchCalls[0].headers['X-Requested-With']).toBe('XMLHttpRequest');

    expect(fetchCalls[1].url).toBe('/api/bookings/receipt-upload');
    expect(fetchCalls[1].headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(fetchCalls[1].headers['X-Requested-With']).toBe('XMLHttpRequest');
    expect(fetchCalls[1].body.customer_access_token).toBeUndefined();

    expect(fetchCalls[2].url).toBe('/api/bookings/receipt-submit');
    expect(fetchCalls[2].headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(fetchCalls[2].headers['X-Requested-With']).toBe('XMLHttpRequest');
    expect(fetchCalls[2].body.customer_access_token).toBeUndefined();
    expect(fetchCalls[2].body.receiptUrl).toBe(serverPath);
  });

  it('cancels pending draft via /api/bookings/cancel-draft with Bearer token and never queries bookings table directly', async () => {
    const fetchCalls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const onClose = vi.fn();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      fetchCalls.push({ url, headers, body });

      if (url === '/api/bookings/create') {
        return new Response(
          JSON.stringify({
            ok: true,
            booking: {
              booking_id: BOOKING_ID,
              booking_code: BOOKING_CODE,
              total_amount: 750,
              commission_amount: 75,
              agency_payout_amount: 675,
              deposit_amount: 0,
              min_license_years_required: 2,
              bank_code: 'CIH',
              bank_holder_name: 'Karya SARL',
              bank_rib: '230780000123456789',
              customer_access_token: ACCESS_TOKEN,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/bookings/cancel-draft') {
        return new Response(
          JSON.stringify({ ok: true, cancelled: true, bookingId: BOOKING_ID, bookingCode: BOOKING_CODE }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    render(
      <BookingModal
        car={TEST_CAR}
        onClose={onClose}
        onBookingCompleted={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockFrom).toHaveBeenCalledWith('platform_banks');
    });

    fireEvent.change(screen.getByLabelText(/الاسم الكامل/i), { target: { value: 'سعيد العلمي' } });
    fireEvent.change(screen.getByLabelText(/رقم البطاقة الوطنية/i), { target: { value: 'AB123456' } });
    fireEvent.change(screen.getByLabelText(/رقم الهاتف/i), { target: { value: '0661001122' } });
    fireEvent.change(screen.getByLabelText(/رقم رخصة السياقة/i), { target: { value: '14/99881' } });
    fireEvent.change(screen.getByLabelText(/تاريخ إصدار الرخصة/i), { target: { value: '2020-01-15' } });
    fireEvent.change(screen.getByLabelText(/عنوان الاستلام/i), { target: { value: 'الدار البيضاء' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /متابعة للدفع/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/مرجع التحويل/i)).toBeTruthy();
    });

    const closeBtn = screen.getByRole('button', { name: /إغلاق نافذة الحجز/i });
    fireEvent.click(closeBtn);

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    expect(mockFrom).not.toHaveBeenCalledWith('bookings');
    expect(mockRpc.mock.calls.map((c) => c[0])).not.toContain('cancel_pending_booking');
    expect(fetchCalls).toHaveLength(2);
    expect(fetchCalls[0].url).toBe('/api/bookings/create');
    expect(fetchCalls[1].url).toBe('/api/bookings/cancel-draft');
    expect(fetchCalls[1].headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(fetchCalls[1].headers['X-Requested-With']).toBe('XMLHttpRequest');
    expect(fetchCalls[1].body).toEqual({
      bookingId: BOOKING_ID,
      bookingCode: BOOKING_CODE,
    });
  });

  it('handles 401, 403, 409, and 503 responses safely without exposing sensitive booking details or auto-retrying', async () => {
    const cases: Array<{ status: number; serverError: string; expectedText: RegExp }> = [
      {
        status: 401,
        serverError: `token=${ACCESS_TOKEN}`,
        expectedText: /انتهت صلاحية جلسة التحقق/,
      },
      {
        status: 403,
        serverError: 'hash mismatch for customer_access_token_hash',
        expectedText: /تعذر التحقق من صلاحية الطلب أو ملكية الحجز/,
      },
      {
        status: 409,
        serverError: 'انتهت مهلة إرفاق وصل الدفع لهذا الحجز.',
        expectedText: /انتهت مهلة إرفاق وصل الدفع/,
      },
      {
        status: 503,
        serverError: 'postgres://secret-host unavailable',
        expectedText: /الخدمة غير متاحة مؤقتاً/,
      },
    ];

    for (const testCase of cases) {
      vi.clearAllMocks();
      setupSupabaseMocks();

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === '/api/bookings/create') {
          return new Response(
            JSON.stringify({
              ok: true,
              booking: {
                booking_id: BOOKING_ID,
                booking_code: BOOKING_CODE,
                total_amount: 750,
                commission_amount: 75,
                agency_payout_amount: 675,
                deposit_amount: 0,
                min_license_years_required: 2,
                bank_code: 'CIH',
                bank_holder_name: 'Karya SARL',
                bank_rib: '230780000123456789',
                customer_access_token: ACCESS_TOKEN,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url === '/api/bookings/receipt-upload') {
          return new Response(
            JSON.stringify({ ok: false, error: testCase.serverError }),
            { status: testCase.status, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response('{}', { status: 500 });
      });
      globalThis.fetch = fetchMock as typeof fetch;

      await advanceBookingModalToReviewStep();
      fireEvent.click(screen.getByRole('button', { name: /إرسال طلب الحجز/i }));

      await waitFor(() => {
        const alertEl = screen.getByRole('alert');
        expect(alertEl.textContent).toMatch(testCase.expectedText);
        expect(alertEl.textContent).not.toContain(ACCESS_TOKEN);
        expect(alertEl.textContent).not.toContain('postgres://');
        expect(alertEl.textContent).not.toContain('customer_access_token_hash');
      });

      const receiptUploadCalls = fetchMock.mock.calls.filter(
        (c) => String(c[0]) === '/api/bookings/receipt-upload',
      );
      expect(receiptUploadCalls).toHaveLength(1); // No automatic retry
      cleanup();
    }
  });
});
