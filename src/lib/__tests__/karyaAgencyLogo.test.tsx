// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ApiRequest, ApiResponse } from '../../server/http';
import {
  AGENCY_COOKIE_NAME,
  AGENCY_SESSION_TTL_MS,
  createSignedToken,
} from '../../server/security';
import {
  AGENCY_LOGO_BUCKET,
  AGENCY_LOGO_MAX_BYTES,
  isValidAgencyLogoStoragePath,
  resolveAgencyLogoDisplayUrl,
} from '../agencyLogo';
import { groupCarsByAgency } from '../agencyGrouping';
import { AgencyGroupList } from '../../components/AgencyGroupList';
import { CarOfferCard } from '../../components/CarOfferCard';
import type { CarOffer } from '../../types/karya';

const AGENCY_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_AGENCY_ID = '22222222-2222-4222-8222-222222222222';
const VALID_LOGO_PATH = `logos/${AGENCY_ID}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`;
const PREV_LOGO_PATH = `logos/${AGENCY_ID}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp`;
const FOREIGN_LOGO_PATH = `logos/${OTHER_AGENCY_ID}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png`;

const mockRpc = vi.fn();
const mockCreateSignedUploadUrl = vi.fn();
const mockStorageRemove = vi.fn();
const mockMaybeSingle = vi.fn();

const mockSupabase: any = {
  rpc: mockRpc,
  from: vi.fn(() => ({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        maybeSingle: mockMaybeSingle,
      })),
    })),
  })),
  storage: {
    from: vi.fn(() => ({
      createSignedUploadUrl: mockCreateSignedUploadUrl,
      remove: mockStorageRemove,
    })),
  },
};

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockSupabase,
}));

import { handleAgencyAction } from '../../server/agencyHandlers';

function signedAgencyCookie() {
  const payload = Buffer.from(
    JSON.stringify({ agencyId: AGENCY_ID, sessionToken: 'logo-session-token' }),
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

async function invokeAction(action: string, payload: unknown, authenticated = true) {
  const rec = responseRecorder();
  const headers: Record<string, string> = {
    'x-requested-with': 'XMLHttpRequest',
  };
  if (authenticated) {
    headers.cookie = `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedAgencyCookie())}`;
  }
  const req: ApiRequest = {
    method: 'POST',
    headers,
    body: { action, payload },
  };
  await handleAgencyAction(req, rec.res);
  return rec;
}

function makeCarOffer(overrides: Partial<CarOffer> = {}): CarOffer {
  return {
    id: 'car-1',
    agency_id: AGENCY_ID,
    agency_name: 'وكالة أطلس للسيارات',
    agency_logo_url: 'https://demo-karya.supabase.co/storage/v1/object/public/agency-logos/logos/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png',
    agency_verified: true,
    agency_trusted_badge: true,
    agency_trust_score: 90,
    agency_boost_priority: 0,
    agency_restriction_level: 'none',
    agency_rating: 4.9,
    agency_rating_count: 14,
    brand: 'Dacia',
    model: 'Duster',
    model_year: 2025,
    fuel_type: 'diesel',
    transmission: 'manual',
    seats: 5,
    primary_image_url: 'https://demo-karya.supabase.co/storage/v1/object/public/car-photos/duster.jpg',
    gallery_images: [],
    daily_price: 320,
    deposit_amount: 0,
    city: 'Casablanca',
    status: 'available',
    distance_km: null,
    is_booked: false,
    ...overrides,
  };
}

describe('Agency Logo Feature — Security, Server Handlers, Migration & Customer UI', () => {
  const prevSupabaseUrl = process.env.SUPABASE_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SUPABASE_URL = 'https://demo-karya.supabase.co';
    mockMaybeSingle.mockResolvedValue({ data: { logo_url: null }, error: null });
    mockStorageRemove.mockResolvedValue({ data: [], error: null });
    mockCreateSignedUploadUrl.mockResolvedValue({
      data: {
        signedUrl: 'https://demo-karya.supabase.co/storage/v1/upload/sign/agency-logos/...',
        token: 'signed-upload-token',
      },
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
    if (prevSupabaseUrl !== undefined) {
      process.env.SUPABASE_URL = prevSupabaseUrl;
    } else {
      delete process.env.SUPABASE_URL;
    }
  });

  it('1. Validates storage paths and rejects unsafe or SVG logo URLs (Rule 3)', () => {
    expect(isValidAgencyLogoStoragePath(VALID_LOGO_PATH, AGENCY_ID)).toBe(true);
    expect(isValidAgencyLogoStoragePath(FOREIGN_LOGO_PATH, AGENCY_ID)).toBe(false);
    expect(isValidAgencyLogoStoragePath(`logos/${AGENCY_ID}/bad.svg`, AGENCY_ID)).toBe(false);
    expect(isValidAgencyLogoStoragePath(`logos/${AGENCY_ID}/../other.png`, AGENCY_ID)).toBe(false);

    expect(
      resolveAgencyLogoDisplayUrl(VALID_LOGO_PATH, 'https://demo-karya.supabase.co'),
    ).toBe(
      `https://demo-karya.supabase.co/storage/v1/object/public/${AGENCY_LOGO_BUCKET}/${VALID_LOGO_PATH}`,
    );
    expect(resolveAgencyLogoDisplayUrl(VALID_LOGO_PATH, 'https://unconfigured.karya.invalid')).toBeNull();
    expect(resolveAgencyLogoDisplayUrl('javascript:alert(1)', 'https://demo-karya.supabase.co')).toBeNull();
    expect(resolveAgencyLogoDisplayUrl('data:image/svg+xml;base64,PHN2Zz4=', 'https://demo-karya.supabase.co')).toBeNull();
    expect(resolveAgencyLogoDisplayUrl('https://cdn.example.com/logo.svg', 'https://demo-karya.supabase.co')).toBeNull();
  });

  it('2. Rejects unauthenticated, invalid MIME, SVG, and oversized logo upload requests', async () => {
    expect(
      (await invokeAction('request_logo_upload', { contentType: 'image/png', fileSize: 1024 }, false)).statusCode,
    ).toBe(401);

    expect(
      (await invokeAction('request_logo_upload', { contentType: 'image/svg+xml', fileSize: 1024 })).statusCode,
    ).toBe(400);

    expect(
      (await invokeAction('request_logo_upload', { contentType: 'application/pdf', fileSize: 1024 })).statusCode,
    ).toBe(400);

    expect(
      (await invokeAction('request_logo_upload', { contentType: 'image/png', fileSize: AGENCY_LOGO_MAX_BYTES + 1 })).statusCode,
    ).toBe(400);

    expect(
      (await invokeAction('request_logo_upload', { contentType: 'image/png', fileSize: 0 })).statusCode,
    ).toBe(400);

    expect(mockCreateSignedUploadUrl).not.toHaveBeenCalled();
  });

  it('3. Issues signed upload URL strictly scoped to the authenticated agency folder and blocks suspended agencies', async () => {
    mockRpc.mockResolvedValueOnce({
      data: { id: AGENCY_ID, verification_status: 'suspended', restriction_level: 'suspended' },
      error: null,
    });
    const suspendedRes = await invokeAction('request_logo_upload', {
      contentType: 'image/png',
      fileSize: 45000,
    });
    expect(suspendedRes.statusCode).toBe(403);
    expect(mockCreateSignedUploadUrl).not.toHaveBeenCalled();

    mockRpc.mockResolvedValueOnce({
      data: { id: AGENCY_ID, verification_status: 'verified', restriction_level: 'none' },
      error: null,
    });
    const okRes = await invokeAction('request_logo_upload', {
      contentType: 'image/png',
      fileSize: 45000,
      agencyId: OTHER_AGENCY_ID,
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.ok).toBe(true);
    expect(okRes.body.path).toMatch(new RegExp(`^logos/${AGENCY_ID}/[0-9a-f-]+\\.png$`));
    expect(okRes.body.token).toBe('signed-upload-token');
    expect(mockSupabase.storage.from).toHaveBeenCalledWith(AGENCY_LOGO_BUCKET);
  });

  it('4. Enforces path ownership in set_logo, removes superseded storage object, and supports logo clearing', async () => {
    const foreignRes = await invokeAction('set_logo', { logoPath: FOREIGN_LOGO_PATH });
    expect(foreignRes.statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();

    const svgRes = await invokeAction('set_logo', {
      logoPath: `logos/${AGENCY_ID}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.svg`,
    });
    expect(svgRes.statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();

    mockMaybeSingle.mockResolvedValueOnce({ data: { logo_url: PREV_LOGO_PATH }, error: null });
    mockRpc.mockResolvedValueOnce({
      data: {
        id: AGENCY_ID,
        name: 'وكالة أطلس',
        phone: '0661000111',
        city: 'Casablanca',
        verification_status: 'verified',
        rating_avg: 4.9,
        rating_count: 10,
        logo_url: VALID_LOGO_PATH,
      },
      error: null,
    });

    const saveRes = await invokeAction('set_logo', { logoPath: VALID_LOGO_PATH });
    expect(saveRes.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenCalledWith('agency_set_logo_v1', {
      p_agency_id: AGENCY_ID,
      p_logo_path: VALID_LOGO_PATH,
      p_session_token: 'logo-session-token',
    });
    expect(mockStorageRemove).toHaveBeenCalledWith([PREV_LOGO_PATH]);
    expect(saveRes.body.data.logo_url).toBe(
      `https://demo-karya.supabase.co/storage/v1/object/public/${AGENCY_LOGO_BUCKET}/${VALID_LOGO_PATH}`,
    );

    mockMaybeSingle.mockResolvedValueOnce({ data: { logo_url: VALID_LOGO_PATH }, error: null });
    mockRpc.mockResolvedValueOnce({
      data: {
        id: AGENCY_ID,
        name: 'وكالة أطلس',
        phone: '0661000111',
        city: 'Casablanca',
        verification_status: 'verified',
        rating_avg: 4.9,
        rating_count: 10,
        logo_url: null,
      },
      error: null,
    });

    const clearRes = await invokeAction('set_logo', { logoPath: null });
    expect(clearRes.statusCode).toBe(200);
    expect(mockRpc).toHaveBeenLastCalledWith('agency_set_logo_v1', {
      p_agency_id: AGENCY_ID,
      p_logo_path: null,
      p_session_token: 'logo-session-token',
    });
    expect(mockStorageRemove).toHaveBeenLastCalledWith([VALID_LOGO_PATH]);
    expect(clearRes.body.data.logo_url).toBeNull();
  });

  it('5. Squashed migrations 0001/0003/0004/0005/0008 preserve agency logo column, strict bucket, get_nearby_cars, and service_role RPC', () => {
    const migrationsDir = path.resolve(__dirname, '../../../supabase/migrations');
    const m0001 = fs.readFileSync(path.join(migrationsDir, '0001_extensions_and_core_tables.sql'), 'utf8');
    const m0003 = fs.readFileSync(path.join(migrationsDir, '0003_rls_and_storage_hardening.sql'), 'utf8');
    const m0004 = fs.readFileSync(path.join(migrationsDir, '0004_public_and_customer_rpcs.sql'), 'utf8');
    const m0005 = fs.readFileSync(path.join(migrationsDir, '0005_agency_auth_and_fleet_rpcs.sql'), 'utf8');
    const m0008 = fs.readFileSync(path.join(migrationsDir, '0008_permissions_and_security_lockdown.sql'), 'utf8');

    expect(m0001).toContain('logo_url TEXT');
    expect(m0001).toContain('agencies_logo_url_format_chk');
    expect(m0003).toContain("'agency-logos'");
    expect(m0003).toContain('2097152');
    expect(m0003).toContain("ARRAY['image/png', 'image/webp', 'image/jpeg']");
    expect(m0004).toContain('CREATE OR REPLACE FUNCTION public.get_nearby_cars');
    expect(m0004).toContain('a.logo_url AS agency_logo_url');
    expect(m0005).toContain('CREATE OR REPLACE FUNCTION public.agency_set_logo_v1');
    expect(m0005).toContain('PERFORM public.log_audit_event');
    expect(m0005).toContain('SET search_path = pg_catalog, public, extensions');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.agency_set_logo_v1(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.agency_set_logo_v1(UUID, TEXT, TEXT) TO service_role;');
    expect(m0001).not.toContain('DELETE FROM public.agencies');
    expect(m0001).not.toContain('TRUNCATE');
  });

  it('6. Displays agency logo in AgencyGroupList and CarOfferCard, and falls back gracefully when absent or broken', () => {
    const carWithLogo = makeCarOffer();
    const carWithoutLogo = makeCarOffer({
      id: 'car-2',
      agency_id: OTHER_AGENCY_ID,
      agency_name: 'وكالة بدون شعار',
      agency_logo_url: null,
    });

    const groups = groupCarsByAgency([carWithLogo, carWithoutLogo]);
    expect(groups).toHaveLength(2);
    expect(groups[0].agencyLogoUrl).toBe(carWithLogo.agency_logo_url);
    expect(groups[1].agencyLogoUrl).toBeNull();

    render(
      <AgencyGroupList
        groups={groups}
        searchDays={3}
        resetKey="test-reset"
        onSelectCar={vi.fn()}
      />,
    );

    const renderedLogos = screen.getAllByAltText('شعار وكالة أطلس للسيارات') as HTMLImageElement[];
    expect(renderedLogos.length).toBeGreaterThanOrEqual(2);
    for (const img of renderedLogos) {
      expect(img.getAttribute('src')).toBe(carWithLogo.agency_logo_url);
    }
    expect(screen.queryByAltText('شعار وكالة بدون شعار')).toBeNull();

    // Simulate broken image load -> Fail-Closed fallback to icon without crashing
    for (const img of renderedLogos) {
      fireEvent.error(img);
    }
    expect(screen.queryAllByAltText('شعار وكالة أطلس للسيارات')).toHaveLength(0);

    cleanup();

    const { rerender } = render(
      <CarOfferCard car={carWithLogo} searchDays={3} onSelect={vi.fn()} />,
    );
    expect(screen.getByAltText('شعار وكالة أطلس للسيارات')).toBeTruthy();

    rerender(<CarOfferCard car={carWithoutLogo} searchDays={3} onSelect={vi.fn()} />);
    expect(screen.queryByAltText('شعار وكالة بدون شعار')).toBeNull();
  });
});
