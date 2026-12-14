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

const ACTIVE_AGENCY = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'وكالة الأطلس',
  phone: '0661000111',
  city: 'Casablanca',
  latitude: null,
  longitude: null,
  verification_status: 'verified',
  rating_avg: 4.9,
  rating_count: 15,
  terms_accepted_at: '2026-12-01T10:00:00Z',
  trust_score: 92,
  is_trusted_badge: true,
  restriction_level: 'none',
  strike_count: 3,
  warning_count: 0,
  commission_override: '0.0750',
  completed_bookings_count: 12,
  cancelled_by_agency_count: 2,
  boost_priority: 5,
  additional_terms: null,
};

const SAMPLE_CAR = {
  id: '22222222-2222-4222-8222-222222222222',
  agency_id: ACTIVE_AGENCY.id,
  brand: 'Dacia',
  model: 'Logan',
  daily_price: 250,
  deposit_amount: 0,
  city: 'Casablanca',
  status: 'available',
};

const SAMPLE_BOOKING = {
  id: '33333333-3333-4333-8333-333333333333',
  booking_code: 'KR-1001',
  agency_id: ACTIVE_AGENCY.id,
  status: 'payment_verified',
};

const mockRpc = vi.fn();
const mockSupabaseClient = {
  rpc: mockRpc,
};
const mockGetSupabaseServiceClient = vi.fn(() => mockSupabaseClient);

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockGetSupabaseServiceClient(),
}));

import { handleAgencyData, handleAgencySession } from '../../server/agencyHandlers';

function makeSignedAgencyToken(
  agencyId: string,
  sessionToken: string,
  ttlMs = AGENCY_SESSION_TTL_MS,
): string {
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

function installDefaultRpcMock(options: { suspended?: boolean } = {}) {
  mockRpc.mockImplementation(async (fn: string, params: Record<string, any> = {}) => {
    const token = typeof params.p_session_token === 'string' ? params.p_session_token.trim() : '';
    const row = activeSessions.get(token);

    if (fn === 'verify_agency_session_token') {
      if (!row || row.revoked_at !== null || new Date(row.expires_at).getTime() <= Date.now()) {
        return {
          data: null,
          error: {
            code: 'P0001',
            message: 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.',
          },
        };
      }
      if (options.suspended) {
        return {
          data: null,
          error: {
            code: 'P0001',
            message: 'حساب الوكالة موقوف حالياً ولا يمكن استخدام الجلسة.',
          },
        };
      }
      return { data: ACTIVE_AGENCY, error: null };
    }

    if (fn === 'agency_get_cars') {
      if (!row || row.revoked_at !== null || new Date(row.expires_at).getTime() <= Date.now()) {
        return {
          data: null,
          error: {
            code: 'P0001',
            message: 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.',
          },
        };
      }
      return { data: [SAMPLE_CAR], error: null };
    }

    if (fn === 'agency_get_bookings') {
      if (!row || row.revoked_at !== null || new Date(row.expires_at).getTime() <= Date.now()) {
        return {
          data: null,
          error: {
            code: 'P0001',
            message: 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.',
          },
        };
      }
      return { data: [SAMPLE_BOOKING], error: null };
    }

    return { data: null, error: { message: `Unhandled test RPC: ${fn}` } };
  });
}

describe('Stage 1.3 — Agency Session Verification & Transient Failure Handling (Server, Mocked RPC)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    activeSessions.clear();
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
    installDefaultRpcMock();
  });

  it('0. unauthenticated request without valid cookie/bearer returns authenticated:false normally without hitting DB', async () => {
    const rec = createMockRes();
    await handleAgencySession({ method: 'GET', headers: {} }, rec.res);

    expect(rec.statusCode).toBe(200);
    expect(rec.body).toEqual({ authenticated: false, agency: null });
    expect(rec.setCookies).toHaveLength(0);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('1. genuinely expired session: rejects and clears cookie across session and data endpoints', async () => {
    const rawToken = `sess-exp-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: ACTIVE_AGENCY.id,
      revoked_at: null,
      expires_at: new Date(Date.now() - 60_000).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);

    const sessRec = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      sessRec.res,
    );
    expect(sessRec.statusCode).toBe(200);
    expect(sessRec.body?.authenticated).toBe(false);
    expect(sessRec.body?.agency).toBeNull();
    expect(sessRec.setCookies.join('; ')).toContain('Max-Age=0');

    const dataRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      dataRec.res,
    );
    expect(dataRec.statusCode).toBe(401);
    expect(dataRec.setCookies.join('; ')).toContain('Max-Age=0');
  });

  it('2. genuinely revoked session: rejects and clears cookie across session and data endpoints', async () => {
    const rawToken = `sess-rev-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: ACTIVE_AGENCY.id,
      revoked_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);

    const sessRec = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      sessRec.res,
    );
    expect(sessRec.statusCode).toBe(200);
    expect(sessRec.body?.authenticated).toBe(false);
    expect(sessRec.setCookies.join('; ')).toContain('Max-Age=0');

    const dataRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      dataRec.res,
    );
    expect(dataRec.statusCode).toBe(401);
    expect(dataRec.setCookies.join('; ')).toContain('Max-Age=0');
  });

  it('3. suspended agency: rejects with 403 and clears cookie on both session and data endpoints', async () => {
    const rawToken = `sess-susp-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: ACTIVE_AGENCY.id,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);
    installDefaultRpcMock({ suspended: true });

    const sessRec = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      sessRec.res,
    );
    expect(sessRec.statusCode).toBe(403);
    expect(sessRec.body?.authenticated).toBe(false);
    expect(sessRec.body?.suspended).toBe(true);
    expect(sessRec.body?.correlationId).toBeTruthy();
    expect(sessRec.setCookies.join('; ')).toContain('Max-Age=0');

    const dataRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      dataRec.res,
    );
    expect(dataRec.statusCode).toBe(403);
    expect(dataRec.body?.suspended).toBe(true);
    expect(dataRec.body?.correlationId).toBeTruthy();
    expect(dataRec.setCookies.join('; ')).toContain('Max-Age=0');
  });

  it('4. RPC returns transient connection error (08006 / 57P03 / PGRST002 / 503): returns 503 WITHOUT clearing cookie or exposing DB details', async () => {
    const rawToken = `sess-conn-${crypto.randomUUID()}`;
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);

    const transientErrors = [
      { code: '08006', message: 'ECONNREFUSED 10.0.0.5:5432 postgres://secret' },
      { code: '57P03', message: 'the database system is starting up' },
      { code: 'PGRST002', message: 'Could not query the database for the schema cache' },
      { status: 503, message: 'Service Unavailable upstream' },
    ];

    for (const rpcError of transientErrors) {
      mockRpc.mockResolvedValueOnce({ data: null, error: rpcError });
      const sessRec = createMockRes();
      await handleAgencySession(
        {
          method: 'GET',
          headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
        },
        sessRec.res,
      );
      expect(sessRec.statusCode).toBe(503);
      expect(sessRec.body?.authenticated).toBeUndefined();
      expect(sessRec.body?.transient).toBe(true);
      expect(sessRec.body?.correlationId).toBeTruthy();
      expect(sessRec.setCookies).toHaveLength(0);
      expect(String(sessRec.body?.error || '')).not.toContain('ECONNREFUSED');
      expect(String(sessRec.body?.error || '')).not.toContain('postgres://');
      expect(String(sessRec.body?.error || '')).not.toContain('schema cache');

      mockRpc
        .mockResolvedValueOnce({ data: null, error: rpcError })
        .mockResolvedValueOnce({ data: [SAMPLE_CAR], error: null })
        .mockResolvedValueOnce({ data: [SAMPLE_BOOKING], error: null });

      const dataRec = createMockRes();
      await handleAgencyData(
        {
          method: 'GET',
          headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
        },
        dataRec.res,
      );
      expect(dataRec.statusCode).toBe(503);
      expect(dataRec.body?.correlationId).toBeTruthy();
      expect(dataRec.setCookies).toHaveLength(0);
      expect(String(dataRec.body?.error || '')).not.toContain('10.0.0.5');
    }
  });

  it('5. RPC throws connection exception vs unknown SQL/runtime error: returns 503/500 safely WITHOUT clearing cookie', async () => {
    const rawToken = `sess-throw-${crypto.randomUUID()}`;
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);

    // 5a: Thrown network fetch error (e.g. Node fetch failed with cause.code ETIMEDOUT)
    const fetchErr = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ETIMEDOUT', message: 'connect ETIMEDOUT 192.168.1.5:443' },
    });

    mockRpc.mockRejectedValueOnce(fetchErr);
    const sessThrowRec = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      sessThrowRec.res,
    );
    expect(sessThrowRec.statusCode).toBe(503);
    expect(sessThrowRec.body?.authenticated).toBeUndefined();
    expect(sessThrowRec.body?.correlationId).toBeTruthy();
    expect(sessThrowRec.setCookies).toHaveLength(0);
    expect(String(sessThrowRec.body?.error || '')).not.toContain('ETIMEDOUT');

    mockRpc
      .mockRejectedValueOnce(fetchErr)
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null });

    const dataThrowRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      dataThrowRec.res,
    );
    expect(dataThrowRec.statusCode).toBe(503);
    expect(dataThrowRec.body?.correlationId).toBeTruthy();
    expect(dataThrowRec.setCookies).toHaveLength(0);

    // 5b: Non-connection SQL error (42501 / 42883) or unrecognized error -> 500, NEVER clears cookie, NEVER leaks Postgres message
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { code: '42501', message: 'permission denied for relation agency_sessions' },
    });
    const sqlErrRec = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      sqlErrRec.res,
    );
    expect(sqlErrRec.statusCode).toBe(500);
    expect(sqlErrRec.body?.authenticated).toBeUndefined();
    expect(sqlErrRec.body?.correlationId).toBeTruthy();
    expect(sqlErrRec.setCookies).toHaveLength(0);
    expect(String(sqlErrRec.body?.error || '')).not.toContain('agency_sessions');

    // 5c: Unrecognized thrown error -> 500, NEVER assumes invalid session, NEVER clears cookie
    mockRpc.mockRejectedValueOnce(new Error('unexpected JSON parse failure on internal proxy'));
    const unknownThrowRec = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      unknownThrowRec.res,
    );
    expect(unknownThrowRec.statusCode).toBe(500);
    expect(unknownThrowRec.body?.authenticated).toBeUndefined();
    expect(unknownThrowRec.setCookies).toHaveLength(0);
    expect(String(unknownThrowRec.body?.error || '')).not.toContain('internal proxy');
  });

  it('6. missing Supabase service client: returns 503 with correlationId and WITHOUT clearing cookie or marking authenticated:false', async () => {
    const rawToken = `sess-nocli-${crypto.randomUUID()}`;
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);
    mockGetSupabaseServiceClient.mockReturnValue(null as unknown as typeof mockSupabaseClient);

    const sessRec = createMockRes();
    await handleAgencySession(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      sessRec.res,
    );
    expect(sessRec.statusCode).toBe(503);
    expect(sessRec.body?.authenticated).toBeUndefined();
    expect(sessRec.body?.transient).toBe(true);
    expect(sessRec.body?.correlationId).toBeTruthy();
    expect(sessRec.setCookies).toHaveLength(0);

    const dataRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      dataRec.res,
    );
    expect(dataRec.statusCode).toBe(503);
    expect(dataRec.body?.correlationId).toBeTruthy();
    expect(dataRec.setCookies).toHaveLength(0);
  });

  it('7. temporary failure loading cars (agency_get_cars): returns 503 without invalidating session or clearing cookie', async () => {
    const rawToken = `sess-cars-fail-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: ACTIVE_AGENCY.id,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);

    mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'verify_agency_session_token') {
        return { data: ACTIVE_AGENCY, error: null };
      }
      if (fn === 'agency_get_cars') {
        return {
          data: null,
          error: { code: '57014', message: 'canceling statement due to statement timeout on agency_cars' },
        };
      }
      if (fn === 'agency_get_bookings') {
        return { data: [SAMPLE_BOOKING], error: null };
      }
      return { data: null, error: null };
    });

    const failRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      failRec.res,
    );
    expect(failRec.statusCode).toBe(503);
    expect(failRec.body?.correlationId).toBeTruthy();
    expect(failRec.setCookies).toHaveLength(0);
    expect(String(failRec.body?.error || '')).not.toContain('agency_cars');

    // Session remains valid on next request once DB recovers
    installDefaultRpcMock();
    const retryRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      retryRec.res,
    );
    expect(retryRec.statusCode).toBe(200);
    expect(retryRec.body?.ok).toBe(true);
    expect(retryRec.body?.cars).toHaveLength(1);
  });

  it('8. temporary failure loading bookings (agency_get_bookings): returns 503/500 without invalidating session or leaking PostgreSQL details', async () => {
    const rawToken = `sess-book-fail-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: ACTIVE_AGENCY.id,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);

    // 8a: Thrown network error on agency_get_bookings -> 503, no cookie cleared
    mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'verify_agency_session_token') {
        return { data: ACTIVE_AGENCY, error: null };
      }
      if (fn === 'agency_get_cars') {
        return { data: [SAMPLE_CAR], error: null };
      }
      if (fn === 'agency_get_bookings') {
        throw new Error('fetch failed: socket hang up');
      }
      return { data: null, error: null };
    });

    const failRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      failRec.res,
    );
    expect(failRec.statusCode).toBe(503);
    expect(failRec.body?.correlationId).toBeTruthy();
    expect(failRec.setCookies).toHaveLength(0);
    expect(String(failRec.body?.error || '')).not.toContain('socket hang up');

    // 8b: Internal Postgres error (42P01) on agency_get_bookings -> 500, no cookie cleared, no table name leaked
    mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'verify_agency_session_token') {
        return { data: ACTIVE_AGENCY, error: null };
      }
      if (fn === 'agency_get_cars') {
        return { data: [SAMPLE_CAR], error: null };
      }
      if (fn === 'agency_get_bookings') {
        return {
          data: null,
          error: { code: '42P01', message: 'relation "public.bookings" does not exist' },
        };
      }
      return { data: null, error: null };
    });

    const sqlFailRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      sqlFailRec.res,
    );
    expect(sqlFailRec.statusCode).toBe(500);
    expect(sqlFailRec.body?.correlationId).toBeTruthy();
    expect(sqlFailRec.setCookies).toHaveLength(0);
    expect(String(sqlFailRec.body?.error || '')).not.toContain('public.bookings');

    // Session remains valid once bookings RPC recovers
    installDefaultRpcMock();
    const okRec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      okRec.res,
    );
    expect(okRec.statusCode).toBe(200);
    expect(okRec.body?.bookings).toHaveLength(1);
  });

  it('9. agency data response preserves all operational profile fields and normalizes numeric database values', async () => {
    const rawToken = `sess-profile-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: ACTIVE_AGENCY.id,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);
    const rec = createMockRes();

    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.agency).toMatchObject({
      strike_count: 3,
      commission_override: 0.075,
      completed_bookings_count: 12,
      cancelled_by_agency_count: 2,
      boost_priority: 5,
    });
  });

  it('10. absent operational counts default to zero while an unset commission override remains null', async () => {
    const rawToken = `sess-profile-null-${crypto.randomUUID()}`;
    activeSessions.set(rawToken, {
      agency_id: ACTIVE_AGENCY.id,
      revoked_at: null,
      expires_at: new Date(Date.now() + AGENCY_SESSION_TTL_MS).toISOString(),
    });
    const signedCookie = makeSignedAgencyToken(ACTIVE_AGENCY.id, rawToken);
    mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'verify_agency_session_token') {
        return {
          data: {
            ...ACTIVE_AGENCY,
            strike_count: null,
            commission_override: null,
            completed_bookings_count: null,
            cancelled_by_agency_count: undefined,
            boost_priority: null,
          },
          error: null,
        };
      }
      if (fn === 'agency_get_cars') return { data: [SAMPLE_CAR], error: null };
      if (fn === 'agency_get_bookings') return { data: [SAMPLE_BOOKING], error: null };
      return { data: null, error: null };
    });

    const rec = createMockRes();
    await handleAgencyData(
      {
        method: 'GET',
        headers: { cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedCookie)}` },
      },
      rec.res,
    );

    expect(rec.statusCode).toBe(200);
    expect(rec.body?.agency).toMatchObject({
      strike_count: 0,
      commission_override: null,
      completed_bookings_count: 0,
      cancelled_by_agency_count: 0,
      boost_priority: 0,
    });
  });
});
