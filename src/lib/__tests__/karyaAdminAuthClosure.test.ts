import fs from 'node:fs';
import path from 'node:path';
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
const mockCreateSignedUrl = vi.fn();

const mockSupabaseClient = {
  rpc: mockRpc,
  from: mockFrom,
  auth: {
    getUser: mockGetUser,
  },
  storage: {
    from: vi.fn(() => ({
      createSignedUrl: mockCreateSignedUrl,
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
  handleAdminAction,
  handleAdminDashboard,
  handleAdminLogout,
  handleAdminReceiptUrl,
  handleAdminSession,
  handleAdminVerifyPin,
} from '../../server/adminHandlers';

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

const VALID_BOOKING_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REGULAR_USER_UUID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('Stage 0.1 Closure: Admin Auth Paths, Logout Revocation, CSRF & Bootstrap Invariants', () => {
  const prevAdminPin = process.env.ADMIN_PIN;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_PIN = '774411';
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
    mockFrom.mockReset();
    mockRpc.mockReset();
    mockGetUser.mockReset();
  });

  afterEach(() => {
    process.env.ADMIN_PIN = prevAdminPin;
  });

  describe('A. PIN Authentication, Cookie Lifecycle, Logout & Immediate Revocation', () => {
    it('issues signed cookie and registers session on valid ADMIN_PIN, and rejects wrong PIN', async () => {
      mockRpc.mockResolvedValue({ data: true, error: null });

      const wrongRec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-for': '10.1.0.10',
          },
          socket: { remoteAddress: '10.1.0.10' },
          body: { pin: '000000' },
        },
        wrongRec.res,
      );
      expect(wrongRec.statusCode).toBe(401);
      expect(wrongRec.headers['set-cookie']).toBeUndefined();

      const okRec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-for': '10.1.0.11',
          },
          socket: { remoteAddress: '10.1.0.11' },
          body: { pin: '774411' },
        },
        okRec.res,
      );
      expect(okRec.statusCode).toBe(200);
      expect(okRec.body?.ok).toBe(true);
      expect(typeof okRec.body?.token).toBe('string');

      const setCookie = String(okRec.headers['set-cookie']);
      expect(setCookie).toContain(`${ADMIN_COOKIE_NAME}=`);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).toContain('Max-Age=28800');

      expect(mockRpc).toHaveBeenCalledWith(
        'register_admin_session',
        expect.objectContaining({
          p_auth_mode: 'pin',
        }),
      );
    });

    it('uses HTTPS hardened cookie attributes (Secure; SameSite=None; Partitioned) when x-forwarded-proto=https', async () => {
      mockRpc.mockResolvedValue({ data: true, error: null });

      const rec = createMockRes();
      await handleAdminVerifyPin(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            'x-forwarded-proto': 'https',
            'x-forwarded-for': '10.1.0.12',
          },
          socket: { remoteAddress: '10.1.0.12' },
          body: { pin: '774411' },
        },
        rec.res,
      );

      const setCookie = String(rec.headers['set-cookie']);
      expect(setCookie).toContain('Secure; SameSite=None; Partitioned');
    });

    it('verifies /api/admin/session for valid PIN cookie and Bearer token', async () => {
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      });

      const token = createSignedToken('admin', ADMIN_SESSION_TTL_MS);

      const cookieSessionRec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}` },
        },
        cookieSessionRec.res,
      );
      expect(cookieSessionRec.statusCode).toBe(200);
      expect(cookieSessionRec.body).toEqual({ authenticated: true, mode: 'pin', email: null });

      const bearerSessionRec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
        },
        bearerSessionRec.res,
      );
      expect(bearerSessionRec.statusCode).toBe(200);
      expect(bearerSessionRec.body).toEqual({ authenticated: true, mode: 'pin', email: null });
    });

    it('enforces CSRF protection on POST /api/admin/logout (rejects missing CSRF with 403)', async () => {
      const token = createSignedToken('admin', ADMIN_SESSION_TTL_MS);
      const rec = createMockRes();

      await handleAdminLogout(
        {
          method: 'POST',
          headers: {
            cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
          },
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(403);
      expect(rec.headers['set-cookie']).toBeUndefined();
      expect(mockRpc).not.toHaveBeenCalledWith('revoke_admin_session', expect.anything());
    });

    it('revokes signed cookie & Bearer tokens on logout and blocks subsequent reuse immediately', async () => {
      mockRpc.mockResolvedValue({ data: true, error: null });
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      });

      const cookieToken = createSignedToken('admin', ADMIN_SESSION_TTL_MS);
      const bearerToken = createSignedToken('admin', ADMIN_SESSION_TTL_MS);

      const logoutRec = createMockRes();
      await handleAdminLogout(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(cookieToken)}`,
            authorization: `Bearer ${bearerToken}`,
          },
        },
        logoutRec.res,
      );

      expect(logoutRec.statusCode).toBe(200);
      expect(logoutRec.body?.ok).toBe(true);
      expect(String(logoutRec.headers['set-cookie'])).toContain('Max-Age=0');
      expect(mockRpc).toHaveBeenCalledWith('revoke_admin_session', expect.any(Object));
      expect(mockRpc).toHaveBeenCalledTimes(2);

      // Reusing revoked cookie on /api/admin/session must fail
      const reuseSessionCookie = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(cookieToken)}` },
        },
        reuseSessionCookie.res,
      );
      expect(reuseSessionCookie.body).toEqual({ authenticated: false, mode: null, email: null });

      // Reusing revoked Bearer token on /api/admin/dashboard and /api/admin/action must return 401
      const reuseDashboardBearer = createMockRes();
      await handleAdminDashboard(
        {
          method: 'GET',
          headers: { authorization: `Bearer ${bearerToken}` },
        },
        reuseDashboardBearer.res,
      );
      expect(reuseDashboardBearer.statusCode).toBe(401);

      const reuseActionCookie = createMockRes();
      await handleAdminAction(
        {
          method: 'POST',
          headers: {
            'x-requested-with': 'XMLHttpRequest',
            cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(cookieToken)}`,
          },
          body: { action: 'verify_payment', payload: { bookingId: VALID_BOOKING_ID } },
        },
        reuseActionCookie.res,
      );
      expect(reuseActionCookie.statusCode).toBe(401);
      expect(mockRpc).not.toHaveBeenCalledWith('admin_verify_payment', expect.anything());
    });

    it('rejects token revoked in persisted public.admin_sessions even on a fresh worker (no in-memory hit)', async () => {
      const freshSignedToken = createSignedToken('admin', ADMIN_SESSION_TTL_MS);

      mockFrom.mockImplementation((table: string) => {
        if (table === 'admin_sessions') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: {
                    token_hash: 'revoked-in-db',
                    expires_at: new Date(Date.now() + 60_000).toISOString(),
                    revoked_at: '2026-12-09T06:00:00Z',
                  },
                  error: null,
                }),
              }),
            }),
          };
        }
        return undefined;
      });

      const rec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(freshSignedToken)}` },
        },
        rec.res,
      );
      expect(rec.body).toEqual({ authenticated: false, mode: null, email: null });
    });

    it('handles unmigrated live DB (42P01 admin_sessions missing) gracefully while failing closed on real DB errors', async () => {
      const unmigratedToken = createSignedToken('admin', ADMIN_SESSION_TTL_MS);
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { code: '42P01', message: 'relation "public.admin_sessions" does not exist' },
            }),
          }),
        }),
      });

      const okRec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(unmigratedToken)}` },
        },
        okRec.res,
      );
      expect(okRec.body?.authenticated).toBe(true);

      const errorToken = createSignedToken('admin', ADMIN_SESSION_TTL_MS);
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: null,
              error: { code: '08006', message: 'ECONNREFUSED connection failure' },
            }),
          }),
        }),
      });

      const failClosedRec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { cookie: `${ADMIN_COOKIE_NAME}=${encodeURIComponent(errorToken)}` },
        },
        failClosedRec.res,
      );
      expect(failClosedRec.body?.authenticated).toBe(false);
    });
  });

  describe('B. Supabase Auth & platform_admins Server Verification', () => {
    it('rejects authenticated auth.users user NOT present in platform_admins', async () => {
      mockGetUser.mockResolvedValue({
        data: { user: { id: REGULAR_USER_UUID, email: 'customer@example.com' } },
        error: null,
      });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'platform_admins') {
          return {
            select: () => ({
              eq: () => ({
                ilike: () => ({
                  maybeSingle: async () => ({ data: null, error: null }),
                }),
              }),
            }),
          };
        }
        return undefined;
      });

      const sessionRec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { authorization: 'Bearer regular-user-jwt' },
        },
        sessionRec.res,
      );
      expect(sessionRec.statusCode).toBe(200);
      expect(sessionRec.body).toEqual({ authenticated: false, mode: null, email: null });

      const dashRec = createMockRes();
      await handleAdminDashboard(
        {
          method: 'GET',
          headers: { authorization: 'Bearer regular-user-jwt' },
        },
        dashRec.res,
      );
      expect(dashRec.statusCode).toBe(401);
      expect(mockRpc).not.toHaveBeenCalled();
    });

    it('rejects wildcard email mismatch even if .ilike query were permissive', async () => {
      mockGetUser.mockResolvedValue({
        data: { user: { id: ADMIN_UUID, email: 'a_min@karya.test' } },
        error: null,
      });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'platform_admins') {
          return {
            select: () => ({
              eq: () => ({
                ilike: () => ({
                  maybeSingle: async () => ({
                    data: { user_id: ADMIN_UUID, email: 'admin@karya.test' },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        return undefined;
      });

      const rec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { authorization: 'Bearer wildcard-attempt-jwt' },
        },
        rec.res,
      );
      expect(rec.body).toEqual({ authenticated: false, mode: null, email: null });
    });

    it('grants access to user present in BOTH auth.users and platform_admins and loads dashboard', async () => {
      mockGetUser.mockResolvedValue({
        data: { user: { id: ADMIN_UUID, email: 'OpsAdmin@Karya.test' } },
        error: null,
      });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'platform_admins') {
          return {
            select: () => ({
              eq: () => ({
                ilike: () => ({
                  maybeSingle: async () => ({
                    data: { user_id: ADMIN_UUID, email: 'opsadmin@karya.test' },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'platform_banks') {
          return {
            select: () => ({
              order: () => ({
                order: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        return undefined;
      });
      mockRpc.mockResolvedValue({ data: { bookings: [], payouts: [], agencies: [] }, error: null });

      const sessionRec = createMockRes();
      await handleAdminSession(
        {
          method: 'GET',
          headers: { authorization: 'Bearer valid-admin-jwt' },
        },
        sessionRec.res,
      );
      expect(sessionRec.body).toEqual({
        authenticated: true,
        mode: 'supabase',
        email: 'opsadmin@karya.test',
      });

      const dashRec = createMockRes();
      await handleAdminDashboard(
        {
          method: 'GET',
          headers: { authorization: 'Bearer valid-admin-jwt' },
        },
        dashRec.res,
      );
      expect(dashRec.statusCode).toBe(200);
      expect(mockRpc).toHaveBeenCalledWith('admin_get_dashboard_data', expect.any(Object));
    });

    it('rejects invalid/expired Supabase JWT returned by getUser error', async () => {
      mockGetUser.mockResolvedValue({
        data: { user: null },
        error: { message: 'invalid JWT' },
      });

      const rec = createMockRes();
      await handleAdminDashboard(
        {
          method: 'GET',
          headers: { authorization: 'Bearer invalid-jwt' },
        },
        rec.res,
      );
      expect(rec.statusCode).toBe(401);
      expect(mockRpc).not.toHaveBeenCalled();
    });
  });

  describe('C. /api/admin/* Endpoint Protection & Stage 0 Migration/Runbook Invariants', () => {
    it('blocks unauthenticated requests on /api/admin/receipt-url before storage lookup', async () => {
      const rec = createMockRes();
      await handleAdminReceiptUrl(
        {
          method: 'GET',
          headers: {},
          query: { bookingId: VALID_BOOKING_ID },
        },
        rec.res,
      );
      expect(rec.statusCode).toBe(401);
      expect(mockFrom).not.toHaveBeenCalled();
      expect(mockCreateSignedUrl).not.toHaveBeenCalled();
    });

    it('ensures historical 0012 is absent, admin_sessions is hardened across 0001/0003/0006/0008, and seed/runbook contain no secrets', () => {
      const rootDir = process.cwd();
      const deletedHistorical = path.join(
        rootDir,
        'supabase/migrations/0012_admin_bootstrap_and_verification.sql',
      );
      expect(fs.existsSync(deletedHistorical)).toBe(false);

      const m0001 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0001_extensions_and_core_tables.sql'), 'utf8');
      const m0003 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0003_rls_and_storage_hardening.sql'), 'utf8');
      const m0006 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0006_admin_and_settlement_rpcs.sql'), 'utf8');
      const m0008 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0008_permissions_and_security_lockdown.sql'), 'utf8');

      expect(m0001).toContain('CREATE TABLE IF NOT EXISTS public.admin_sessions');
      expect(m0003).toContain('ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;');
      expect(m0008).toMatch(/REVOKE ALL ON TABLE[\s\S]*public\.admin_sessions[\s\S]*FROM PUBLIC, anon, authenticated;/);
      expect(m0008).toMatch(/GRANT ALL ON TABLE[\s\S]*public\.admin_sessions[\s\S]*TO service_role;/);
      expect(m0006).toContain('CREATE OR REPLACE FUNCTION public.register_admin_session');
      expect(m0006).toContain('SET search_path = pg_catalog, public');
      expect(m0006).not.toMatch(/pg_temp/i);
      expect(m0006).not.toMatch(/bootstrap_admin_account|audit_admin_readiness|INSERT INTO auth\.users/i);

      const seedSql = fs.readFileSync(path.join(rootDir, 'supabase/seed.sql'), 'utf8');
      expect(seedSql).not.toMatch(/INSERT INTO\s+public\.platform_admins/i);

      const runbookPath = path.join(rootDir, 'docs/ADMIN_BOOTSTRAP_RUNBOOK.md');
      expect(fs.existsSync(runbookPath)).toBe(true);
      const runbook = fs.readFileSync(runbookPath, 'utf8');
      expect(runbook).toContain('platform_admins');
      expect(runbook).toContain('user_id');
      expect(runbook).toContain('email');
      expect(runbook).toContain('لا يوجد عمود `role`');
      expect(runbook).toContain('<ADMIN_EMAIL>');
      expect(runbook).not.toMatch(/eyJ[a-zA-Z0-9_-]{20,}/);
    });
  });
});
