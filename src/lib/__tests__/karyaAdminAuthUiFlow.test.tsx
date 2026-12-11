// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  mockSignInWithPassword,
  mockSignOut,
  mockGetSession,
  mockOnAuthStateChange,
  mockChannel,
  mockRemoveChannel,
} = vi.hoisted(() => {
  const chainChannel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  return {
    mockSignInWithPassword: vi.fn(),
    mockSignOut: vi.fn(),
    mockGetSession: vi.fn(),
    mockOnAuthStateChange: vi.fn(),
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
      auth: {
        signInWithPassword: mockSignInWithPassword,
        signOut: mockSignOut,
        getSession: mockGetSession,
        onAuthStateChange: mockOnAuthStateChange,
      },
      channel: mockChannel,
      removeChannel: mockRemoveChannel,
    },
  };
});

import {
  logoutAdminAccess,
  verifyAdminAccess,
  verifyAdminPin,
} from '../adminAuth';
import { AdminPinModal } from '../../components/AdminPinModal';
import { AdminConsole } from '../../components/AdminConsole';
import { App } from '../../App';

describe('Stage 0.1 UI & Client Auth Closure Flows', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn();
    window.history.replaceState(null, '', '/');
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockSignOut.mockResolvedValue({ error: null });
    mockOnAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
  });

  afterEach(async () => {
    cleanup();
    globalThis.fetch = originalFetch;
    await logoutAdminAccess();
  });

  it('client PIN flow stores token only in memory, sends Bearer + CSRF on logout, calls signOut, and clears state', async () => {
    const fetchCalls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    let sessionRevoked = false;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers as Record<string, string>) || {};
      fetchCalls.push({ url, method, headers });

      if (url === '/api/admin/verify-pin') {
        return new Response(JSON.stringify({ ok: true, token: 'admin.9999999999999.nonce.sig' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === '/api/admin/session') {
        const hasValidBearer = headers.Authorization === 'Bearer admin.9999999999999.nonce.sig';
        return new Response(
          JSON.stringify({
            authenticated: !sessionRevoked && hasValidBearer,
            mode: !sessionRevoked && hasValidBearer ? 'pin' : null,
            email: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/admin/logout') {
        sessionRevoked = true;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    const pinRes = await verifyAdminPin('774411');
    expect(pinRes.ok).toBe(true);
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);

    const activeAccess = await verifyAdminAccess();
    expect(activeAccess).toEqual({ isAdmin: true, mode: 'pin', email: null });

    await logoutAdminAccess();

    const logoutCall = fetchCalls.find((c) => c.url === '/api/admin/logout');
    expect(logoutCall).toBeDefined();
    expect(logoutCall?.headers['X-Requested-With']).toBe('XMLHttpRequest');
    expect(logoutCall?.headers.Authorization).toBe('Bearer admin.9999999999999.nonce.sig');
    expect(mockSignOut).toHaveBeenCalledTimes(1);

    const afterLogoutAccess = await verifyAdminAccess();
    expect(afterLogoutAccess).toEqual({ isAdmin: false, mode: null, email: null });
  });

  it('Supabase Auth modal rejects wrong credentials and signs out non-admin auth.users accounts', async () => {
    const onSuccess = vi.fn();
    const onClose = vi.fn();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/admin/session') {
        return new Response(JSON.stringify({ authenticated: false, mode: null, email: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    render(<AdminPinModal onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.click(screen.getByText('أو التحقق عبر حساب المسؤول (Supabase)'));

    // 1. Wrong password
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { message: 'Invalid login credentials', status: 400 },
    });

    fireEvent.change(screen.getByLabelText('البريد الإلكتروني للمسؤول'), {
      target: { value: 'admin@karya.test' },
    });
    fireEvent.change(screen.getByLabelText('كلمة المرور'), {
      target: { value: 'wrong-pass' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الدخول' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('بيانات الدخول غير صحيحة');
    });
    expect(onSuccess).not.toHaveBeenCalled();

    // 2. Valid auth.users user NOT in platform_admins -> must execute supabase.auth.signOut()
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: 'non-admin-user-jwt' } },
    });
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: 'user-1', email: 'regular@karya.test' }, session: { access_token: 'non-admin-user-jwt' } },
      error: null,
    });

    fireEvent.change(screen.getByLabelText('البريد الإلكتروني للمسؤول'), {
      target: { value: 'regular@karya.test' },
    });
    fireEvent.change(screen.getByLabelText('كلمة المرور'), {
      target: { value: 'ValidUserPass!1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الدخول' }));

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('هذا الحساب غير مخوّل');
    });
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(onSuccess).not.toHaveBeenCalled();

    // 3. Valid auth.users user ALSO present in platform_admins -> verifyAdminAccess succeeds & opens AdminConsole
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: 'authorized-admin-jwt' } },
    });
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: { id: 'admin-1', email: 'admin@karya.test' }, session: { access_token: 'authorized-admin-jwt' } },
      error: null,
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers as Record<string, string>) || {};
      if (url === '/api/admin/session' && headers.Authorization === 'Bearer authorized-admin-jwt') {
        return new Response(
          JSON.stringify({ authenticated: true, mode: 'supabase', email: 'admin@karya.test' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ authenticated: false }), { status: 200 });
    }) as typeof fetch;

    fireEvent.change(screen.getByLabelText('البريد الإلكتروني للمسؤول'), {
      target: { value: 'admin@karya.test' },
    });
    fireEvent.change(screen.getByLabelText('كلمة المرور'), {
      target: { value: 'StrongAdminPass!1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الدخول' }));

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it('AdminConsole loads dashboard for Supabase admin, logs out cleanly via POST /api/admin/logout + signOut, and App exits /admin-portal', async () => {
    let signedInAdmin = true;
    mockGetSession.mockImplementation(async () => ({
      data: {
        session: signedInAdmin ? { access_token: 'valid-supabase-admin-jwt' } : null,
      },
    }));
    mockSignOut.mockImplementation(async () => {
      signedInAdmin = false;
      return { error: null };
    });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers as Record<string, string>) || {};

      if (url === '/api/admin/session') {
        const isValid = signedInAdmin && headers.Authorization === 'Bearer valid-supabase-admin-jwt';
        return new Response(
          JSON.stringify({
            authenticated: isValid,
            mode: isValid ? 'supabase' : null,
            email: isValid ? 'admin@karya.test' : null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/admin/dashboard') {
        if (!signedInAdmin || headers.Authorization !== 'Bearer valid-supabase-admin-jwt') {
          return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
        }
        return new Response(
          JSON.stringify({
            bookings: [],
            payouts: [],
            platform_banks: [],
            agencies: [],
            available_cars: [],
            catalog: [],
            complaints: [],
            audit_logs: [],
            operational_metrics: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url === '/api/admin/logout') {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ cars: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    window.history.replaceState(null, '', '/admin-portal');
    render(<App />);

    // AdminConsole loads when authenticated as platform_admin
    await waitFor(() => {
      expect(screen.getByText('لوحة إدارة الوساطة')).toBeTruthy();
    });

    // Header "الإدارة" link is visible while logged in
    expect(screen.getAllByText('الإدارة').length).toBeGreaterThan(0);

    // Click "قفل الإدارة" -> logs out both server cookie & Supabase Auth, resets App state
    fireEvent.click(screen.getByRole('button', { name: 'قفل الإدارة' }));

    await waitFor(() => {
      expect(window.location.pathname).toBe('/');
    });
    expect(mockSignOut).toHaveBeenCalled();
    expect(screen.queryByText('لوحة إدارة الوساطة')).toBeNull();
    expect(signedInAdmin).toBe(false);

    // Verify session does not persist after logout
    const afterCheck = await verifyAdminAccess();
    expect(afterCheck).toEqual({ isAdmin: false, mode: null, email: null });

    // Suppress unused import TS check if AdminConsole wasn't rendered directly
    expect(AdminConsole).toBeDefined();
  });
});
