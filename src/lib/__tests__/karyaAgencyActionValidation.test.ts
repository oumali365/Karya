import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';
import { AGENCY_COOKIE_NAME, AGENCY_SESSION_TTL_MS, createSignedToken } from '../../server/security';
const mockRpc = vi.fn();
const mockSupabase = { rpc: mockRpc };
const mockGetSupabaseServiceClient = vi.fn(() => mockSupabase);
vi.mock('../../server/supabaseAdmin', () => ({ getSupabaseServiceClient: () => mockGetSupabaseServiceClient() }));
import { handleAgencyAction } from '../../server/agencyHandlers';

const AGENCY_ID = '11111111-1111-4111-8111-111111111111';
const BOOKING_ID = '22222222-2222-4222-8222-222222222222';
function signedAgencyCookie() {
  const payload = Buffer.from(JSON.stringify({ agencyId: AGENCY_ID, sessionToken: 'session-validation-test' }), 'utf8').toString('base64url');
  return createSignedToken(payload, AGENCY_SESSION_TTL_MS);
}
function responseRecorder() {
  const record: { statusCode: number; body: any; headers: Record<string, any>; res: ApiResponse } = {
    statusCode: 200, body: null, headers: {},
    res: {
      status(code: number) { record.statusCode = code; return record.res; },
      json(body: unknown) { record.body = body; return record.res; },
      setHeader(name: string, value: string | string[]) { record.headers[name.toLowerCase()] = value; return record.res; },
    },
  };
  return record;
}
async function invoke(payload: unknown, action = 'update_profile') {
  const rec = responseRecorder();
  const req: ApiRequest = {
    method: 'POST',
    headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedAgencyCookie())}` },
    body: { action, payload },
  };
  await handleAgencyAction(req, rec.res);
  return rec;
}
const validProfile = { name: 'وكالة الاختبار', phone: '0661000111', city: 'Casablanca', lat: 33.57, lng: -7.58, additionalTerms: null };

describe('Stage 1.4 — Agency action input validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabase);
    mockRpc.mockResolvedValue({ data: true, error: null });
  });
  it('rejects missing and non-object payloads before RPC', async () => {
    expect((await invoke(undefined)).statusCode).toBe(400);
    expect((await invoke([])).statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('rejects malformed request bodies', async () => {
    const rec = responseRecorder();
    await handleAgencyAction({ method: 'POST', headers: { 'x-requested-with': 'XMLHttpRequest', cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedAgencyCookie())}` }, body: 'not-json' }, rec.res);
    expect(rec.statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('rejects invalid profile text, phone and oversized terms', async () => {
    for (const payload of [{ ...validProfile, name: ' ' }, { ...validProfile, phone: 'phone-number' }, { ...validProfile, phone: '123' }, { ...validProfile, city: 22 }, { ...validProfile, additionalTerms: 'x'.repeat(2001) }]) expect((await invoke(payload)).statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('rejects non-finite, out-of-range and mismatched coordinates', async () => {
    for (const payload of [{ ...validProfile, lat: Number.NaN }, { ...validProfile, lat: 91 }, { ...validProfile, lng: -181 }, { ...validProfile, lng: null }]) expect((await invoke(payload)).statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('accepts valid profile, uses the signed agency identity, and returns a complete normalized profile snapshot', async () => {
    mockRpc.mockResolvedValueOnce({
      data: {
        id: AGENCY_ID, name: validProfile.name, phone: validProfile.phone, city: validProfile.city,
        latitude: validProfile.lat, longitude: validProfile.lng, verification_status: 'verified',
        rating_avg: '4.8', rating_count: 12, terms_accepted_at: '2026-12-01T10:00:00Z',
        trust_score: '91', is_trusted_badge: true, restriction_level: 'none',
        strike_count: 2, warning_count: 1, commission_override: '0.0750',
        completed_bookings_count: 8, cancelled_by_agency_count: 1, boost_priority: 4,
        additional_terms: null, created_at: '2026-01-01T00:00:00Z',
      },
      error: null,
    });
    const rec = await invoke({ ...validProfile, agencyId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
    expect(rec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('agency_update_profile_v2', expect.objectContaining({
      p_agency_id: AGENCY_ID, p_name: validProfile.name, p_phone: validProfile.phone,
      p_lat: validProfile.lat, p_lng: validProfile.lng, p_session_token: 'session-validation-test',
    }));
    expect(rec.body?.data).toMatchObject({
      id: AGENCY_ID, strike_count: 2, warning_count: 1, commission_override: 0.075,
      completed_bookings_count: 8, cancelled_by_agency_count: 1, boost_priority: 4,
    });
  });

  it('passes explicit nulls to the profile RPC so GPS coordinates and additional terms can be cleared', async () => {
    mockRpc.mockResolvedValueOnce({ data: { id: AGENCY_ID, name: validProfile.name, phone: validProfile.phone, city: validProfile.city }, error: null });
    const rec = await invoke({ ...validProfile, lat: null, lng: null, additionalTerms: null });
    expect(rec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('agency_update_profile_v2', expect.objectContaining({
      p_lat: null, p_lng: null, p_additional_terms: null,
    }));
  });
  it('rejects invalid PIN values and PIN reuse', async () => {
    expect((await invoke({ currentPin: '12', newPin: '3456' }, 'change_pin')).statusCode).toBe(400);
    expect((await invoke({ currentPin: '1234', newPin: '1234' }, 'change_pin')).statusCode).toBe(400);
    expect((await invoke({ pin: '1' }, 'delete_account')).statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('accepts the established four-character minimum for PIN rotation', async () => {
    mockRpc.mockResolvedValueOnce({ data: 'new-session-token', error: null });
    const rec = await invoke({ currentPin: '1234', newPin: '5678' }, 'change_pin');
    expect(rec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('agency_change_pin', expect.objectContaining({ p_agency_id: AGENCY_ID, p_current_pin: '1234', p_new_pin: '5678' }));
  });
  it('rejects malformed booking UUIDs for every booking action', async () => {
    for (const action of ['respond_precheck','confirm_booking','reject_booking','ready_for_pickup','report_customer_issue','confirm_car_delivery','mark_rental_in_progress','confirm_car_return']) expect((await invoke({ bookingId: 'not-a-uuid' }, action)).statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('validates booking enums and note/reason lengths', async () => {
    expect((await invoke({ bookingId: BOOKING_ID, ackStatus: 'maybe' }, 'respond_precheck')).statusCode).toBe(400);
    expect((await invoke({ bookingId: BOOKING_ID, issueType: 'unknown' }, 'report_customer_issue')).statusCode).toBe(400);
    expect((await invoke({ bookingId: BOOKING_ID, reason: 'x'.repeat(501) }, 'reject_booking')).statusCode).toBe(400);
    expect((await invoke({ bookingId: BOOKING_ID, note: 12 }, 'confirm_booking')).statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('validates checklist structure and return boolean', async () => {
    const base = { checkedIds: [], odometerKm: '12000', fuelLevel: '4/4', notes: '', recordedBy: 'agency', recordedAt: new Date().toISOString() };
    expect((await invoke({ bookingId: BOOKING_ID, checklist: { ...base, fuelLevel: 'full' } }, 'confirm_car_delivery')).statusCode).toBe(400);
    expect((await invoke({ bookingId: BOOKING_ID, checklist: { ...base, checkedIds: ['x'.repeat(101)] } }, 'confirm_car_delivery')).statusCode).toBe(400);
    expect((await invoke({ bookingId: BOOKING_ID, checklist: base, completeImmediately: 'yes' }, 'confirm_car_return')).statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });
  it('accepts the existing UI handover checklist contract', async () => {
    const checklist = { checkedIds: [], odometerKm: '12000', fuelLevel: '4/4', notes: 'حالة جيدة', recordedBy: 'agency', recordedAt: new Date().toISOString() };
    const rec = await invoke({ bookingId: BOOKING_ID, checklist }, 'confirm_car_delivery');
    expect(rec.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('agency_confirm_car_delivery', expect.objectContaining({ p_agency_id: AGENCY_ID, p_booking_id: BOOKING_ID, p_checklist: checklist }));
  });
  it('rejects unknown actions without reaching the database', async () => {
    const rec = await invoke({}, 'unrecognized_action');
    expect(rec.statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('agency_update_profile_v2 in 0005 uses explicit nullable updates, returns a safe full profile, and 0008 grants only service_role', () => {
    const m0005 = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/0005_agency_auth_and_fleet_rpcs.sql'), 'utf8');
    const m0008 = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/0008_permissions_and_security_lockdown.sql'), 'utf8');
    const start = m0005.indexOf('CREATE OR REPLACE FUNCTION public.agency_update_profile_v2');
    const fnSql = m0005.slice(start, m0005.indexOf('$$;', start) + 3);

    expect(fnSql).toContain('CREATE OR REPLACE FUNCTION public.agency_update_profile_v2');
    expect(fnSql).toContain('latitude = p_lat');
    expect(fnSql).toContain('longitude = p_lng');
    expect(fnSql).toContain("additional_terms = NULLIF(TRIM(COALESCE(p_additional_terms, '')), '')");
    expect(fnSql).toContain("'strike_count', v_updated.strike_count");
    expect(fnSql).toContain("'commission_override', v_updated.commission_override");
    expect(fnSql).toContain("'completed_bookings_count', v_updated.completed_bookings_count");
    expect(fnSql).toContain("'cancelled_by_agency_count', v_updated.cancelled_by_agency_count");
    expect(fnSql).toContain("'boost_priority', v_updated.boost_priority");
    expect(fnSql).not.toContain("'pin_hash',");
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.agency_update_profile_v2(');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.agency_update_profile_v2(');
    expect(m0008).toContain('TO service_role;');
  });

  it('agency_delete_account in 0005 blocks agency closure during disputes and unresolved complaints', () => {
    const m0005 = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/0005_agency_auth_and_fleet_rpcs.sql'), 'utf8');
    const m0008 = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/0008_permissions_and_security_lockdown.sql'), 'utf8');
    const start = m0005.indexOf('CREATE OR REPLACE FUNCTION public.agency_delete_account');
    const fnSql = m0005.slice(start, m0005.indexOf('$$;', start) + 3);

    const deleteIndex = fnSql.indexOf('DELETE FROM public.agencies');
    expect(fnSql).toContain('CREATE OR REPLACE FUNCTION public.agency_delete_account');
    expect(fnSql).toContain("'disputed'");
    expect(fnSql).toContain("bc.status IN ('open', 'under_review')");
    expect(fnSql).toContain('bc.agency_id = v_agency.id OR b.agency_id = v_agency.id');
    expect(fnSql.indexOf('IF EXISTS (')).toBeLessThan(deleteIndex);
    expect(fnSql.lastIndexOf('IF EXISTS (')).toBeLessThan(deleteIndex);
    expect(fnSql).toContain('SET search_path = pg_catalog, public, extensions');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.agency_delete_account(');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.agency_delete_account(');
    expect(m0008).toContain('TO service_role;');
  });

  it('agency_delete_car in 0005 serializes agency car deletion and blocks disputed bookings', () => {
    const m0005 = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/0005_agency_auth_and_fleet_rpcs.sql'), 'utf8');
    const m0008 = fs.readFileSync(path.resolve(__dirname, '../../../supabase/migrations/0008_permissions_and_security_lockdown.sql'), 'utf8');
    const start = m0005.indexOf('CREATE OR REPLACE FUNCTION public.agency_delete_car');
    const fnSql = m0005.slice(start, m0005.indexOf('$$;', start) + 3);

    const lockIndex = fnSql.indexOf('FOR UPDATE');
    const bookingGuardIndex = fnSql.indexOf('FROM public.bookings b');
    const deleteIndex = fnSql.indexOf('DELETE FROM public.agency_cars');
    expect(fnSql).toContain('CREATE OR REPLACE FUNCTION public.agency_delete_car');
    expect(lockIndex).toBeGreaterThan(-1);
    expect(lockIndex).toBeLessThan(bookingGuardIndex);
    expect(bookingGuardIndex).toBeLessThan(deleteIndex);
    expect(fnSql).toContain("'disputed'");
    expect(fnSql).toContain('AND agency_id = v_agency.id');
    expect(fnSql).toContain('SET search_path = pg_catalog, public, extensions');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.agency_delete_car(');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.agency_delete_car(');
    expect(m0008).toContain('TO service_role;');
  });

  it('maps infrastructure RPC errors to 503 and hides database details', async () => {
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'ECONNREFUSED', message: 'private connection detail' } });
    const transient = await invoke(validProfile);
    expect(transient.statusCode).toBe(503);
    expect(JSON.stringify(transient.body)).not.toContain('private connection detail');
    mockRpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'private database detail' } });
    const internal = await invoke(validProfile);
    expect(internal.statusCode).toBe(500);
    expect(JSON.stringify(internal.body)).not.toContain('private database detail');

    mockRpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'رقم الهاتف مستعمل من طرف وكالة أخرى.' } });
    const domain = await invoke(validProfile);
    expect(domain.statusCode).toBe(400);
    expect(domain.body.error).toContain('رقم الهاتف مستعمل');
  });
});
