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
    if (table === 'platform_settings') {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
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

async function loginAndOpenNavDrawer() {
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
  });

  // Switch away from dashboard to verify logout resets view back to 'dashboard'
  fireEvent.click(screen.getByRole('button', { name: 'فتح قائمة الوكالة' }));
  fireEvent.click(screen.getByRole('button', { name: /الحجوزات \(1\)/ }));
  await waitFor(() => {
    expect(screen.getByText(`الطلبات والحجوزات (1)`)).toBeTruthy();
  });

  // Re-open menu drawer to expose logout button
  fireEvent.click(screen.getByRole('button', { name: 'فتح قائمة الوكالة' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'تسجيل الخروج' })).toBeTruthy();
  });
}

describe('Stage 1.2 — AgencyPortal Client Logout, Bearer Preservation, Failure Notice & Double-Click Guard', () => {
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

  it('10. sends Bearer token + CSRF + credentials BEFORE clearing inMemoryAgencyToken, resets state, and never uses web storage', async () => {
    const SESSION_TOKEN = 'agency-b64.9999999999999.nonce.validsig';
    const fetchCalls: Array<{
      url: string;
      method: string;
      credentials?: RequestCredentials;
      headers: Record<string, string>;
    }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers as Record<string, string>) || {};
      fetchCalls.push({ url, method, credentials: init?.credentials, headers });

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
      if (url === '/api/agency/logout') {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await loginAndOpenNavDrawer();

    // Ensure token is NOT persisted in localStorage or sessionStorage
    const allLocalStorageValues = Object.keys(window.localStorage).map(
      (k) => `${k}:${window.localStorage.getItem(k) || ''}`,
    );
    expect(allLocalStorageValues.join('|')).not.toContain(SESSION_TOKEN);
    expect(allLocalStorageValues.join('|')).not.toContain('inMemoryAgencyToken');
    expect(window.sessionStorage.length).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));

    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    });

    const logoutCall = fetchCalls.find((c) => c.url === '/api/agency/logout');
    expect(logoutCall).toBeDefined();
    expect(logoutCall?.method).toBe('POST');
    expect(logoutCall?.credentials).toBe('include');
    expect(logoutCall?.headers['X-Requested-With']).toBe('XMLHttpRequest');
    expect(logoutCall?.headers.Authorization).toBe(`Bearer ${SESSION_TOKEN}`);

    // Clean success logout should NOT show a revocation failure alert
    expect(screen.queryByRole('alert')).toBeNull();
    const postLogoutLocalValues = Object.keys(window.localStorage).map(
      (k) => `${k}:${window.localStorage.getItem(k) || ''}`,
    );
    expect(postLogoutLocalValues.join('|')).not.toContain(SESSION_TOKEN);
    expect(window.sessionStorage.length).toBe(0);

    // Re-logging in without a token should not retain the old inMemoryAgencyToken
    fetchCalls.length = 0;
    fireEvent.change(screen.getByPlaceholderText('0612345678'), {
      target: { value: '0661223344' },
    });
    fireEvent.change(screen.getByPlaceholderText('••••'), {
      target: { value: '1234' },
    });
    const reloginSubmitBtn = screen
      .getAllByRole('button', { name: 'تسجيل الدخول' })
      .find((btn) => btn.getAttribute('type') === 'submit');
    expect(reloginSubmitBtn).toBeTruthy();
    fireEvent.click(reloginSubmitBtn!);

    await waitFor(() => {
      expect(screen.getByText(`مرحباً، ${SAMPLE_AGENCY.name}`)).toBeTruthy();
    });

    // View state must have been reset to 'dashboard' on logout
    expect(screen.getByText('بوابة الوكالات · الرئيسية')).toBeTruthy();
    const authCallAfterLogout = fetchCalls.find((c) => c.url === '/api/agency/auth');
    expect(authCallAfterLogout?.headers.Authorization).toBeUndefined();
  });

  it('11. surfaces clear warning when network or server revocation fails without showing misleading success', async () => {
    const SESSION_TOKEN = 'agency-b64.9999999999999.nonce.netfailsig';

    // 11a: Network failure (fetch rejects)
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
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
        return new Response(
          JSON.stringify({ ok: true, agency: SAMPLE_AGENCY, cars: [SAMPLE_CAR], bookings: [SAMPLE_BOOKING] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/logout') {
        throw new Error('Network disconnected');
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await loginAndOpenNavDrawer();

    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));

    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    });

    const netAlert = screen.getByRole('alert');
    expect(netAlert.textContent).toContain('تم تسجيل الخروج محلياً');
    expect(netAlert.textContent).toContain('تعذر تأكيد إبطال الجلسة على الخادم');

    // 11b: Server returns 503 { ok: false } -> also displays unconfirmed revocation warning
    cleanup();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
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
        return new Response(
          JSON.stringify({ ok: true, agency: SAMPLE_AGENCY, cars: [SAMPLE_CAR], bookings: [SAMPLE_BOOKING] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/logout') {
        return new Response(
          JSON.stringify({ ok: false, error: 'تعذر تأكيد إبطال الجلسة على الخادم حالياً.' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await loginAndOpenNavDrawer();

    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الخروج' }));

    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    });

    const serverAlert = screen.getByRole('alert');
    expect(serverAlert.textContent).toContain('تم تسجيل الخروج محلياً');
    expect(serverAlert.textContent).toContain('لم يتم تأكيد إبطال الجلسة على الخادم');
  });

  it('12. prevents double/concurrent logout when clicked rapidly multiple times', async () => {
    const SESSION_TOKEN = 'agency-b64.9999999999999.nonce.doubleclick';
    let logoutRequestsCount = 0;
    let resolveLogoutFetch!: (res: Response) => void;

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
        return Promise.resolve(
          new Response(
            JSON.stringify({ ok: true, agency: SAMPLE_AGENCY, cars: [SAMPLE_CAR], bookings: [SAMPLE_BOOKING] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url === '/api/agency/logout') {
        logoutRequestsCount += 1;
        return new Promise<Response>((resolve) => {
          resolveLogoutFetch = resolve;
        });
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 404 }));
    }) as typeof fetch;

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);
    await loginAndOpenNavDrawer();

    const logoutBtn = screen.getByRole('button', { name: 'تسجيل الخروج' });
    fireEvent.click(logoutBtn);
    fireEvent.click(logoutBtn);
    fireEvent.click(logoutBtn);

    await waitFor(() => {
      expect(logoutRequestsCount).toBe(1);
    });

    const inFlightBtn = screen.getByRole('button', { name: 'جاري تسجيل الخروج...' }) as HTMLButtonElement;
    expect(inFlightBtn.disabled).toBe(true);
    fireEvent.click(inFlightBtn);
    expect(logoutRequestsCount).toBe(1);

    resolveLogoutFetch(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await waitFor(() => {
      expect(screen.getByText('دخول وكالات كراء السيارات')).toBeTruthy();
    });
    expect(logoutRequestsCount).toBe(1);
  });
});
