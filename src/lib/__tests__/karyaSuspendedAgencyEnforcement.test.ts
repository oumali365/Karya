import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';
import {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  AGENCY_COOKIE_NAME,
  AGENCY_SESSION_TTL_MS,
  createSignedToken,
} from '../../server/security';

const ROOT_DIR = path.resolve(__dirname, '../../..');

interface AgencyRecord {
  id: string;
  name: string;
  phone: string;
  city: string;
  pin: string;
  verification_status: 'pending' | 'verified' | 'suspended';
  restriction_level: 'none' | 'restricted' | 'suspended';
  warning_count: number;
  strike_count: number;
  is_trusted_badge: boolean;
  boost_priority: number;
  commission_override: number | null;
  rating_avg: number;
  rating_count: number;
  trust_score: number;
  terms_accepted_at: string;
  additional_terms: string | null;
}

interface SessionRecord {
  token: string;
  agency_id: string;
  revoked_at: string | null;
  expires_at: string;
}

interface ComplaintRecord {
  id: string;
  agency_id: string;
  status: string;
  enforcement_action: string | null;
}

/**
 * Stateful in-memory simulator faithfully modeling Migration 0013 RPC semantics
 * (sessions, suspension checks, session revocation, and non-resurrection) so that
 * real server handlers (`agencyHandlers.ts` + `adminHandlers.ts`) can be exercised
 * end-to-end across all 8 required scenarios without touching live Supabase.
 */
function createStatefulDb() {
  const agencies = new Map<string, AgencyRecord>();
  const sessions = new Map<string, SessionRecord>();
  const complaints = new Map<string, ComplaintRecord>();
  const cars = new Map<string, { id: string; agency_id: string; daily_price: number }>();

  const isSuspended = (a: AgencyRecord) =>
    a.verification_status === 'suspended' || a.restriction_level === 'suspended';

  const requireActiveSession = (token: string | null | undefined, agencyId?: string) => {
    const clean = typeof token === 'string' ? token.trim() : '';
    if (!clean) {
      return { agency: null, error: { message: 'تعذر التحقق من جلسة الوكالة. يرجى إعادة تسجيل الدخول.' } };
    }
    const sess = sessions.get(clean);
    if (!sess || sess.revoked_at !== null || new Date(sess.expires_at).getTime() <= Date.now()) {
      return {
        agency: null,
        error: { message: 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.' },
      };
    }
    const agency = agencies.get(sess.agency_id);
    if (!agency) {
      return { agency: null, error: { message: 'الوكالة غير موجودة.' } };
    }
    if (agencyId && agency.id !== agencyId) {
      return { agency: null, error: { message: 'عدم تطابق هوية الوكالة مع الجلسة.' } };
    }
    if (isSuspended(agency)) {
      return {
        agency: null,
        error: { message: 'حساب الوكالة موقوف حالياً ولا يمكن استخدام الجلسة.' },
      };
    }
    return { agency, error: null };
  };

  const revokeAllAgencySessions = (agencyId: string) => {
    const now = new Date().toISOString();
    for (const s of sessions.values()) {
      if (s.agency_id === agencyId && s.revoked_at === null) {
        s.revoked_at = now;
      }
    }
  };

  const rpc = vi.fn(
    async (
      fn: string,
      params: Record<string, any> = {},
    ): Promise<{ data: any; error: any }> => {
    switch (fn) {
      case 'register_agency_by_phone': {
        const id = crypto.randomUUID();
        const token = `sess-${crypto.randomUUID()}`;
        const agency: AgencyRecord = {
          id,
          name: params.p_name,
          phone: params.p_phone,
          city: params.p_city || 'Casablanca',
          pin: params.p_pin,
          verification_status: 'pending',
          restriction_level: 'none',
          warning_count: 0,
          strike_count: 0,
          is_trusted_badge: false,
          boost_priority: 0,
          commission_override: null,
          rating_avg: 5,
          rating_count: 0,
          trust_score: 70,
          terms_accepted_at: new Date().toISOString(),
          additional_terms: null,
        };
        agencies.set(id, agency);
        sessions.set(token, {
          token,
          agency_id: id,
          revoked_at: null,
          expires_at: new Date(Date.now() + 7 * 86400 * 1000).toISOString(),
        });
        return { data: [{ ...agency, session_token: token }], error: null };
      }

      case 'login_agency_by_phone': {
        const norm = String(params.p_phone || '').replace(/[^0-9]/g, '');
        const match = [...agencies.values()].find(
          (a) => a.phone.replace(/[^0-9]/g, '') === norm && a.pin === String(params.p_pin || '').trim(),
        );
        if (!match) {
          return { data: null, error: { message: 'رقم الهاتف أو الرمز السري غير صحيح.' } };
        }
        if (isSuspended(match)) {
          return {
            data: null,
            error: {
              message: 'حساب الوكالة موقوف حالياً ولا يمكن تسجيل الدخول. يرجى التواصل مع إدارة المنصة.',
            },
          };
        }
        const token = `sess-${crypto.randomUUID()}`;
        sessions.set(token, {
          token,
          agency_id: match.id,
          revoked_at: null,
          expires_at: new Date(Date.now() + 7 * 86400 * 1000).toISOString(),
        });
        return { data: [{ ...match, session_token: token }], error: null };
      }

      case 'verify_agency_session_token': {
        const { agency, error } = requireActiveSession(params.p_session_token);
        if (error) return { data: null, error };
        return { data: agency, error: null };
      }

      case 'agency_get_cars': {
        const { agency, error } = requireActiveSession(params.p_session_token, params.p_agency_id);
        if (error || !agency) return { data: null, error };
        return { data: [...cars.values()].filter((c) => c.agency_id === agency.id), error: null };
      }

      case 'agency_get_bookings': {
        const { error } = requireActiveSession(params.p_session_token, params.p_agency_id);
        if (error) return { data: null, error };
        return { data: [], error: null };
      }

      case 'agency_add_catalog_car': {
        const { agency, error } = requireActiveSession(params.p_session_token, params.p_agency_id);
        if (error || !agency) return { data: null, error };
        const car = { id: crypto.randomUUID(), agency_id: agency.id, daily_price: params.p_daily_price };
        cars.set(car.id, car);
        return { data: car, error: null };
      }

      case 'agency_update_profile': {
        const { agency, error } = requireActiveSession(params.p_session_token, params.p_agency_id);
        if (error || !agency) return { data: null, error };
        agency.name = params.p_name;
        return { data: [agency], error: null };
      }

      case 'agency_confirm_booking': {
        const { error } = requireActiveSession(params.p_session_token, params.p_agency_id);
        if (error) return { data: null, error };
        return { data: true, error: null };
      }

      case 'admin_verify_agency': {
        const agency = agencies.get(params.p_agency_id);
        if (!agency) return { data: false, error: null };
        const wasSuspended = isSuspended(agency);
        const nextStatus = params.p_status as AgencyRecord['verification_status'];
        agency.verification_status = nextStatus;
        if (nextStatus === 'suspended') {
          agency.restriction_level = 'suspended';
        } else if (nextStatus === 'verified' && agency.restriction_level === 'suspended') {
          agency.restriction_level = 'none';
        } else if (nextStatus === 'pending' && wasSuspended) {
          agency.restriction_level = 'suspended';
        }
        if (isSuspended(agency)) {
          revokeAllAgencySessions(agency.id);
        }
        return { data: true, error: null };
      }

      case 'admin_manage_agency_perks': {
        const agency = agencies.get(params.p_agency_id);
        if (!agency) return { data: null, error: { message: 'الوكالة غير موجودة.' } };
        if (params.p_restriction_level) {
          agency.restriction_level = params.p_restriction_level;
          if (params.p_restriction_level === 'suspended') {
            agency.verification_status = 'suspended';
            agency.is_trusted_badge = false;
          } else if (params.p_restriction_level === 'none' && agency.verification_status === 'suspended') {
            agency.verification_status = 'verified';
          }
        }
        if (params.p_reset_warnings) {
          agency.warning_count = 0;
          agency.strike_count = 0;
        }
        if (isSuspended(agency)) {
          revokeAllAgencySessions(agency.id);
        }
        return { data: true, error: null };
      }

      case 'admin_handle_complaint': {
        const complaint = complaints.get(params.p_complaint_id);
        if (!complaint) return { data: null, error: { message: 'الشكوى غير موجودة.' } };
        complaint.status = 'resolved';
        complaint.enforcement_action = params.p_enforcement_action;
        const agency = agencies.get(complaint.agency_id);
        if (agency && ['warning', 'restriction', 'suspension'].includes(params.p_enforcement_action)) {
          agency.warning_count += 1;
          agency.strike_count += 1;
          if (params.p_enforcement_action === 'suspension' || agency.warning_count >= 3) {
            agency.verification_status = 'suspended';
            agency.restriction_level = 'suspended';
            agency.is_trusted_badge = false;
          } else if (params.p_enforcement_action === 'restriction' || agency.warning_count >= 2) {
            if (!isSuspended(agency)) agency.restriction_level = 'restricted';
            agency.is_trusted_badge = false;
          }
          if (isSuspended(agency)) {
            revokeAllAgencySessions(agency.id);
          }
        }
        return { data: true, error: null };
      }

      default:
        return { data: null, error: { message: `Unhandled test RPC: ${fn}` } };
    }
  });

  return { agencies, sessions, complaints, cars, rpc };
}

let activeDb = createStatefulDb();

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => ({
    rpc: (fn: string, params?: Record<string, any>) => activeDb.rpc(fn, params),
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    }),
  }),
}));

import {
  handleAgencyAction,
  handleAgencyAuth,
  handleAgencyData,
  handleAgencySession,
} from '../../server/agencyHandlers';
import { handleAdminAction } from '../../server/adminHandlers';

function makeSignedAgencyCookie(agencyId: string, sessionToken: string): string {
  const b64 = Buffer.from(JSON.stringify({ agencyId, sessionToken }), 'utf8').toString('base64url');
  return createSignedToken(b64, AGENCY_SESSION_TTL_MS);
}

function makeSignedAdminCookie(): string {
  return createSignedToken('admin', ADMIN_SESSION_TTL_MS);
}

function makeMockReq(
  options: {
    method?: string;
    body?: Record<string, any>;
    agencyCookie?: string;
    adminCookie?: string;
    ip?: string;
  } = {},
): ApiRequest {
  const clientIp = options.ip ?? '203.0.113.10';
  const headers: Record<string, string> = {
    'x-requested-with': 'XMLHttpRequest',
    'x-forwarded-for': clientIp,
  };
  const cookieParts: string[] = [];
  if (options.agencyCookie) {
    cookieParts.push(`${AGENCY_COOKIE_NAME}=${encodeURIComponent(options.agencyCookie)}`);
  }
  if (options.adminCookie) {
    cookieParts.push(`${ADMIN_COOKIE_NAME}=${encodeURIComponent(options.adminCookie)}`);
  }
  if (cookieParts.length > 0) {
    headers.cookie = cookieParts.join('; ');
  }
  return {
    method: options.method ?? 'POST',
    headers,
    body: options.body ?? {},
    socket: { remoteAddress: clientIp },
  };
}

function makeMockRes() {
  let statusCode = 200;
  let jsonBody: any = null;
  const headers: Record<string, string | string[]> = {};
  const setCookies: string[] = [];
  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
    },
    setHeader(name: string, value: string | string[]) {
      const lower = name.toLowerCase();
      headers[lower] = value;
      if (lower === 'set-cookie') {
        if (Array.isArray(value)) setCookies.push(...value);
        else setCookies.push(value);
      }
    },
  };
  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get jsonBody() {
      return jsonBody;
    },
    get setCookies() {
      return setCookies;
    },
  };
}

describe('Stage 1.1 — Suspended Agency Enforcement (Handlers + Migration 0013 Audit)', () => {
  const CATALOG_ID = '11111111-1111-4111-8111-111111111111';
  const BOOKING_ID = '44444444-4444-4444-8444-444444444444';

  beforeEach(() => {
    activeDb = createStatefulDb();
    process.env.ADMIN_PIN = '998877';
  });

  it('1 & 2 & 3 & 4 & 5 & 8: enforces suspension across login, existing sessions, operations, revocation, non-resurrection, and admin unsuspension', async () => {
    const adminCookie = makeSignedAdminCookie();

    // Register & verify agency
    const regOut = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.11',
        body: {
          mode: 'register',
          name: 'وكالة الأطلس التجريبية',
          phone: '0661550001',
          city: 'Casablanca',
          pin: '1234',
          termsAccepted: true,
        },
      }),
      regOut.res,
    );
    expect(regOut.statusCode).toBe(200);
    const agencyId = regOut.jsonBody.agency.id as string;
    const oldSessionCookie = regOut.jsonBody.sessionToken as string;

    // Admin verifies agency
    const verifyOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'verified' } },
      }),
      verifyOut.res,
    );
    expect(verifyOut.statusCode).toBe(200);

    // Agency opens a second concurrent session via login
    const login2Out = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.12',
        body: { mode: 'login', phone: '0661550001', pin: '1234' },
      }),
      login2Out.res,
    );
    expect(login2Out.statusCode).toBe(200);
    const secondSessionCookie = login2Out.jsonBody.sessionToken as string;

    expect([...activeDb.sessions.values()].filter((s) => s.revoked_at === null)).toHaveLength(2);

    // Admin suspends agency -> MUST revoke all active sessions immediately
    const suspendOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'suspended' } },
      }),
      suspendOut.res,
    );
    expect(suspendOut.statusCode).toBe(200);
    expect([...activeDb.sessions.values()].filter((s) => s.revoked_at === null)).toHaveLength(0);

    // Scenario 1: Suspended agency login MUST be rejected
    const deniedLoginOut = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.13',
        body: { mode: 'login', phone: '0661550001', pin: '1234' },
      }),
      deniedLoginOut.res,
    );
    expect(deniedLoginOut.statusCode).toBe(403);
    expect(deniedLoginOut.jsonBody.ok).toBe(false);
    expect(deniedLoginOut.jsonBody.error).toContain('موقوف');
    expect(deniedLoginOut.setCookies).toHaveLength(0);

    // Scenario 2: Old session rejected in handleAgencySession & handleAgencyData and cookie cleared
    const sessCheckOut = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: oldSessionCookie }),
      sessCheckOut.res,
    );
    expect(sessCheckOut.statusCode).toBe(200);
    expect(sessCheckOut.jsonBody.authenticated).toBe(false);
    expect(sessCheckOut.jsonBody.agency).toBeNull();
    expect(sessCheckOut.setCookies.join(';')).toContain('Max-Age=0');

    const dataOut = makeMockRes();
    await handleAgencyData(
      makeMockReq({ method: 'GET', agencyCookie: secondSessionCookie }),
      dataOut.res,
    );
    expect(dataOut.statusCode).toBe(401);
    expect(dataOut.setCookies.join(';')).toContain('Max-Age=0');

    // Scenario 3: Suspended agency operations rejected & cookie cleared
    const addCarOut = makeMockRes();
    await handleAgencyAction(
      makeMockReq({
        agencyCookie: oldSessionCookie,
        body: {
          action: 'add_car',
          payload: {
            catalogId: CATALOG_ID,
            dailyPrice: 250,
            depositAmount: 0,
            fuelType: 'diesel',
            transmission: 'manual',
            seats: 5,
            modelYear: 2025,
          },
        },
      }),
      addCarOut.res,
    );
    expect(addCarOut.statusCode).toBe(401);
    expect(addCarOut.setCookies.join(';')).toContain('Max-Age=0');

    // Scenario 8: Authorized admin CAN lift suspension even while agency is suspended
    const unsuspendOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'verified' } },
      }),
      unsuspendOut.res,
    );
    expect(unsuspendOut.statusCode).toBe(200);

    // Scenario 5: Old revoked sessions MUST NOT be resurrected after unsuspension
    const oldAfterUnsuspend = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: oldSessionCookie }),
      oldAfterUnsuspend.res,
    );
    expect(oldAfterUnsuspend.jsonBody.authenticated).toBe(false);

    const oldActionAfterUnsuspend = makeMockRes();
    await handleAgencyAction(
      makeMockReq({
        agencyCookie: secondSessionCookie,
        body: { action: 'confirm_booking', payload: { bookingId: BOOKING_ID } },
      }),
      oldActionAfterUnsuspend.res,
    );
    expect(oldActionAfterUnsuspend.statusCode).toBe(401);

    // Agency logs in fresh after unsuspension -> succeeds cleanly
    const freshLoginOut = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.14',
        body: { mode: 'login', phone: '0661550001', pin: '1234' },
      }),
      freshLoginOut.res,
    );
    expect(freshLoginOut.statusCode).toBe(200);
    const freshCookie = freshLoginOut.jsonBody.sessionToken as string;

    const freshAddCarOut = makeMockRes();
    await handleAgencyAction(
      makeMockReq({
        agencyCookie: freshCookie,
        body: {
          action: 'add_car',
          payload: {
            catalogId: CATALOG_ID,
            dailyPrice: 280,
            depositAmount: 0,
            fuelType: 'diesel',
            transmission: 'manual',
            seats: 5,
            modelYear: 2025,
          },
        },
      }),
      freshAddCarOut.res,
    );
    expect(freshAddCarOut.statusCode).toBe(200);
    expect(freshAddCarOut.jsonBody.ok).toBe(true);
  });

  it('4 & 5: revokes all active sessions on perks suspension and complaint suspension (including 3-warning escalation) without resurrecting on lift', async () => {
    const adminCookie = makeSignedAdminCookie();

    const regOut = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.21',
        body: {
          mode: 'register',
          name: 'وكالة الشكايات',
          phone: '0661550002',
          city: 'Rabat',
          pin: '5678',
          termsAccepted: true,
        },
      }),
      regOut.res,
    );
    const agencyId = regOut.jsonBody.agency.id as string;
    const token1 = regOut.jsonBody.sessionToken as string;

    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'verified' } },
      }),
      makeMockRes().res,
    );

    // Suspend via manage_agency_perks
    const perksSuspOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: {
          action: 'manage_agency_perks',
          payload: { agencyId, restriction_level: 'suspended' },
        },
      }),
      perksSuspOut.res,
    );
    expect(perksSuspOut.statusCode).toBe(200);
    expect([...activeDb.sessions.values()].filter((s) => s.revoked_at === null)).toHaveLength(0);

    // Lift via manage_agency_perks('none') -> old token1 must remain invalid
    const perksLiftOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: {
          action: 'manage_agency_perks',
          payload: { agencyId, restriction_level: 'none' },
        },
      }),
      perksLiftOut.res,
    );
    expect(perksLiftOut.statusCode).toBe(200);

    const checkOldToken1 = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: token1 }),
      checkOldToken1.res,
    );
    expect(checkOldToken1.jsonBody.authenticated).toBe(false);

    // Re-login and trigger complaint 3rd-warning auto-suspension
    const reLoginOut = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.22',
        body: { mode: 'login', phone: '0661550002', pin: '5678' },
      }),
      reLoginOut.res,
    );
    expect(reLoginOut.statusCode).toBe(200);
    const token2 = reLoginOut.jsonBody.sessionToken as string;

    const agencyObj = activeDb.agencies.get(agencyId)!;
    agencyObj.warning_count = 2;
    const complaintId = '55555555-5555-4555-8555-555555555555';
    activeDb.complaints.set(complaintId, {
      id: complaintId,
      agency_id: agencyId,
      status: 'open',
      enforcement_action: null,
    });

    const complaintOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: {
          action: 'handle_complaint',
          payload: { complaintId, enforcementAction: 'warning', adminNote: 'إنذار ثالث' },
        },
      }),
      complaintOut.res,
    );
    expect(complaintOut.statusCode).toBe(200);
    expect(agencyObj.verification_status).toBe('suspended');
    expect(agencyObj.restriction_level).toBe('suspended');
    expect([...activeDb.sessions.values()].filter((s) => s.revoked_at === null)).toHaveLength(0);

    const checkToken2 = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: token2 }),
      checkToken2.res,
    );
    expect(checkToken2.jsonBody.authenticated).toBe(false);
  });

  it('6 & 7: preserves active (verified) and pending agencies including registration, login, data, and car operations', async () => {
    // Scenario 7: Pending agency registers, logs in, adds car, reads data
    const pendingReg = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.31',
        body: {
          mode: 'register',
          name: 'وكالة جديدة قيد المراجعة',
          phone: '0661550003',
          city: 'Marrakech',
          pin: '4321',
          termsAccepted: true,
        },
      }),
      pendingReg.res,
    );
    expect(pendingReg.statusCode).toBe(200);
    expect(pendingReg.jsonBody.agency.verification_status).toBe('pending');
    const pendingCookie = pendingReg.jsonBody.sessionToken as string;

    const pendingLogin = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.32',
        body: { mode: 'login', phone: '0661550003', pin: '4321' },
      }),
      pendingLogin.res,
    );
    expect(pendingLogin.statusCode).toBe(200);

    const pendingData = makeMockRes();
    await handleAgencyData(
      makeMockReq({ method: 'GET', agencyCookie: pendingCookie }),
      pendingData.res,
    );
    expect(pendingData.statusCode).toBe(200);
    expect(pendingData.jsonBody.agency.verification_status).toBe('pending');

    const pendingCar = makeMockRes();
    await handleAgencyAction(
      makeMockReq({
        agencyCookie: pendingCookie,
        body: {
          action: 'add_car',
          payload: {
            catalogId: CATALOG_ID,
            dailyPrice: 230,
            depositAmount: 0,
            fuelType: 'diesel',
            transmission: 'manual',
            seats: 5,
            modelYear: 2025,
          },
        },
      }),
      pendingCar.res,
    );
    expect(pendingCar.statusCode).toBe(200);
    expect(pendingCar.jsonBody.ok).toBe(true);

    // Scenario 6: Active verified agency continues working
    const activeAgencyId = pendingReg.jsonBody.agency.id as string;
    activeDb.agencies.get(activeAgencyId)!.verification_status = 'verified';

    const activeData = makeMockRes();
    await handleAgencyData(
      makeMockReq({ method: 'GET', agencyCookie: pendingCookie }),
      activeData.res,
    );
    expect(activeData.statusCode).toBe(200);
    expect(activeData.jsonBody.agency.verification_status).toBe('verified');
    expect(activeData.jsonBody.cars).toHaveLength(1);
  });

  it('blocks defense-in-depth if an agency RPC ever leaks a suspended row without raising', async () => {
    const suspendedId = '77777777-7777-4777-8777-777777777777';
    const forgedCookie = makeSignedAgencyCookie(suspendedId, 'raw-token');

    activeDb.rpc.mockResolvedValueOnce({
      data: {
        id: suspendedId,
        name: 'وكالة موقوفة متسربة',
        phone: '0661550099',
        city: 'Casablanca',
        verification_status: 'verified',
        restriction_level: 'suspended',
      },
      error: null,
    });

    const sessOut = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: forgedCookie }),
      sessOut.res,
    );
    expect(sessOut.jsonBody.authenticated).toBe(false);
    expect(sessOut.setCookies.join(';')).toContain('Max-Age=0');

    activeDb.rpc
      .mockResolvedValueOnce({
        data: { id: suspendedId, verification_status: 'suspended', restriction_level: 'none' },
        error: null,
      })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: [], error: null });

    const dataOut = makeMockRes();
    await handleAgencyData(
      makeMockReq({ method: 'GET', agencyCookie: forgedCookie }),
      dataOut.res,
    );
    expect(dataOut.statusCode).toBe(403);
    expect(dataOut.setCookies.join(';')).toContain('Max-Age=0');
  });

  it('Stage 1.1.1 policy: suspended -> pending keeps suspension active; suspended -> verified lifts it without resurrecting sessions; normal transitions stay untouched', async () => {
    const adminCookie = makeSignedAdminCookie();

    // 1. Register pending agency -> verify -> open active session
    const regOut = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.41',
        body: {
          mode: 'register',
          name: 'وكالة سياسة رفع الإيقاف',
          phone: '0661550044',
          city: 'Casablanca',
          pin: '7788',
          termsAccepted: true,
        },
      }),
      regOut.res,
    );
    expect(regOut.statusCode).toBe(200);
    const agencyId = regOut.jsonBody.agency.id as string;
    const initialToken = regOut.jsonBody.sessionToken as string;

    // Normal transition: pending -> verified -> pending -> verified (no suspension)
    const normalVerify = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'verified' } },
      }),
      normalVerify.res,
    );
    expect(normalVerify.statusCode).toBe(200);
    expect(activeDb.agencies.get(agencyId)!.verification_status).toBe('verified');
    expect(activeDb.agencies.get(agencyId)!.restriction_level).toBe('none');

    const normalToPending = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'pending' } },
      }),
      normalToPending.res,
    );
    expect(normalToPending.statusCode).toBe(200);
    expect(activeDb.agencies.get(agencyId)!.verification_status).toBe('pending');
    expect(activeDb.agencies.get(agencyId)!.restriction_level).toBe('none');

    // Active session remains valid across normal non-suspension transition
    const normalSessCheck = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: initialToken }),
      normalSessCheck.res,
    );
    expect(normalSessCheck.statusCode).toBe(200);
    expect(normalSessCheck.jsonBody.authenticated).toBe(true);

    // Non-suspended restricted agency preserves restriction_level='restricted' across pending <-> verified
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'manage_agency_perks', payload: { agencyId, restriction_level: 'restricted' } },
      }),
      makeMockRes().res,
    );
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'verified' } },
      }),
      makeMockRes().res,
    );
    expect(activeDb.agencies.get(agencyId)!.verification_status).toBe('verified');
    expect(activeDb.agencies.get(agencyId)!.restriction_level).toBe('restricted');

    // Clear restriction before suspension test
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'manage_agency_perks', payload: { agencyId, restriction_level: 'none' } },
      }),
      makeMockRes().res,
    );

    // 2. Suspend agency -> active session revoked
    const suspendOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'suspended' } },
      }),
      suspendOut.res,
    );
    expect(suspendOut.statusCode).toBe(200);
    expect(activeDb.agencies.get(agencyId)!.verification_status).toBe('suspended');
    expect(activeDb.agencies.get(agencyId)!.restriction_level).toBe('suspended');
    expect([...activeDb.sessions.values()].filter((s) => s.revoked_at === null)).toHaveLength(0);

    // 3. Case A: suspended -> pending MUST NOT lift suspension
    const suspToPendingOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'pending' } },
      }),
      suspToPendingOut.res,
    );
    expect(suspToPendingOut.statusCode).toBe(200);
    expect(activeDb.agencies.get(agencyId)!.verification_status).toBe('pending');
    expect(activeDb.agencies.get(agencyId)!.restriction_level).toBe('suspended');

    // Login, old session, and operations remain blocked while (pending, suspended)
    const loginWhilePendingSusp = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.42',
        body: { mode: 'login', phone: '0661550044', pin: '7788' },
      }),
      loginWhilePendingSusp.res,
    );
    expect(loginWhilePendingSusp.statusCode).toBe(403);
    expect(loginWhilePendingSusp.jsonBody.error).toContain('موقوف');
    expect(loginWhilePendingSusp.setCookies).toHaveLength(0);

    const oldSessWhilePendingSusp = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: initialToken }),
      oldSessWhilePendingSusp.res,
    );
    expect(oldSessWhilePendingSusp.jsonBody.authenticated).toBe(false);

    const actionWhilePendingSusp = makeMockRes();
    await handleAgencyAction(
      makeMockReq({
        agencyCookie: initialToken,
        body: { action: 'confirm_booking', payload: { bookingId: BOOKING_ID } },
      }),
      actionWhilePendingSusp.res,
    );
    expect(actionWhilePendingSusp.statusCode).toBe(401);

    // 4. Case B: explicit verified lifts suspension -> restriction_level='none', old sessions stay revoked
    const explicitVerifyOut = makeMockRes();
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'verified' } },
      }),
      explicitVerifyOut.res,
    );
    expect(explicitVerifyOut.statusCode).toBe(200);
    expect(activeDb.agencies.get(agencyId)!.verification_status).toBe('verified');
    expect(activeDb.agencies.get(agencyId)!.restriction_level).toBe('none');
    expect([...activeDb.sessions.values()].filter((s) => s.revoked_at === null)).toHaveLength(0);

    const oldSessAfterVerify = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: initialToken }),
      oldSessAfterVerify.res,
    );
    expect(oldSessAfterVerify.jsonBody.authenticated).toBe(false);

    // Fresh login succeeds cleanly after explicit verified
    const freshLoginOut = makeMockRes();
    await handleAgencyAuth(
      makeMockReq({
        ip: '203.0.113.43',
        body: { mode: 'login', phone: '0661550044', pin: '7788' },
      }),
      freshLoginOut.res,
    );
    expect(freshLoginOut.statusCode).toBe(200);
    expect(freshLoginOut.jsonBody.agency.restriction_level).toBe('none');

    // Direct suspended -> verified also lifts cleanly without resurrecting revoked sessions
    const freshToken = freshLoginOut.jsonBody.sessionToken as string;
    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'suspended' } },
      }),
      makeMockRes().res,
    );
    expect([...activeDb.sessions.values()].filter((s) => s.revoked_at === null)).toHaveLength(0);

    await handleAdminAction(
      makeMockReq({
        adminCookie,
        body: { action: 'verify_agency', payload: { agencyId, status: 'verified' } },
      }),
      makeMockRes().res,
    );
    expect(activeDb.agencies.get(agencyId)!.verification_status).toBe('verified');
    expect(activeDb.agencies.get(agencyId)!.restriction_level).toBe('none');

    const checkRevokedFreshToken = makeMockRes();
    await handleAgencySession(
      makeMockReq({ method: 'GET', agencyCookie: freshToken }),
      checkRevokedFreshToken.res,
    );
    expect(checkRevokedFreshToken.jsonBody.authenticated).toBe(false);
  });

  it('validates suspended agency enforcement invariants across squashed migrations 0002/0005/0006/0008 and SQL test 07', () => {
    const m0002 = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations/0002_triggers_and_lifecycle_engine.sql'), 'utf8');
    const m0005 = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations/0005_agency_auth_and_fleet_rpcs.sql'), 'utf8');
    const m0006 = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations/0006_admin_and_settlement_rpcs.sql'), 'utf8');
    const m0008 = fs.readFileSync(path.join(ROOT_DIR, 'supabase/migrations/0008_permissions_and_security_lockdown.sql'), 'utf8');

    for (const sql of [m0002, m0005, m0006, m0008]) {
      expect(sql).toMatch(/^\s*BEGIN;/m);
      expect(sql).toMatch(/COMMIT;\s*$/m);
      expect(sql).not.toMatch(/SET\s+search_path\s*=[^\n]*pg_temp/i);
    }

    // Unified check covers both verification_status = 'suspended' and restriction_level = 'suspended'
    expect(m0002).toContain('CREATE OR REPLACE FUNCTION public.is_agency_suspended(');
    expect(m0002).toContain("COALESCE(p_verification_status, '') = 'suspended'");
    expect(m0002).toContain("COALESCE(p_restriction_level, 'none') = 'suspended'");

    // All 6 required functions updated with service_role-only grants and canonical search_path
    for (const [fnName, bodySql] of [
      ['verify_agency_session_token', m0005],
      ['verify_agency_credentials', m0005],
      ['login_agency_by_phone', m0005],
      ['admin_verify_agency', m0006],
      ['admin_manage_agency_perks', m0006],
      ['admin_handle_complaint', m0006],
    ] as const) {
      const idx = bodySql.indexOf(`CREATE OR REPLACE FUNCTION public.${fnName}`);
      expect(idx).toBeGreaterThan(-1);
      const fnDef = bodySql.slice(idx, bodySql.indexOf('$$;', idx) + 3);
      expect(fnDef).toContain('SET search_path = pg_catalog, public, extensions');
      expect(m0008).toContain(`REVOKE ALL ON FUNCTION public.${fnName}`);
      expect(m0008).toContain(`GRANT EXECUTE ON FUNCTION public.${fnName}`);
      expect(m0008).toContain('TO service_role;');
    }

    // Session revocation on suspension and zero un-revocation
    expect(m0006).toContain('UPDATE public.agency_sessions');
    expect(m0006).toContain('SET revoked_at = NOW()');
    expect(m0006).not.toMatch(/revoked_at\s*=\s*NULL/i);

    // Stage 1.1.1 policy: pending NEVER lifts suspension; only explicit verified lifts suspension
    expect(m0006).not.toContain("WHEN p_status IN ('verified', 'pending') AND restriction_level = 'suspended' THEN 'none'");
    expect(m0006).toContain("WHEN p_status = 'verified' AND restriction_level = 'suspended' THEN 'none'");
    expect(m0006).toContain("WHEN p_status = 'pending' AND public.is_agency_suspended(verification_status, restriction_level) THEN 'suspended'");

    // Squashed SQL governance test suite 05 exists and covers all required assertions including Stage 1.1.1 transitions
    const sql07Path = path.join(ROOT_DIR, 'supabase/test/05_test_agency_governance_and_lifecycle.sql');
    expect(fs.existsSync(sql07Path)).toBe(true);
    const sql07 = fs.readFileSync(sql07Path, 'utf8');
    expect(sql07).toMatch(/^\s*BEGIN;/m);
    expect(sql07).toMatch(/ROLLBACK;\s*$/m);
    expect(sql07).toContain('ASSERT');
    expect(sql07).toContain('login_agency_by_phone');
    expect(sql07).toContain('verify_agency_session_token');
    expect(sql07).toContain('verify_agency_credentials');
    expect(sql07).toContain('admin_verify_agency');
    expect(sql07).toContain('admin_manage_agency_perks');
    expect(sql07).toContain('admin_handle_complaint');
    expect(sql07).toContain('register_agency_by_phone');
    expect(sql07).toContain('suspended -> pending');
    expect(sql07).toContain('suspended -> verified');
    expect(sql07).toContain('Scenario 8a.2');
    expect(sql07).toContain('Scenario 8b.2');
    expect(sql07).toContain('Scenario 6.f');
  });
});
