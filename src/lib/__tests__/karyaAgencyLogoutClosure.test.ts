import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';
import {
  AGENCY_COOKIE_NAME,
  AGENCY_SESSION_TTL_MS,
  createSignedToken,
} from '../../server/security';

interface StoredSession {
  agency_id: string;
  revoked_at: string | null;
  expires_at: string;
}

const activeSessions = new Map<string, StoredSession>();
const mockAgencyRow = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'وكالة الأمان للسيارات',
  phone: '0661000111',
  city: 'Casablanca',
  latitude: null,
  longitude: null,
  verification_status: 'verified',
  rating_avg: 4.9,
  rating_count: 12,
  terms_accepted_at: '2026-12-01T10:00:00Z',
  trust_score: 90,
  is_trusted_badge: true,
  restriction_level: 'none',
  warning_count: 0,
  additional_terms: null,
};

const mockRpc = vi.fn();
const mockSupabaseClient = {
  rpc: mockRpc,
};
const mockGetSupabaseServiceClient = vi.fn(() => mockSupabaseClient);

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockGetSupabaseServiceClient(),
}));

import {
  handleAgencyAction,
  handleAgencyData,
  handleAgencyLogout,
  handleAgencySession,
} from '../../server/agencyHandlers';

function makeSignedAgencyToken(agencyId: string, sessionToken: string, ttlMs = AGENCY_SESSION_TTL_MS): string {
  const b64 = Buffer.from(JSON.stringify({ agencyId, sessionToken }), 'utf8').toString('base64url');
  return createSignedToken(b64, ttlMs);
}

interface MockResponseRecorder {
  statusCode: number;
  body: Record<string, unknown> | null;
  headers: Record<string, string | string[]>;
  setCookies: string[];
  res: ApiResponse;
}

function createMockRes(): MockResponseRecorder {
  const recorder: MockResponseRecorder = {
    statusCode: 200,
    body: null,
    headers: {},
    setCookies: [],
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
        const lower = name.toLowerCase();
        recorder.headers[lower] = value;
        if (lower === 'set-cookie') {
          if (Array.isArray(value)) recorder.setCookies.push(...value);
          else recorder.setCookies.push(value);
        }
        return recorder.res;
      },
    },
  };
  return recorder;
}

function installStatefulRpcMock() {
  mockRpc.mockImplementation(async (fn: string, params: Record<string, any> = {}) => {
    if (fn === 'revoke_agency_session') {
      const token = typeof params.p_session_token === 'string' ? params.p_session_token.trim() : '';
      const row = activeSessions.get(token);
      if (!row || row.revoked_at !== null) {
        return { data: false, error: null };
      }
      row.revoked_at = new Date().toISOString();
      return { data: true, error: null };
    }

    if (fn === 'verify_agency_session_token') {
      const token = typeof params.p_session_token === 'string' ? params.p_session_token.trim() : '';
      const row = activeSessions.get(token);
      if (!row || row.revoked_at !== null || new Date(row.expires_at).getTime() <= Date.now()) {
        return {
          data: null,
          error: { message: 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.' },
        };
      }
      return { data: mockAgencyRow, error: null };
    }

    if (fn === 'agency_get_cars' || fn === 'agency_get_bookings') {
      const token = typeof params.p_session_token === 'string' ? params.p_session_token.trim() : '';
      const row = activeSessions.get(token);
      if (!row || row.revoked_at !== null) {
        return {
          data: null,
          error: { message: 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.' },
        };
      }
      return { data: [], error: null };
    }

    if (fn === 'agency_delete_car') {
      const token = typeof params.p_session_token === 'string' ? params.p_session_token.trim() : '';
      const row = activeSessions.get(token);
      if (!row || row.revoked_at !== null) {
        return {
          data: null,
          error: { message: 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.' },
        };
      }
      return { data: true, error: null };
    }

    return { data: null, error: { message: `Unhandled test RPC: ${fn}` } };
  });
}

describe('Stage 1.2 — Agency Logout & Server-Side Session Closure (Mocked RPC)', () => {
  const AGENCY_ID = mockAgencyRow.id;

  beforeEach(() => {
    vi.clearAllMocks();
    activeSessions.clear();
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
    installStatefulRpcMock();
  });

  it('1. rejects non-POST methods (405) and missing CSRF protection (403) without clearing cookie or calling revoke_agency_session', async () => {
    const rawToken = `sess-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(AGENCY_ID, rawToken);

    const getRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'GET',
        headers: {
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
        },
      },
      getRec.res,
    );
    expect(getRec.statusCode).toBe(405);
    expect(getRec.setCookies).toHaveLength(0);
    expect(mockRpc).not.toHaveBeenCalled();

    const csrfFailRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
          origin: 'https://evil.example.com',
          host: 'karya.ma',
        },
      },
      csrfFailRec.res,
    );
    expect(csrfFailRec.statusCode).toBe(403);
    expect(csrfFailRec.body?.ok).toBe(false);
    expect(csrfFailRec.setCookies).toHaveLength(0);
    expect(mockRpc).not.toHaveBeenCalled();
    expect(activeSessions.get(rawToken)?.revoked_at).toBeNull();
  });

  it('2. Cookie only: revokes session in DB and clears cookie with matching HTTP/HTTPS attributes', async () => {
    const rawToken = `sess-cookie-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(AGENCY_ID, rawToken);

    const rec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          'x-forwarded-proto': 'https',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
        },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('revoke_agency_session', { p_session_token: rawToken });
    expect(activeSessions.get(rawToken)?.revoked_at).not.toBeNull();

    const setCookie = rec.setCookies.join('; ');
    expect(setCookie).toContain(`${AGENCY_COOKIE_NAME}=;`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=0');
    expect(setCookie).toContain('Secure; SameSite=None; Partitioned');
  });

  it('3. Bearer only: revokes session in DB and clears cookie', async () => {
    const rawToken = `sess-bearer-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedBearer = makeSignedAgencyToken(AGENCY_ID, rawToken);

    const rec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          authorization: `Bearer ${signedBearer}`,
        },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('revoke_agency_session', { p_session_token: rawToken });
    expect(activeSessions.get(rawToken)?.revoked_at).not.toBeNull();
    expect(rec.setCookies.join('; ')).toContain('Max-Age=0');
    expect(rec.setCookies.join('; ')).toContain('SameSite=Lax');
  });

  it('4. Different Cookie and Bearer tokens: revokes BOTH sessions independently (never cookie || bearer)', async () => {
    const cookieRaw = `sess-c-${crypto.randomUUID()}`;
    const bearerRaw = `sess-b-${crypto.randomUUID()}`;
    activeSessions.set(cookieRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    activeSessions.set(bearerRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });

    const signedCookie = makeSignedAgencyToken(AGENCY_ID, cookieRaw);
    const signedBearer = makeSignedAgencyToken(AGENCY_ID, bearerRaw);

    const rec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
          authorization: `Bearer ${signedBearer}`,
        },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenNthCalledWith(1, 'revoke_agency_session', { p_session_token: cookieRaw });
    expect(mockRpc).toHaveBeenNthCalledWith(2, 'revoke_agency_session', { p_session_token: bearerRaw });
    expect(activeSessions.get(cookieRaw)?.revoked_at).not.toBeNull();
    expect(activeSessions.get(bearerRaw)?.revoked_at).not.toBeNull();
  });

  it('5. Identical Cookie and Bearer session: deduplicates and calls revoke_agency_session ONCE only', async () => {
    const sharedRaw = `sess-shared-${crypto.randomUUID()}`;
    activeSessions.set(sharedRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });

    // Case A: exact identical signed token string
    const identicalSigned = makeSignedAgencyToken(AGENCY_ID, sharedRaw);
    const recA = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(identicalSigned)}`,
          authorization: `Bearer ${identicalSigned}`,
        },
      },
      recA.res,
    );

    expect(recA.statusCode).toBe(200);
    expect(recA.body?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('revoke_agency_session', { p_session_token: sharedRaw });

    // Case B: two different signed wrappers wrapping the same underlying sessionToken
    mockRpc.mockClear();
    activeSessions.get(sharedRaw)!.revoked_at = null;
    const wrapper1 = makeSignedAgencyToken(AGENCY_ID, sharedRaw);
    const wrapper2 = makeSignedAgencyToken(AGENCY_ID, sharedRaw);
    expect(wrapper1).not.toBe(wrapper2);

    const recB = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(wrapper1)}`,
          authorization: `Bearer ${wrapper2}`,
        },
      },
      recB.res,
    );

    expect(recB.statusCode).toBe(200);
    expect(recB.body?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('revoke_agency_session', { p_session_token: sharedRaw });
  });

  it('6. Missing or invalid/expired tokens: logout is idempotent, clears cookie, and never passes invalid tokens to DB', async () => {
    // 6a: No token at all
    const emptyRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
      },
      emptyRec.res,
    );
    expect(emptyRec.statusCode).toBe(200);
    expect(emptyRec.body?.ok).toBe(true);
    expect(emptyRec.setCookies.join('; ')).toContain('Max-Age=0');
    expect(mockRpc).not.toHaveBeenCalled();

    // 6b: Tampered / expired tokens -> rejected by signature check, idempotent logout
    const expiredToken = makeSignedAgencyToken(AGENCY_ID, 'sess-expired', -10_000);
    const forgedToken = 'forged.9999999999999.nonce.badsignature';
    const invalidRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(forgedToken)}`,
          authorization: `Bearer ${expiredToken}`,
        },
      },
      invalidRec.res,
    );
    expect(invalidRec.statusCode).toBe(200);
    expect(invalidRec.body?.ok).toBe(true);
    expect(invalidRec.setCookies.join('; ')).toContain('Max-Age=0');
    expect(mockRpc).not.toHaveBeenCalled();

    // 6c: Invalid cookie + valid bearer -> only valid bearer is sent to revoke_agency_session
    const validRaw = `sess-valid-${crypto.randomUUID()}`;
    activeSessions.set(validRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const validBearer = makeSignedAgencyToken(AGENCY_ID, validRaw);
    const mixedRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(forgedToken)}`,
          authorization: `Bearer ${validBearer}`,
        },
      },
      mixedRec.res,
    );
    expect(mixedRec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('revoke_agency_session', { p_session_token: validRaw });
  });

  it('7. RPC or Supabase unavailability failure: never returns { ok: true }, clears cookie, returns safe 500/503 without DB details', async () => {
    const rawToken = `sess-err-${crypto.randomUUID()}`;
    const signedCookie = makeSignedAgencyToken(AGENCY_ID, rawToken);

    // 7a: SQL / internal RPC error -> 500 with safe message
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: '42501',
        message: 'permission denied for table public.agency_sessions postgres://internal:5432',
      },
    });
    const sqlErrRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
        },
      },
      sqlErrRec.res,
    );
    expect(sqlErrRec.statusCode).toBe(500);
    expect(sqlErrRec.body?.ok).toBe(false);
    expect(String(sqlErrRec.body?.error || '')).not.toContain('agency_sessions');
    expect(String(sqlErrRec.body?.error || '')).not.toContain('postgres://');
    expect(sqlErrRec.setCookies.join('; ')).toContain('Max-Age=0');

    // 7b: Network/connection RPC error -> 503 with safe message
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: '08006', message: 'ECONNREFUSED 10.0.0.5:5432' },
    });
    const connErrRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          authorization: `Bearer ${signedCookie}`,
        },
      },
      connErrRec.res,
    );
    expect(connErrRec.statusCode).toBe(503);
    expect(connErrRec.body?.ok).toBe(false);
    expect(String(connErrRec.body?.error || '')).not.toContain('ECONNREFUSED');
    expect(connErrRec.setCookies.join('; ')).toContain('Max-Age=0');

    // 7c: Supabase service client unavailable -> 503 + cookie cleared
    mockGetSupabaseServiceClient.mockReturnValueOnce(null as unknown as typeof mockSupabaseClient);
    const noClientRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
        },
      },
      noClientRec.res,
    );
    expect(noClientRec.statusCode).toBe(503);
    expect(noClientRec.body?.ok).toBe(false);
    expect(noClientRec.setCookies.join('; ')).toContain('Max-Age=0');
  });

  it('8. Partial failure across two different tokens: still attempts second token and refuses to report full success', async () => {
    const cookieRaw = `sess-fail-${crypto.randomUUID()}`;
    const bearerRaw = `sess-ok-${crypto.randomUUID()}`;
    activeSessions.set(cookieRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    activeSessions.set(bearerRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });

    mockRpc.mockImplementation(async (_fn: string, params: Record<string, any> = {}) => {
      if (params.p_session_token === cookieRaw) {
        return { data: null, error: { message: 'unexpected db write timeout' } };
      }
      if (params.p_session_token === bearerRaw) {
        activeSessions.get(bearerRaw)!.revoked_at = new Date().toISOString();
        return { data: true, error: null };
      }
      return { data: false, error: null };
    });

    const signedCookie = makeSignedAgencyToken(AGENCY_ID, cookieRaw);
    const signedBearer = makeSignedAgencyToken(AGENCY_ID, bearerRaw);

    const rec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
          authorization: `Bearer ${signedBearer}`,
        },
      },
      rec.res,
    );

    expect(mockRpc).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenCalledWith('revoke_agency_session', { p_session_token: cookieRaw });
    expect(mockRpc).toHaveBeenCalledWith('revoke_agency_session', { p_session_token: bearerRaw });
    expect(activeSessions.get(bearerRaw)?.revoked_at).not.toBeNull();
    expect(rec.statusCode).toBe(503);
    expect(rec.body?.ok).toBe(false);
    expect(rec.setCookies.join('; ')).toContain('Max-Age=0');
  });

  it('9. Token reuse after successful logout revocation is rejected across session, data, and action endpoints', async () => {
    const cookieRaw = `sess-reuse-c-${crypto.randomUUID()}`;
    const bearerRaw = `sess-reuse-b-${crypto.randomUUID()}`;
    activeSessions.set(cookieRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    activeSessions.set(bearerRaw, {
      agency_id: AGENCY_ID,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });

    const signedCookie = makeSignedAgencyToken(AGENCY_ID, cookieRaw);
    const signedBearer = makeSignedAgencyToken(AGENCY_ID, bearerRaw);

    // Before logout: session is active
    const beforeSess = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      beforeSess.res,
    );
    expect(beforeSess.statusCode).toBe(200);
    expect(beforeSess.body?.authenticated).toBe(true);

    // Logout revokes both Cookie and Bearer in DB
    const logoutRec = createMockRes();
    await handleAgencyLogout(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
          authorization: `Bearer ${signedBearer}`,
        },
      },
      logoutRec.res,
    );
    expect(logoutRec.statusCode).toBe(200);
    expect(logoutRec.body?.ok).toBe(true);

    // Reuse Cookie on /api/agency/session -> unauthenticated + cookie cleared
    const reuseSession = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      reuseSession.res,
    );
    expect(reuseSession.statusCode).toBe(200);
    expect(reuseSession.body).toEqual(
      expect.objectContaining({ authenticated: false, agency: null }),
    );
    expect(reuseSession.setCookies.join('; ')).toContain('Max-Age=0');

    // Reuse Bearer on /api/agency/data -> 401
    const reuseData = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { authorization: `Bearer ${signedBearer}` },
      },
      reuseData.res,
    );
    expect(reuseData.statusCode).toBe(401);

    // Reuse Bearer on /api/agency/action -> rejected (400 from failAgencyActionRpc) + cookie cleared
    const reuseAction = createMockRes();
    await handleAgencyAction(
      {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          authorization: `Bearer ${signedBearer}`,
        },
        body: {
          action: 'delete_car',
          payload: { carId: '22222222-2222-4222-8222-222222222222' },
        },
      },
      reuseAction.res,
    );
    expect(reuseAction.statusCode).toBe(401);
    expect(reuseAction.setCookies.join('; ')).toContain('Max-Age=0');
  });
});
