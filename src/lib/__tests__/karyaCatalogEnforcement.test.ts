import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';
import { AGENCY_COOKIE_NAME, AGENCY_SESSION_TTL_MS, createSignedToken } from '../../server/security';

const mockRpc = vi.fn();
let mockSupabaseConfigured = true;

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => (mockSupabaseConfigured ? { rpc: mockRpc } : null),
}));

// Import after vi.mock so agencyHandlers binds to the mocked Supabase service client
import { handleAgencyAction } from '../../server/agencyHandlers';

const ROOT_DIR = path.resolve(__dirname, '../../..');
const SAMPLE_CATALOG_UUID = '11111111-1111-4111-8111-111111111111';
const SAMPLE_AGENCY_UUID = '22222222-2222-4222-8222-222222222222';

function makeSignedAgencyCookie(agencyId: string, sessionToken = 'opaque-session-token-123'): string {
  const b64 = Buffer.from(JSON.stringify({ agencyId, sessionToken }), 'utf8').toString('base64url');
  return createSignedToken(b64, AGENCY_SESSION_TTL_MS);
}

function makeMockReq(
  body: Record<string, any>,
  options: { cookieToken?: string; method?: string; csrf?: boolean } = {},
): ApiRequest {
  const headers: Record<string, string> = {};
  if (options.csrf !== false) {
    headers['x-requested-with'] = 'XMLHttpRequest';
  }
  if (options.cookieToken) {
    headers.cookie = `${AGENCY_COOKIE_NAME}=${encodeURIComponent(options.cookieToken)}`;
  }
  return {
    method: options.method ?? 'POST',
    headers,
    body,
  };
}

function makeMockRes() {
  let statusCode = 200;
  let jsonBody: any = null;
  const headers: Record<string, string | string[]> = {};
  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = value;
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
  };
}

describe('Phase 02 / Batch 01 — Frontend Demo Removal & Fail-Closed Inventory (Static + Module Checks)', () => {
  it('removes STARTER_CARS and STARTER_CATALOG exports from starterData module', async () => {
    const mod = (await import('../../data/starterData')) as Record<string, unknown>;
    expect(mod.STARTER_CARS).toBeUndefined();
    expect(mod.STARTER_CATALOG).toBeUndefined();
    // Legitimate non-vehicle reference assets remain intact
    expect(Array.isArray(mod.STARTER_BANKS)).toBe(true);
    expect(typeof mod.resolveCatalogImage).toBe('function');
  });

  it('removes demo vehicles, fallback arrays, is_demo flags, and local:// booking simulation across frontend components', () => {
    const targets = [
      'src/types/karya.ts',
      'src/data/starterData.ts',
      'src/components/CustomerPortal.tsx',
      'src/components/BookingModal.tsx',
      'src/components/MyBookingsView.tsx',
      'src/components/AgencyPortal.tsx',
      'src/components/AdminConsole.tsx',
    ];

    for (const rel of targets) {
      const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      expect(content).not.toContain('STARTER_CARS');
      expect(content).not.toContain('STARTER_CATALOG');
      expect(content).not.toContain('is_demo');
      expect(content).not.toContain('local://');
      expect(content).not.toContain('demo-car-');
      expect(content).not.toContain('demo-agency-');
    }
  });

  it('ensures CustomerPortal clears inventory and shows connection error on Supabase failure instead of demo fallback', () => {
    const customerPortal = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/CustomerPortal.tsx'),
      'utf8',
    );
    expect(customerPortal).toContain("supabase.rpc('get_nearby_cars'");
    expect(customerPortal).toContain('setCars([])');
    expect(customerPortal).toContain('setDbConnected(false)');
    expect(customerPortal).toContain('setLoadError(');
    expect(customerPortal).not.toContain('عروض توضيحية');
  });

  it('enforces real UUID catalog selection and rejects manual brand/model submission in AgencyPortal', () => {
    const agencyPortal = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/AgencyPortal.tsx'),
      'utf8',
    );
    expect(agencyPortal).toContain('!selectedModel');
    expect(agencyPortal).toContain('!uuidRe.test(selectedModel.id)');
    expect(agencyPortal).toContain('!catalog.some((item) => item.id === selectedModel.id)');
    expect(agencyPortal).toContain('catalogId: selectedModel.id');
    expect(agencyPortal).not.toContain('p_brand');
    expect(agencyPortal).toContain('setCatalog([])');
    expect(agencyPortal).toContain('setCatalogError(');
  });
});

describe('Phase 02 / Batch 01 — API /api/agency/action Catalog Enforcement (Mocked Supabase RPC)', () => {
  beforeEach(() => {
    mockRpc.mockReset();
    mockSupabaseConfigured = true;
  });

  it('rejects unauthenticated requests without an agency session cookie (401)', async () => {
    const req = makeMockReq({
      action: 'add_car',
      payload: {
        catalogId: SAMPLE_CATALOG_UUID,
        dailyPrice: 250,
        fuelType: 'diesel',
        transmission: 'manual',
      },
    });
    const out = makeMockRes();

    await handleAgencyAction(req, out.res);

    expect(out.statusCode).toBe(401);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('rejects missing catalogId with 400 before calling RPC', async () => {
    const cookie = makeSignedAgencyCookie(SAMPLE_AGENCY_UUID);
    const req = makeMockReq(
      {
        action: 'add_car',
        payload: {
          dailyPrice: 250,
          fuelType: 'diesel',
          transmission: 'manual',
        },
      },
      { cookieToken: cookie },
    );
    const out = makeMockRes();

    await handleAgencyAction(req, out.res);

    expect(out.statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('rejects non-UUID / fabricated catalogId values (e.g., cat-dacia-sandero) with 400', async () => {
    const cookie = makeSignedAgencyCookie(SAMPLE_AGENCY_UUID);
    const req = makeMockReq(
      {
        action: 'add_car',
        payload: {
          catalogId: 'cat-dacia-sandero',
          dailyPrice: 250,
          fuelType: 'diesel',
          transmission: 'manual',
        },
      },
      { cookieToken: cookie },
    );
    const out = makeMockRes();

    await handleAgencyAction(req, out.res);

    expect(out.statusCode).toBe(400);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('rejects invalid dailyPrice, depositAmount, fuelType, transmission, seats, and modelYear with 400', async () => {
    const cookie = makeSignedAgencyCookie(SAMPLE_AGENCY_UUID);
    const invalidPayloads = [
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: 0, fuelType: 'diesel', transmission: 'manual' },
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: -100, fuelType: 'diesel', transmission: 'manual' },
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: 250, depositAmount: 5000, fuelType: 'diesel', transmission: 'manual' },
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: 250, depositAmount: -1, fuelType: 'diesel', transmission: 'manual' },
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: 250, fuelType: 'kerosene', transmission: 'manual' },
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: 250, fuelType: 'diesel', transmission: 'tiptronic' },
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: 250, fuelType: 'diesel', transmission: 'manual', seats: 1 },
      { catalogId: SAMPLE_CATALOG_UUID, dailyPrice: 250, fuelType: 'diesel', transmission: 'manual', modelYear: 1998 },
    ];

    for (const payload of invalidPayloads) {
      const req = makeMockReq({ action: 'add_car', payload }, { cookieToken: cookie });
      const out = makeMockRes();
      await handleAgencyAction(req, out.res);
      expect(out.statusCode).toBe(400);
    }
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('binds agency ownership from authenticated session and strips client brand/model/imageUrl overrides', async () => {
    const cookie = makeSignedAgencyCookie(SAMPLE_AGENCY_UUID, 'real-token-xyz');
    mockRpc.mockResolvedValueOnce({
      data: {
        id: '33333333-3333-4333-8333-333333333333',
        agency_id: SAMPLE_AGENCY_UUID,
        catalog_id: SAMPLE_CATALOG_UUID,
        brand: 'Dacia',
        model: 'Logan',
        daily_price: 260,
        deposit_amount: 1000,
      },
      error: null,
    });

    const req = makeMockReq(
      {
        action: 'add_car',
        payload: {
          agencyId: '99999999-9999-4999-8999-999999999999', // spoofed attempt
          catalogId: SAMPLE_CATALOG_UUID,
          brand: 'Ferrari', // spoofed attempt
          model: 'F8 Tributo', // spoofed attempt
          imageUrl: 'https://evil.example/fake.jpg', // spoofed attempt
          dailyPrice: 260,
          depositAmount: 1000,
          modelYear: 2025,
          fuelType: 'diesel',
          transmission: 'manual',
          seats: 5,
          color: 'أبيض',
        },
      },
      { cookieToken: cookie },
    );
    const out = makeMockRes();

    await handleAgencyAction(req, out.res);

    expect(out.statusCode).toBe(200);
    expect(out.jsonBody?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith('agency_add_catalog_car', {
      p_agency_id: SAMPLE_AGENCY_UUID,
      p_pin: null,
      p_catalog_id: SAMPLE_CATALOG_UUID,
      p_brand: null,
      p_model: null,
      p_image_url: null,
      p_fuel_type: 'diesel',
      p_transmission: 'manual',
      p_daily_price: 260,
      p_model_year: 2025,
      p_seats: 5,
      p_color: 'أبيض',
      p_deposit_amount: 1000,
      p_session_token: 'real-token-xyz',
    });
  });

  it('rejects suspended agencies when backend RPC denies vehicle creation', async () => {
    const cookie = makeSignedAgencyCookie(SAMPLE_AGENCY_UUID);
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'حساب الوكالة موقوف حالياً ولا يمكن إضافة سيارات جديدة.' },
    });

    const req = makeMockReq(
      {
        action: 'add_car',
        payload: {
          catalogId: SAMPLE_CATALOG_UUID,
          dailyPrice: 250,
          depositAmount: 0,
          modelYear: 2025,
          fuelType: 'diesel',
          transmission: 'manual',
          seats: 5,
        },
      },
      { cookieToken: cookie },
    );
    const out = makeMockRes();

    await handleAgencyAction(req, out.res);

    expect(out.statusCode).toBe(403);
    expect(out.jsonBody?.error).toContain('موقوف');
  });

  it('sanitizes internal DB/credential errors without leaking connection strings or secrets', async () => {
    const cookie = makeSignedAgencyCookie(SAMPLE_AGENCY_UUID);
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'postgres://admin:supersecret@db.internal:5432/postgres ECONNREFUSED' },
    });

    const req = makeMockReq(
      {
        action: 'add_car',
        payload: {
          catalogId: SAMPLE_CATALOG_UUID,
          dailyPrice: 250,
          depositAmount: 0,
          modelYear: 2025,
          fuelType: 'diesel',
          transmission: 'manual',
          seats: 5,
        },
      },
      { cookieToken: cookie },
    );
    const out = makeMockRes();

    await handleAgencyAction(req, out.res);

    expect(out.statusCode).toBe(503);
    expect(out.jsonBody?.error).toBe('تعذر إضافة السيارة من الكتالوج المركزي.');
    expect(out.jsonBody?.error).not.toContain('postgres://');
    expect(out.jsonBody?.error).not.toContain('supersecret');
  });
});
