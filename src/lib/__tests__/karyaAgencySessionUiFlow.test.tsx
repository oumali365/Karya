// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  mockFrom,
  mockRpc,
  mockChannel,
  mockRemoveChannel,
} = vi.hoisted(() => {
  const chainChannel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  return {
    mockFrom: vi.fn(),
    mockRpc: vi.fn(),
    mockChannel: vi.fn(() => chainChannel),
    mockRemoveChannel: vi.fn(),
  };
});

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: true,
    supabase: {
      from: mockFrom,
      rpc: mockRpc,
      channel: mockChannel,
      removeChannel: mockRemoveChannel,
    },
  };
});

import { AgencyPortal } from '../../components/AgencyPortal';

const SAMPLE_AGENCY = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'وكالة النخيل',
  phone: '0661223344',
  city: 'Casablanca',
  latitude: null,
  longitude: null,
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

const SAMPLE_CAR = {
  id: '22222222-2222-4222-8222-222222222222',
  agency_id: SAMPLE_AGENCY.id,
  catalog_id: '33333333-3333-4333-8333-333333333333',
  brand: 'Dacia',
  model: 'Logan',
  model_year: 2025,
  color: 'أبيض',
  fuel_type: 'diesel',
  transmission: 'manual',
  seats: 5,
  primary_image_url: '',
  daily_price: 250,
  deposit_amount: 0,
  city: 'Casablanca',
  status: 'available',
};

const UPDATED_CAR = {
  ...SAMPLE_CAR,
  id: '22222222-2222-4222-8222-222222222223',
  model: 'Sandero',
  daily_price: 270,
};

const SAMPLE_BOOKING = {
  id: '44444444-4444-4444-8444-444444444444',
  booking_code: 'KR-9001',
  agency_id: SAMPLE_AGENCY.id,
  agency_car_id: SAMPLE_CAR.id,
  customer_name: 'عميل تجريبي',
  customer_cin: 'AB12345',
  customer_phone: '0661998877',
  days: 3,
  daily_price: 250,
  deposit_amount: 0,
  total_amount: 750,
  commission_amount: 75,
  agency_payout_amount: 675,
  delivery_at: '2026-12-12T10:00:00Z',
  status: 'payment_verified',
  created_at: '2026-12-09T10:00:00Z',
  car_brand: 'Dacia',
  car_model: 'Logan',
};

function setupSupabaseTableMocks() {
  mockRpc.mockResolvedValue({ data: [], error: null });
  mockFrom.mockImplementation((table: string) => {
    if (table === 'car_catalog') {
      return {
        select: () => ({
          order: () => ({
            order: async () => ({ data: [], error: null }),
          }),
        }),
      };
    }
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    };
  });
}

async function performLogin() {
  await waitFor(() => {
    expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
  });

  fireEvent.change(screen.getByPlaceholderText('0612345678'), {
    target: { value: '0661223344' },
  });
  fireEvent.change(screen.getByPlaceholderText('••••'), {
    target: { value: '1234' },
  });
  const loginSubmitBtn = screen
    .getAllByRole('button', { name: 'تسجيل الدخول' })
    .find((btn) => btn.getAttribute('type') === 'submit');
  expect(loginSubmitBtn).toBeTruthy();
  fireEvent.click(loginSubmitBtn!);

  await waitFor(() => {
    expect(screen.getByText(`مرحباً، ${SAMPLE_AGENCY.name}`)).toBeTruthy();
    expect(screen.getAllByText(/KR-9001/).length).toBeGreaterThan(0);
  });
}

describe('Stage 1.3 — AgencyPortal Transient Failure, Retry, and Stale-Response Protection (Mocked Fetch)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    setupSupabaseTableMocks();
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = originalFetch;
  });

  it('9 & 11. keeps loaded agency data + inMemoryAgencyToken during transient refresh failure, shows alert, and recovers on manual refresh', async () => {
    const SESSION_TOKEN = 'agency-b64.9999999999999.nonce.persisttoken';
    let dataCallCount = 0;
    const dataAuthHeaders: Array<string | undefined> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers as Record<string, string>) || {};

      if (url === '/api/agency/session') {
        return new Response(JSON.stringify({ authenticated: false, agency: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/agency/auth') {
        return new Response(
          JSON.stringify({ ok: true, agency: SAMPLE_AGENCY, sessionToken: SESSION_TOKEN }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/data') {
        dataCallCount += 1;
        dataAuthHeaders.push(headers.Authorization);
        if (dataCallCount === 1) {
          return new Response(
            JSON.stringify({
              ok: true,
              agency: SAMPLE_AGENCY,
              cars: [SAMPLE_CAR],
              bookings: [SAMPLE_BOOKING],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (dataCallCount === 2) {
          return new Response(
            JSON.stringify({
              transient: true,
              error: 'تعذر تحميل بيانات الوكالة مؤقتاً بسبب انقطاع الاتصال.',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (dataCallCount === 3) {
          throw new Error('Network disconnected');
        }
        return new Response(
          JSON.stringify({
            ok: true,
            agency: SAMPLE_AGENCY,
            cars: [SAMPLE_CAR, UPDATED_CAR],
            bookings: [SAMPLE_BOOKING],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/logout') {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await performLogin();

    expect(screen.getAllByText(/Dacia Logan/i).length).toBeGreaterThan(0);

    // 1st manual refresh fails with HTTP 503
    fireEvent.click(screen.getByRole('button', { name: 'تحديث البيانات' }));

    await waitFor(() => {
      const alert = screen.getByRole('alert');
      expect(alert.textContent).toContain('تعذر تحديث البيانات مؤقتاً');
    });

    // Agency stays logged in and existing cars/bookings remain rendered
    expect(screen.queryByText('دخول وكالات كراء السيارات')).toBeNull();
    expect(screen.getByText(`مرحباً، ${SAMPLE_AGENCY.name}`)).toBeTruthy();
    expect(screen.getAllByText(/Dacia Logan/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/KR-9001/).length).toBeGreaterThan(0);

    // 2nd manual refresh via alert retry button fails with network rejection
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));

    await waitFor(() => {
      expect(dataCallCount).toBe(3);
      expect(screen.getByRole('alert').textContent).toContain('تعذر الاتصال بالخادم');
    });

    // Token was NEVER cleared across either transient failure
    expect(dataAuthHeaders[1]).toBe(`Bearer ${SESSION_TOKEN}`);
    expect(dataAuthHeaders[2]).toBe(`Bearer ${SESSION_TOKEN}`);

    // 3rd manual refresh succeeds -> alert disappears and updated data renders
    fireEvent.click(screen.getByRole('button', { name: 'تحديث البيانات' }));

    await waitFor(() => {
      expect(dataCallCount).toBe(4);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getAllByText(/Sandero/i).length).toBeGreaterThan(0);
    });
    expect(dataAuthHeaders[3]).toBe(`Bearer ${SESSION_TOKEN}`);
  });

  it('10 & 11. initial load transient failure shows retry UI instead of login screen, and recovers cleanly once connection returns', async () => {
    let sessionAttempts = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/agency/session') {
        sessionAttempts += 1;
        if (sessionAttempts === 1) {
          return new Response(
            JSON.stringify({
              ok: false,
              transient: true,
              error: 'تعذر الاتصال بخدمة التحقق من الجلسة مؤقتاً.',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ authenticated: true, agency: SAMPLE_AGENCY }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/agency/data') {
        return new Response(
          JSON.stringify({
            ok: true,
            agency: SAMPLE_AGENCY,
            cars: [SAMPLE_CAR],
            bookings: [SAMPLE_BOOKING],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('تعذر الاتصال بالخادم مؤقتاً')).toBeTruthy();
    });

    // Must NOT show login screen on transient initial failure
    expect(screen.queryByText('دخول وكالات كراء السيارات')).toBeNull();

    // Retry manually -> connection recovers and dashboard loads
    fireEvent.click(screen.getByRole('button', { name: 'إعادة المحاولة' }));

    await waitFor(() => {
      expect(sessionAttempts).toBe(2);
      expect(screen.getByText(`مرحباً، ${SAMPLE_AGENCY.name}`)).toBeTruthy();
      expect(screen.getAllByText(/Dacia Logan/i).length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('تعذر الاتصال بالخادم مؤقتاً')).toBeNull();
  });

  it('401 / 403 clearing: 401 on refresh returns to login cleanly, and 403 suspended denies access with clear notice', async () => {
    const SESSION_TOKEN = 'agency-b64.9999999999999.nonce.authexpire';
    let dataCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers as Record<string, string>) || {};

      if (url === '/api/agency/session') {
        return new Response(JSON.stringify({ authenticated: false, agency: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/agency/auth') {
        expect(headers.Authorization).toBeUndefined();
        return new Response(
          JSON.stringify({ ok: true, agency: SAMPLE_AGENCY, sessionToken: SESSION_TOKEN }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/data') {
        dataCalls += 1;
        if (dataCalls === 1 || dataCalls === 3) {
          return new Response(
            JSON.stringify({
              ok: true,
              agency: SAMPLE_AGENCY,
              cars: [SAMPLE_CAR],
              bookings: [SAMPLE_BOOKING],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (dataCalls === 2) {
          return new Response(JSON.stringify({ error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            suspended: true,
            error: 'حساب الوكالة موقوف حالياً ولا يمكن استخدام هذه الجلسة.',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await performLogin();

    // 401 -> clears local session and shows login form
    fireEvent.click(screen.getByRole('button', { name: 'تحديث البيانات' }));
    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    });

    // Re-login, then hit 403 suspended -> denies access, clears token, surfaces notice
    await performLogin();
    fireEvent.click(screen.getByRole('button', { name: 'تحديث البيانات' }));
    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain('موقوف');
    });
  });

  it('12. stale /api/agency/data response resolving after logout does NOT restore old session or data', async () => {
    const SESSION_TOKEN = 'agency-b64.9999999999999.nonce.stalerace';
    let dataCallCount = 0;
    let resolveStaleData!: (res: Response) => void;

    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/agency/session') {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: false, agency: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url === '/api/agency/auth') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, agency: SAMPLE_AGENCY, sessionToken: SESSION_TOKEN }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url === '/api/agency/data') {
        dataCallCount += 1;
        if (dataCallCount === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ok: true,
                agency: SAMPLE_AGENCY,
                cars: [SAMPLE_CAR],
                bookings: [SAMPLE_BOOKING],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return new Promise<Response>((resolve) => {
          resolveStaleData = resolve;
        });
      }
      if (url === '/api/agency/logout') {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await performLogin();

    // Start slow refresh
    fireEvent.click(screen.getByRole('button', { name: 'تحديث البيانات' }));
    await waitFor(() => {
      expect(dataCallCount).toBe(2);
    });

    // Logout while slow refresh is still in-flight
    fireEvent.click(screen.getByRole('button', { name: 'فتح قائمة الوكالة' }));
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));

    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    });

    // Resolve stale /api/agency/data response AFTER logout completed
    resolveStaleData(
      new Response(
        JSON.stringify({
          ok: true,
          agency: SAMPLE_AGENCY,
          cars: [SAMPLE_CAR, UPDATED_CAR],
          bookings: [SAMPLE_BOOKING],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // Flush microtasks and confirm old session/data is NOT resurrected
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    expect(screen.queryByText(`مرحباً، ${SAMPLE_AGENCY.name}`)).toBeNull();
    expect(screen.queryByText(/Sandero/i)).toBeNull();
  });

  it('12b. stale 401 or old-agency response from before auth state change cannot overwrite a newly logged-in session', async () => {
    const TOKEN_A = 'agency-b64.9999999999999.nonce.tokenA';
    const TOKEN_B = 'agency-b64.9999999999999.nonce.tokenB';
    const OTHER_AGENCY = { ...SAMPLE_AGENCY, id: '99999999-9999-4999-8999-999999999999', name: 'وكالة الياسمين' };
    let authCount = 0;
    let dataCount = 0;
    let resolveStaleTokenARefresh!: (res: Response) => void;

    globalThis.fetch = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/agency/session') {
        return Promise.resolve(
          new Response(JSON.stringify({ authenticated: false, agency: null }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url === '/api/agency/auth') {
        authCount += 1;
        if (authCount === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({ ok: true, agency: SAMPLE_AGENCY, sessionToken: TOKEN_A }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, agency: OTHER_AGENCY, sessionToken: TOKEN_B }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url === '/api/agency/data') {
        dataCount += 1;
        if (dataCount === 1) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                ok: true,
                agency: SAMPLE_AGENCY,
                cars: [SAMPLE_CAR],
                bookings: [SAMPLE_BOOKING],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (dataCount === 2) {
          return new Promise<Response>((resolve) => {
            resolveStaleTokenARefresh = resolve;
          });
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              ok: true,
              agency: OTHER_AGENCY,
              cars: [UPDATED_CAR],
              bookings: [SAMPLE_BOOKING],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url === '/api/agency/logout') {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await performLogin();

    // Trigger refresh on Session A
    fireEvent.click(screen.getByRole('button', { name: 'تحديث البيانات' }));
    await waitFor(() => {
      expect(dataCount).toBe(2);
    });

    // Logout from Session A and log in as Session B
    fireEvent.click(screen.getByRole('button', { name: 'فتح قائمة الوكالة' }));
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));
    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    });

    fireEvent.change(screen.getByPlaceholderText('0612345678'), {
      target: { value: '0661223344' },
    });
    fireEvent.change(screen.getByPlaceholderText('••••'), {
      target: { value: '1234' },
    });
    const loginBtn = screen
      .getAllByRole('button', { name: 'تسجيل الدخول' })
      .find((btn) => btn.getAttribute('type') === 'submit');
    fireEvent.click(loginBtn!);

    await waitFor(() => {
      expect(screen.getByText(`مرحباً، ${OTHER_AGENCY.name}`)).toBeTruthy();
      expect(screen.getAllByText(/Sandero/i).length).toBeGreaterThan(0);
    });

    // Now resolve stale Session A request with 401 -> must NOT log out Session B
    resolveStaleTokenARefresh(
      new Response(JSON.stringify({ error: 'انتهت صلاحية الجلسة' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText(`مرحباً، ${OTHER_AGENCY.name}`)).toBeTruthy();
    expect(screen.getAllByText(/Sandero/i).length).toBeGreaterThan(0);
  });
});
